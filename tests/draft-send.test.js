import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { createStore, mailboxStore } from '../server/store.js';
import { sendDraft, recoverInterruptedSends } from '../server/smtp.js';

function setup() {
  const db = createStore(mkdtempSync(join(tmpdir(), 'mms-draft-send-')));
  const account = 'from@example.test', workspace = mailboxStore(db, account);
  const draft = workspace.put('drafts', { id:'first', status:'local', to:'dest@example.test',
    subject:'회신 드립니다', body:'검토했습니다.\n감사합니다.', messageId:'<original@example.test>' });
  const review = { from:account, to:draft.to, subject:draft.subject, body:draft.body };
  return { db, workspace, account, draft, review, send: (factory, input=review) => sendDraft({account, workspace}, draft.id, input, () => {}, factory) };
}

test('stored draft is submitted once with confirmed sender, recipient, reply headers and Korean body', async () => {
  const f = setup(), deliveries = [], envelope = [];
  const server = createServer(socket => {
    socket.write('220 localhost SMTP\r\n');
    let message;
    createInterface({input:socket, crlfDelay:Infinity}).on('line', line => {
      if (message) {
        if (line === '.') { deliveries.push(message.join('\r\n')); message = null; socket.write('250 queued\r\n'); }
        else message.push(line.replace(/^\.\./,'.'));
      } else if (line.startsWith('EHLO')) socket.write('250 localhost\r\n');
      else if (/^(MAIL FROM|RCPT TO):/.test(line)) { envelope.push(line); socket.write('250 ok\r\n'); }
      else if (line === 'DATA') { message = []; socket.write('354 continue\r\n'); }
      else if (line === 'QUIT') socket.end('221 bye\r\n');
    });
  });
  await new Promise(r => server.listen(0,'127.0.0.1',r));
  const transport = () => nodemailer.createTransport({host:'127.0.0.1',port:server.address().port,secure:false});
  try {
    await assert.rejects(f.send(transport,{ ...f.review, subject:'다른 제목' }), {status:409});
    const first = f.send(transport);
    await assert.rejects(f.send(transport), {status:409});
    const sent = await first;
    assert.equal(sent.status,'sent'); assert.ok(sent.sentAt);
    assert.equal((await f.send(transport)).sentMessageId,sent.sentMessageId);
    assert.equal(deliveries.length,1); assert.deepEqual(envelope,['MAIL FROM:<from@example.test>','RCPT TO:<dest@example.test>']);
    const mail = await simpleParser(deliveries[0]);
    assert.equal(mail.subject,f.draft.subject); assert.equal(mail.text.trim(),f.draft.body);
    assert.equal(mail.inReplyTo,f.draft.messageId); assert.equal(mail.messageId,sent.sentMessageId);
    assert.equal(f.workspace.get('drafts','first'),null);
    const [record]=f.workspace.list('sent');
    assert.equal(record.body,f.draft.body);
    assert.deepEqual(record.replyToIds,[f.draft.messageId]);
    assert.equal(record.messageId,sent.sentMessageId);
  } finally { f.db.db.close(); await new Promise(r => server.close(r)); }
});

test('rejected mail can be retried, but unacknowledged and interrupted submissions cannot be resent', async () => {
  const f=setup();
  const fails = error => () => ({ async sendMail(){ throw error; }, close(){} });
  try {
    await assert.rejects(f.send(fails(Object.assign(Error(),{responseCode:550}))),/접수되지/);
    assert.equal(f.workspace.get('drafts','first').status,'local');
    await assert.rejects(f.send(fails(Object.assign(Error(),{code:'ETIMEDOUT'}))),/접수 여부/);
    assert.equal(f.workspace.get('drafts','first').status,'send_unknown');
    f.workspace.put('drafts',{...f.draft,status:'sending'});
    recoverInterruptedSends(f.db.db);
    await assert.rejects(f.send(()=>assert.fail('must not connect after restart')),{status:409});
    f.workspace.put('drafts',{...f.draft,to:'person@example.test, extra@example.test'});
    await assert.rejects(f.send(()=>assert.fail('must not connect with invalid recipient'),{...f.review,to:'person@example.test, extra@example.test'}),/메일 주소 한 개/);
  } finally { f.db.db.close(); }
});
