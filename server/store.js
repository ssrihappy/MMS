import { periods, todoPeriod } from '../shared/todos.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { accountRecord, openAccountStore } from './account-store.js';
import { join } from 'node:path';
import { replyDates } from '../shared/schedule.js';
import { checkMailSpace } from './storage.js';
import { clearOriginals, originalIds, readOriginal, writeOriginal } from './mail-storage.js';
const workKind=kind=>['notes','todos','drafts'].includes(kind.split('/').at(-1));
const observedDate="julianday(coalesce(json_extract(value,'$.observedAt'),json_extract(value,'$.receivedAt'),json_extract(value,'$.sentAt')))";
const mailKinds="(kind GLOB '*/threads' OR kind GLOB '*/sent')";
export function createStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(`${dir}/mms.sqlite`);
  if (!db.prepare('PRAGMA main.page_count').get().page_count) db.exec('PRAGMA main.auto_vacuum=INCREMENTAL');
  // Rollback journals keep a commit atomic across the attached mail and settings databases.
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS records (kind TEXT, id TEXT, value TEXT, PRIMARY KEY(kind,id));');
  db.exec('CREATE TABLE IF NOT EXISTS mail_originals (mailbox TEXT, thread_id TEXT, source BLOB NOT NULL, PRIMARY KEY(mailbox, thread_id))');
  db.exec(`CREATE INDEX IF NOT EXISTS mail_observed ON records(kind,${observedDate}) WHERE ${mailKinds}`);
  const accounts=openAccountStore(db,dir);
  db.prepare('ATTACH DATABASE ? AS work').run(join(dir,'workspace.sqlite'));
  db.exec('PRAGMA work.secure_delete=ON; CREATE TABLE IF NOT EXISTS work.records(kind TEXT,id TEXT,value TEXT,PRIMARY KEY(kind,id))');
  const table=kind=>workKind(kind)?'work.records':'main.records';
  const remove=db.prepare('DELETE FROM records WHERE kind=? AND id=?');
  if (db.prepare('PRAGMA user_version').get().user_version<2) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const rows=db.prepare("SELECT kind,id,value FROM records WHERE kind IN ('settings','meta','credentials') OR (kind LIKE '%/meta' AND id='profile')").all();
      for (const {kind,id,value} of rows) if(accountRecord(kind,id)) {
        accounts.put(kind,JSON.parse(value));
        remove.run(kind,id);
      }
      for(const {kind} of db.prepare('SELECT DISTINCT kind FROM main.records').all()) if(workKind(kind)) {
        db.prepare('INSERT OR REPLACE INTO work.records SELECT * FROM main.records WHERE kind=?').run(kind);
        db.prepare('DELETE FROM main.records WHERE kind=?').run(kind);
      }
      db.exec('PRAGMA main.user_version=2; COMMIT');
    } catch(error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
  }
  return {
    db,
    checkMailSpace: bytes => checkMailSpace(dir, bytes),
    ids(kind) { return db.prepare(`SELECT id FROM ${table(kind)} WHERE kind=?`).all(kind).map(r=>r.id).concat(accounts.list(kind).map(r=>r.id)); },
    list(kind) { return db.prepare(`SELECT value FROM ${table(kind)} WHERE kind=?`).all(kind).map(r=>JSON.parse(r.value)).concat(accounts.list(kind)); },
    get(kind,id) {
      if (accountRecord(kind,id)) return accounts.get(kind,id);
      const row=db.prepare(`SELECT value FROM ${table(kind)} WHERE kind=? AND id=?`).get(kind,id);
      return row?JSON.parse(row.value):null;
    },
    put(kind,item) {
      item.id ||= randomUUID();
      if (accountRecord(kind,item.id)) return accounts.put(kind,item);
      db.prepare(`INSERT OR REPLACE INTO ${table(kind)} VALUES (?,?,?)`).run(kind,item.id,JSON.stringify(item));
      return item;
    },
    remove(kind,id) { return accountRecord(kind,id)?accounts.remove(kind,id):db.prepare(`DELETE FROM ${table(kind)} WHERE kind=? AND id=?`).run(kind,id); },
    resetMail(clearWork) {
      if (clearWork) db.exec('DELETE FROM work.records');
      else {
        // Dated reply reminders live on sent messages until the source mailbox is cleared.
        const sent=db.prepare("SELECT kind,value FROM main.records WHERE kind='sent' OR kind LIKE '%/sent'").all();
        for(const row of sent) {
          const mail=JSON.parse(row.value);
          if(!mail.analysis?.waiting || mail.dismissedAt || mail.manualStatus==='done') continue;
          for(const {slot,edit,date,title} of replyDates({...mail,...mail.analysis})) if(date) {
            this.put(row.kind.replace(/sent$/,'todos'),{id:'reply-'+mail.id+'-'+slot,text:title,due:date,time:edit.time || '',
              description:edit.description ?? mail.analysis.summary,kind:'task',section:'언젠가',status:'open',source:'calendar',scheduleEdited:true});
          }
        }
        db.exec(`UPDATE work.records SET value=json_remove(value,'$.threadId','$.sentId')
          WHERE (json_extract(value,'$.threadId') IS NOT NULL OR json_extract(value,'$.sentId') IS NOT NULL)`);
        db.exec("DELETE FROM work.records WHERE (kind='drafts' OR kind LIKE '%/drafts') AND json_extract(value,'$.status')='sent'");
      }
      clearOriginals(db);
      db.exec("DELETE FROM main.records WHERE NOT (kind='meta' AND id='pop3-cleanup-v1')");
    },
    resetAccounts() { db.exec('DELETE FROM accounts.entries'); }
  };
}
export function seed(store) {
 if (!store.get('settings','main')) store.put('settings',{id:'main',name:'사용자',budget:30,model:'',provider:'openai',replyHours:24,quietStart:19,quietEnd:8,draftFolder:'Drafts',syncDays:14});
 if (store.get('meta','pop3-cleanup-v1')) return;
 store.db.exec('BEGIN IMMEDIATE');
 try {
   const examples = new Set(store.list('threads').filter(t => t.demo === true).map(t => t.id));
   for (const id of examples) store.remove('threads', id);
   for (const kind of ['todos','drafts','messages','feedback','audit','reminders']) {
     for (const row of store.list(kind)) {
       if (examples.has(row.threadId)) {
         if (kind === 'drafts' || (kind === 'todos' && !['todo-1','todo-2','todo-3'].includes(row.id))) {
           store.put(kind, { ...row, threadId: null });
         } else store.remove(kind, row.id);
       } else if (kind === 'reminders' && examples.has(row.id)) store.remove(kind, row.id);
     }
   }
   const welcome = store.get('notes','welcome');
   if (welcome?.title === '이번 주 업무 메모' && !welcome.versions?.length && typeof welcome.body === 'string' && createHash('sha256').update(welcome.body).digest('hex') === '0d00eeb51cd356dd79e907254cf54a6fc51e5c5283f982bd16a19fdd01cbbe0e') store.remove('notes','welcome');
   store.put('meta',{id:'pop3-cleanup-v1',value:true});
   store.db.exec('COMMIT');
 } catch (error) { if (store.db.isTransaction) store.db.exec('ROLLBACK'); throw error; }
}
export function markdown(todos){return periods.map(section=>`## ${section}\n`+todos.filter(t=>todoPeriod(t.section)===section&&!['suggested','dismissed'].includes(t.status)).map(t=>`- [${t.status==='done'?'x':' '}] ${t.text}${t.due?` due:${t.due}`:''}${t.tag?` #${t.tag}`:''}${t.threadId?` [메일](mms://thread/${t.threadId})`:''}`).join('\n')).join('\n\n');}

// POP3 records use a separate SQLite namespace for each verified mailbox.
// Older browser imports have no verified owner and stay in their original namespace.
export function mailboxStore(store, account) {
  const kindFor = kind => account ? 'pop3/' + account + '/' + kind : 'local/' + kind;
  const sinceWhere=`FROM main.records WHERE kind=? AND ${mailKinds} AND ${observedDate} >= julianday(?)`;
  const personal = (kind, item) => ['todos', 'drafts'].includes(kind) && item && !item.threadId;
  return {
    checkMailSpace:store.checkMailSpace,
    ids: kind => store.ids(kindFor(kind)),
    analysisMail(kind,since) {
      const rows=store.db.prepare(`SELECT value ${sinceWhere}`)
        .all(kindFor(kind),new Date(since).toISOString());
      return rows.map(row=>JSON.parse(row.value));
    },
    hasAnalysisMail(kind,since) {
      return !!store.db.prepare(`SELECT 1 ${sinceWhere} LIMIT 1`).get(kindFor(kind),new Date(since).toISOString());
    },
    openTodoMail(kind) {
      // Only routing headers are needed to connect a new reply to an older open task.
      const key=kind==='sent'?'$.sentId':'$.threadId';
      return store.db.prepare(`SELECT id,json_extract(value,'$.subject') AS subject,
        json_extract(value,'$.email') AS email,json_extract(value,'$.recipients') AS recipients,
        json_extract(value,'$.messageId') AS messageId,json_extract(value,'$.replyToIds') AS replies
        FROM main.records WHERE kind=? AND id IN (SELECT json_extract(value,?)
        FROM work.records WHERE kind=? AND json_extract(value,'$.status')='open')`)
        .all(kindFor(kind),key,kindFor('todos')).map(row=>({...row,recipients:JSON.parse(row.recipients || 'null'),
          replyToIds:JSON.parse(row.replies || '[]')}));
    },
    sentStats() {
      return store.db.prepare(`SELECT count(json_extract(value,'$.analysis')) AS analyzed,
        count(*) FILTER (WHERE json_extract(value,'$.analysis.waiting')=1 AND json_extract(value,'$.dismissedAt') IS NULL
        AND json_extract(value,'$.manualStatus') IS NOT 'done') AS waiting FROM main.records WHERE kind=?`).get(kindFor('sent'));
    },
    olderWaiting(since) {
      return store.db.prepare(`SELECT value FROM main.records WHERE kind=? AND ${mailKinds} AND
        ${observedDate}<julianday(?) AND json_extract(value,'$.analysis.waiting')=1 AND
        json_extract(value,'$.dismissedAt') IS NULL AND json_extract(value,'$.manualStatus') IS NOT 'done'`)
        .all(kindFor('sent'),new Date(since).toISOString()).map(row=>JSON.parse(row.value));
    },
    originalIds:()=>originalIds(store.db,account),
    getOriginal:id=>readOriginal(store.db,account,id),
    putOriginal(id, original, recordBytes = 0) {
      const data = ArrayBuffer.isView(original) ? {source:original} : original;
      store.checkMailSpace(data.source.byteLength + recordBytes);
      this.transaction(() => writeOriginal(store.db,account,id,data));
    },
    transaction(write) {
      // Nested mailbox initialization participates in its caller's atomic commit.
      if (store.db.isTransaction) return write();
      store.db.exec('BEGIN IMMEDIATE');
      try { write(); store.db.exec('COMMIT'); }
      catch (error) {
        // SQLITE_FULL may already have rolled back the transaction.
        if (store.db.isTransaction) store.db.exec('ROLLBACK');
        throw error;
      }
    },
    list(kind) {
      const rows = store.list(kindFor(kind));
      if (kind === 'todos') rows.sort((a,b) => (b.receivedAt || '').localeCompare(a.receivedAt || '') ||
        (a.threadId || '').localeCompare(b.threadId || '') || (a.order || 0) - (b.order || 0));
      return !account && ['todos','drafts'].includes(kind)
        ? rows.concat(store.list(kind).filter(item => personal(kind, item))) : rows;
    },
    get(kind, id) {
      const current = store.get(kindFor(kind), id);
      if (current || account) return current;
      const old = store.get(kind, id);
      return personal(kind, old) ? old : null;
    },
    put(kind, item) {
      if (!account && item.id && personal(kind, store.get(kind, item.id))) return store.put(kind, item);
      return store.put(kindFor(kind), item);
    },
    remove(kind, id) {
      if (!account && personal(kind, store.get(kind,id))) store.remove(kind,id);
      return store.remove(kindFor(kind),id);
    },
  };
}
