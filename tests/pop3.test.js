import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect as tcp } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withMailbox, importMailbox } from '../server/pop3.js';
import { createStore, mailboxStore, seed } from '../server/store.js';

test('first sync covers the previous calendar month and remembers deleted and excluded UIDLs across restarts', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-pop-history-')),account='owner@example.test';
  const started=new Date(2024,2,31,12).getTime(),boundary=new Date(2024,1,29,12).getTime();
  const dates=[boundary,boundary-1000,started], reads=[], headers=[];
  const mime=n=>Buffer.from('Date: '+new Date(dates[n-1]).toUTCString()+'\r\nSubject: Test '+n+'\r\n\r\nbody');
  const box={list:async()=>dates.map((_,i)=>({number:i+1,uid:'uid-'+(i+1)})).reverse(),
    headers:async n=>{headers.push(n);return n===1?null:mime(n);},read:async n=>{reads.push(n);return mime(n);}};
  let db=createStore(dir),ws=mailboxStore(db,account);
  try {
    const sync=(time)=>importMailbox(box,ws,account,2,time);
    assert.deepEqual(await sync(started),{added:1,scanned:3,remaining:1});
    const [mail]=ws.list('threads');ws.remove('threads',mail.id);
    db.db.close();db=createStore(dir);ws=mailboxStore(db,account);
    dates.push(boundary-1000); // A newly arrived UID can contain an older sender date.
    assert.deepEqual(await sync(started+86400000),{added:2,scanned:4,remaining:0});
    assert.deepEqual(await sync(started+86400000),{added:0,scanned:4,remaining:0});
    assert.deepEqual(headers,[3,2,1]);assert.deepEqual(reads,[3,4,1]);
    assert.deepEqual(ws.list('threads').map(m=>m.subject).sort(),['Test 1','Test 4']);
  } finally {db.db.close();}
});

test('POP3 login, MIME decoding, UIDL backfill and account switching', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mms-pop3-'));

  const db = createStore(directory);
  const commands = [];
  const server = createServer(socket => {
    socket.write('+OK fixture\r\n');
    let pending = '';
    socket.on('data', data => {
      pending += data.toString();
      while (pending.includes('\r\n')) {
        const split = pending.indexOf('\r\n');
        const command = pending.slice(0, split);
        pending = pending.slice(split + 2);
        const verb = command.split(' ')[0];
        commands.push(verb);
        if (verb === 'USER') socket.write('+OK\r\n');
        else if (verb === 'PASS') socket.write(command === 'PASS fixture-only' ? '+OK\r\n' : '-ERR secret should stay private\r\n');
        else if (verb === 'UIDL') socket.write('+OK\r\n1 first\r\n2 second\r\n.\r\n');
        else if (verb === 'TOP') socket.write('+OK\r\nDate: '+new Date().toUTCString()+'\r\n\r\n.\r\n');
        else if (verb === 'RETR') {
          const subject = Buffer.from('수신 확인').toString('base64');
          socket.write(['+OK', 'Subject: =?UTF-8?B?' + subject + '?=', 'From: Sender <from@example.org>',
            'To: test@example.org', 'Content-Type: multipart/mixed; boundary=part', '', '--part',
            'Content-Type: text/plain; charset=utf-8', '', '회신 부탁드립니다.', '..dot', '--part',
            'Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename=file.bin',
            'Content-Transfer-Encoding: base64', '', 'YWJj', '--part--', '.', ''].join('\r\n'));
        } else if (verb === 'QUIT') socket.end('+OK\r\n');
        else assert.fail('unexpected command ' + verb);
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const options = { password:'fixture-only', connect(config) {
    assert.equal(config.host, 'pop3.mailplug.co.kr'); assert.equal(config.port, 995);
    assert.equal(config.rejectUnauthorized, true); assert.equal(config.servername, config.host);
    return tcp(server.address().port, '127.0.0.1');
  } };
  const sync = account => withMailbox(account, box => importMailbox(box, mailboxStore(db, account), account, 1), options);
  try {
    const a = 'test@example.org', b = 'second@example.org';
    assert.deepEqual(await sync(a), { added: 1, scanned: 2, remaining: 1 });
    const store = mailboxStore(db, a);
    const [mail] = store.list('threads');
    assert.equal(mail.subject, '수신 확인'); assert.equal(mail.role, 'To');
    assert.match(mail.body, /회신 부탁드립니다\./); assert.match(mail.body, /\n\.dot/);
    store.put('threads', { ...mail, state: 'done' });
    assert.equal((await sync(a)).remaining, 0); assert.equal((await sync(a)).added, 0);
    assert.equal(store.get('threads', mail.id).state, 'done');
    store.remove('threads',mail.id);
    assert.equal((await sync(a)).added,0);
    assert.equal(store.get('threads',mail.id),null);
    assert.equal(mailboxStore(db, b).get('threads', mail.id), null);
    assert.equal((await sync(b)).added, 1);
    options.password='wrong-password';
    await assert.rejects(() => sync(a), e => e.code === 'mail_login_required' && !/secret|wrong-password/.test(e.message));
    assert.equal(commands.filter(v => v === 'RETR').length, 3);
    assert.equal(commands.filter(v => v === 'TOP').length, 3);
  } finally { db.db.close(); await new Promise(r => server.close(r)); }
});

test('migration removes sample mail, preserves real mail and user work, and runs once', () => {
  const db = createStore(mkdtempSync(join(tmpdir(), 'mms-upgrade-')));
  try {
    db.put('threads', { id: 'demo-1', demo: true });
    db.put('todos', { id: 'todo-1', threadId: 'demo-1' });
    db.put('drafts', { id: 'user-draft', threadId: 'demo-1', body: '내 초안' });
    db.put('threads', { id: 'real', source: 'browser' });
    seed(db); seed(db);
    assert.deepEqual(db.ids('threads'), ['real']); assert.deepEqual(db.ids('todos'), []);
    assert.equal(db.get('drafts', 'user-draft').body, '내 초안');
    assert.equal(db.get('drafts', 'user-draft').threadId, null);
    assert.deepEqual(mailboxStore(db, '').ids('threads'), []);
  } finally { db.db.close(); }
});
