import tls from 'node:tls';
import { appPassword } from './mailplug-auth.js';
import { createHash } from 'node:crypto';
import { simpleParser } from 'mailparser';
import { initializeMailHistory } from './mail-history.js';
import { prepareOriginal } from './mail-storage.js';

const host = 'pop3.mailplug.co.kr';
const authError = () => Object.assign(Error('POP3 로그인에 실패했습니다. 메일 주소, 등록한 앱 비밀번호와 웹메일의 POP3 사용 설정을 확인해 주세요.'), { code: 'mail_login_required' });

export function mailAddress(value) {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (address.length > 254 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/u.test(address)) throw Error('도메인을 포함한 전체 메일 주소를 입력해 주세요.');
  return address;
}

// Keep MIME bytes intact until the parser has read the message's charset.
async function* lines(socket) {
  let tail = Buffer.alloc(0);
  for await (const chunk of socket) {
    const data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    let start = 0, end;
    while ((end = data.indexOf('\r\n', start)) >= 0) {
      yield data.subarray(start, end);
      start = end + 2;
    }
    tail = data.subarray(start);
    if (tail.length > 1024 * 1024) throw Error('POP3 응답의 한 줄이 너무 깁니다.');
  }
}

export async function withMailbox(account, work, { password, connect = tls.connect } = {}) {
  const address = mailAddress(account);
  const key = appPassword(password);
  const socket = connect({ host, port: 995, servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2' });
  socket.setTimeout(30000, () => socket.destroy(Error('POP3 연결 시간이 초과되었습니다.')));
  const input = lines(socket);
  async function line() {
    const item = await input.next();
    if (item.done) throw Error('POP3 서버와의 연결이 끊어졌습니다.');
    return item.value;
  }
  async function response(auth = false) {
    const reply = (await line()).toString('ascii');
    if (/^\+OK(?: |$)/.test(reply)) return;
    if (auth && reply.startsWith('-ERR')) throw authError();
    throw Error('Mailplug 서버가 POP3 요청을 처리하지 못했습니다.');
  }
  async function command(value, auth = false) {
    socket.write(value + '\r\n');
    await response(auth);
  }
  async function* multiline() {
    while (true) {
      const data = await line();
      if (data.length === 1 && data[0] === 46) return;
      yield data[0] === 46 ? data.subarray(1) : data;
    }
  }
  try {
    await response();
    await command('USER ' + address, true);
    await command('PASS ' + key, true);
    let topSupported=true;
    async function readLines() {
      const chunks=[],newline=Buffer.from('\r\n');
      for await (const line of multiline()) chunks.push(line,newline);
      return Buffer.concat(chunks);
    }
    const result = await work({
      async list() {
        await command('UIDL');
        const items = [];
        for await (const data of multiline()) {
          const match = /^(\d+)\s+(\S+)$/.exec(data.toString('ascii'));
          if (!match) throw Error('메일 고유 번호를 읽을 수 없습니다.');
          items.push({ number: Number(match[1]), uid: match[2] });
        }
        return items.sort((a, b) => b.number - a.number);
      },
      async headers(number) {
        if (!topSupported) return null;
        socket.write('TOP '+number+' 0\r\n');
        const reply=(await line()).toString('ascii');
        if (reply.startsWith('-ERR')) {topSupported=false;return null;}
        if (!/^\+OK(?: |$)/.test(reply)) throw Error('메일 헤더를 읽을 수 없습니다.');
        return readLines();
      },
      async read(number) {
        await command('RETR ' + number);
        return readLines();
      },
    });
    await command('QUIT');
    return result;
  } finally { socket.destroy(); }
}

const threadId = (account, uid) => createHash('sha256').update(account + '\0' + uid).digest('hex');
export const parseOriginal = source => simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
function attachmentsOf(mail) {
  return mail.attachments.map((file, index) => ({ name: file.filename || '첨부파일-' + (index + 1), size: file.size }));
}

function replyHeaders(mail) {
  const addresses=field=>(mail.headers.get(field)?.value || []).flatMap(value=>value.group || [value])
    .filter(value=>value.address).map(({name,address})=>({name,address}));
  return {recipients:{to:addresses('to'),cc:addresses('cc')},replyTo:addresses('reply-to'),
    references:[mail.references || mail.inReplyTo || []].flat()};
}

export async function replySource(workspace,thread) {
  if (thread.replyTo && thread.references) return thread;
  const raw=workspace.getOriginal(thread.id);
  if (!raw) return thread;
  let end=raw.indexOf('\r\n\r\n');
  if (end<0) end=raw.indexOf('\n\n');
  const mail=await parseOriginal(end<0?raw:raw.subarray(0,end));
  const from=mail.from?.value?.[0];
  const headers=replyHeaders(mail);
  return {...thread,...headers,email:from?.address || thread.email,sender:from?.name || thread.sender,
    recipients:{to:headers.recipients.to.length?headers.recipients.to:thread.recipients?.to,
      cc:headers.recipients.cc.length?headers.recipients.cc:thread.recipients?.cc},
    messageId:mail.messageId || thread.messageId};
}

export async function restoreOriginal(workspace, account, id, password) {
  let source=workspace.getOriginal(id);
  const cached=!!source;
  if (!source) {
    if (!password) throw Error('첨부파일을 가져오려면 메일 계정에 다시 로그인해 주세요.');
    source=await withMailbox(account,async box=>{
      const item=(await box.list()).find(item=>threadId(account,item.uid)===id);
      if (!item) throw Error('받은메일함에서 원본을 찾을 수 없습니다.');
      return box.read(item.number);
    },{password});
  }
  const mail = await parseOriginal(source);
  const data = cached ? null : await prepareOriginal(source);
  workspace.transaction(() => {
    const thread = workspace.get('threads', id);
    const next = { ...thread, body: mail.text || '', attachments: attachmentsOf(mail) };
    const bytes = Buffer.byteLength(JSON.stringify(next));
    if (data) workspace.putOriginal(id, data, bytes);
    else workspace.checkMailSpace(bytes);
    workspace.put('threads', next);
  });
}

function deliveryDate(mail) {
  const received=mail.headers.get('received');
  for (const header of [received || []].flat()) {
    const match=typeof header==='string' && /;\s*([^;]+)$/.exec(header);
    if (match && Number.isFinite(Date.parse(match[1]))) return new Date(match[1]);
  }
  return mail.date;
}

export async function importMailbox(box, store, account, limit, now=Date.now()) {
  const history=initializeMailHistory(store,now);
  const all=(await box.list()).map(item=>({...item,id:threadId(account,item.uid)}));
  const protocol=box.source || 'pop3';
  if (!history.messageIdsIndexed) {
    store.transaction(()=>{
      const sources=new Set();
      for (const thread of store.list('threads')) {
        sources.add(thread.source);
        if (thread.messageId) store.put('pop3-seen',{id:'message:'+thread.messageId,source:thread.source});
      }
      history.snapshots=history.snapshotTaken?Object.fromEntries([...sources].map(source=>[source,true])):{};
      history.messageIdsIndexed=true;
      store.put('meta',history);
    });
  }
  if (protocol==='pop3' && !history.snapshots?.[protocol]) {
    store.transaction(()=>{
      for (const {id} of all) if (!store.get('pop3-seen',id)) store.put('pop3-initial',{id});
      store.put('meta',{...history,snapshots:{...history.snapshots,[protocol]:true}});
    });
  }
  const known=new Set(store.ids('pop3-seen'));
  const initial=new Set(store.ids('pop3-initial'));
  const pending=all.filter(item=>!known.has(item.id));
  let added = 0;
  const batch=pending.slice(0,limit);
  for (const { number, id, initialCutoff } of batch) {
    let source,mail,identity;
    if (initial.has(id) || box.source==='imap') {
      const header=await box.headers(number);
      if (header===false) continue; // IMAP UID expunged after SEARCH.
      if (!header) source=await box.read(number);
      mail=await parseOriginal(header || source);
      if (mail.messageId) identity='message:'+mail.messageId;
      const stamp=(box.deliveryDate?.(number) || deliveryDate(mail))?.getTime();
      if ((identity && store.get('pop3-seen',identity)) || ((initial.has(id) || initialCutoff!=null) && (!Number.isFinite(stamp) || stamp<(initialCutoff ?? history.inboxSince)))) {
        store.transaction(()=>{store.put('pop3-seen',{id});store.remove('pop3-initial',id);});
        continue;
      }
    }
    if (!source) {
      source=await box.read(number);
      if (source===false) continue;
      mail=await parseOriginal(source);
    }
    identity=mail.messageId?'message:'+mail.messageId:null;
    if (identity && store.get('pop3-seen',identity)) {
      store.transaction(()=>{store.put('pop3-seen',{id});store.remove('pop3-initial',id);});
      continue;
    }
    const headers = mail.headers, body = mail.text || '';
    const from = headers.get('from')?.value?.[0] || {};
    const {recipients,replyTo,references}=replyHeaders(mail);
    const includesAccount = field => recipients[field].some(x => x.address.toLowerCase() === account);
    const received = box.deliveryDate?.(number) || deliveryDate(mail);
    const date = received instanceof Date && Number.isFinite(received.getTime()) ? received : new Date();
    const quote = body.split(/\r?\n/).find(line => /회신|부탁|요청/.test(line))?.slice(0, 300) || '';
    const thread = { id, subject: headers.get('subject') || '(제목 없음)', sender: from.name || from.address || '발신자 미상',
      email: from.address || '', org: '', body, summary: quote || body.slice(0, 160), quote,
      category: quote ? '회신 필요' : '참고', classificationPending:true, priority: 'P3', role: includesAccount('to') ? 'To' : includesAccount('cc') ? 'CC' : '미확인',
      state: 'open', tag: '받은메일', receivedAt: date.toISOString(), time: date.toLocaleString('ko-KR'),
      source: box.source || 'pop3', recipients, replyTo, references, observedAt:new Date().toISOString(), importedAt: new Date(now).toISOString(), analysis: '본문 규칙 분류', messageId: headers.get('message-id') || null,
      replyToIds:[mail.inReplyTo,...[mail.references || []].flat()].filter(Boolean),attachments: attachmentsOf(mail) };
    const original = await prepareOriginal(source);
    store.transaction(() => {
      store.putOriginal(id, original, Buffer.byteLength(JSON.stringify(thread)));
      if (!initial.has(id) && initialCutoff == null) {
        const last = store.get('meta','inbox-arrival');
        thread.arrivalSequence = Math.max(Date.now(), (last?.sequence || 0) + 1);
        store.put('meta',{id:'inbox-arrival',sequence:thread.arrivalSequence});
      }
      store.put('threads', thread);
      store.put('pop3-seen',{id});
      if (identity) store.put('pop3-seen',{id:identity});
      if (initial.has(id)) store.remove('pop3-initial',id);
    });
    added++;
  }
  return { added, scanned: all.length, remaining: pending.length - batch.length };
}
