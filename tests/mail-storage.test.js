import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mailStorage, optimizeMail, prepareOriginal } from '../server/mail-storage.js';
import { createStore, mailboxStore } from '../server/store.js';
import { checkMailSpace, checkUpdateSpace, workspaceHeadroom } from '../server/storage.js';
import { importMailbox } from '../server/pop3.js';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

function fixture(t, legacy=false) {
  const dir=mkdtempSync(join(tmpdir(),'mms-mail-storage-'));
  if (legacy) {
    const db=new DatabaseSync(join(dir,'mms.sqlite'));
    db.exec('PRAGMA auto_vacuum=NONE; CREATE TABLE mail_originals(mailbox TEXT,thread_id TEXT,source BLOB NOT NULL,PRIMARY KEY(mailbox,thread_id))');
    db.close();
  }
  const store=createStore(dir);
  t.after(()=>{store.db.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  return {store,db:store.db,dir,box:mailboxStore(store,'box@example.test')};
}

const original=Buffer.from('Date: '+new Date().toUTCString()+'\r\nSubject: first\r\n\r\n'+'안녕하세요\r\n'.repeat(16000));

test('the import budget includes the searchable body even if the original compresses well',async t=>{
  const {box}=fixture(t);
  const inbox={list:async()=>[{uid:'large',number:1}],headers:async()=>original,read:async()=>original};
  const mock=t.mock.method(fs,'statfsSync',()=>({bsize:1,bavail:workspaceHeadroom+200*1024}));
  syncBuiltinESMExports();
  try {
    await assert.rejects(importMailbox(inbox,box,'box@example.test',10),{code:'storage_low'});
    assert.deepEqual(box.originalIds(),[]);
    assert.deepEqual(box.ids('threads'),[]);
    assert.deepEqual(box.ids('pop3-seen'),[]);
  } finally {mock.mock.restore();syncBuiltinESMExports();}
});

test('inbox and sent originals round-trip, stay isolated and never duplicate on reimport',async t=>{
  const {store,box,db}=fixture(t);
  const inbox={list:async()=>[{uid:'unique',number:1}], headers:async()=>original,read:async()=>original};
  assert.equal((await importMailbox(inbox,box,'box@example.test',10)).added,1);
  assert.equal((await importMailbox(inbox,box,'box@example.test',10)).added,0);
  const [id]=box.originalIds();
  assert.deepEqual(box.getOriginal(id),original);
  const other=mailboxStore(store,'other@example.test');
  assert.equal(other.getOriginal(id),null);
  other.putOriginal(id,await prepareOriginal(Buffer.from('raw')));
  const sent=Buffer.concat([original,randomBytes(4096)]);
  box.putOriginal('sent:one',await prepareOriginal(sent));
  assert.deepEqual(box.getOriginal('sent:one'),sent);
  assert.deepEqual(box.originalIds(),[id]);
  assert.equal(mailStorage(db).packedCount,2);
  assert.ok(mailStorage(db).savedBytes > original.length);
  const noise=randomBytes(14000);
  assert.equal((await prepareOriginal(noise)).bytes,undefined);
  box.putOriginal(id,await prepareOriginal(noise));
  assert.deepEqual(box.getOriginal(id),noise);
  assert.equal(mailStorage(db).packedCount,1);
  assert.equal(other.getOriginal(id).toString(),'raw');
  db.exec('UPDATE mail_originals_deflate SET bytes=bytes-1');
  assert.throws(()=>box.getOriginal('sent:one'),/무결성/);
  box.transaction(()=>store.resetMail(false));
  assert.equal(box.getOriginal('sent:one'),null);
  assert.equal(other.getOriginal(id),null);
  assert.equal(mailStorage(db).originalBytes,0);
});

for (const legacy of [true,false]) {
  test('optimize reclaims pages without changing originals or workspace ('+(legacy?'legacy':'new')+')',t=>{
    const {store,box,db,dir}=fixture(t,legacy);
    const key='mail:box@example.test';
    store.put('credentials',{id:key,value:{password:'unchanged'}});
    box.put('drafts',{id:'draft',body:'keep'});
    box.putOriginal('old',original);
    box.putOriginal('sent:small',Buffer.from('ok'));
    const before=mailStorage(db);
    const result=optimizeMail(db,dir);
    assert.equal(result.compressed,1);
    assert.ok(result.releasedBytes>0);
    assert.equal(before.mailBytes-result.releasedBytes,mailStorage(db).mailBytes);
    assert.equal(db.prepare('PRAGMA main.auto_vacuum').get().auto_vacuum,2);
    assert.equal(mailStorage(db).reusableBytes,0);
    assert.equal(optimizeMail(db,dir).compressed,0);
    assert.deepEqual(box.getOriginal('old'),original);
    assert.equal(box.getOriginal('sent:small').toString(),'ok');
    assert.equal(box.get('drafts','draft').body,'keep');
    assert.equal(store.get('credentials',key).value.password,'unchanged');
    assert.equal(db.prepare('PRAGMA main.quick_check').get().quick_check,'ok');
  });
}

test('a failed replacement rolls back and never removes the only copy',async t=>{
  const {db,box,dir}=fixture(t);
  box.putOriginal('one',original);
  db.exec("CREATE TRIGGER interrupted BEFORE DELETE ON mail_originals BEGIN SELECT raise(ABORT,'interrupt'); END");
  assert.throws(()=>optimizeMail(db,dir),/interrupt/);
  assert.equal(db.isTransaction,false);
  assert.deepEqual(box.getOriginal('one'),original);
  assert.equal(mailStorage(db).packedCount,0);
  db.exec('DROP TRIGGER interrupted');
  assert.equal(optimizeMail(db,dir).compressed,1);
  assert.deepEqual(box.getOriginal('one'),original);
});

test('low service capacity defers compression, vacuum and updates and preserves usable DB space',t=>{
  const {db,box,dir}=fixture(t,true);
  for(let i=0;i<8;i++) box.putOriginal(String(i),original);
  let free=workspaceHeadroom-1,files=100;
  const mock=t.mock.method(fs,'statfsSync',()=>({bsize:1,bavail:free,bfree:2**30,files:100,ffree:files}));
  syncBuiltinESMExports();
  try {
    assert.equal(optimizeMail(db,dir).deferred,8);
    assert.throws(()=>checkUpdateSpace(dir,1024),{status:507});
    free=workspaceHeadroom+1024*1024;
    const result=optimizeMail(db,dir);
    assert.equal(result.compressed,8);
    assert.equal(result.needsSpace,true);
    assert.equal(result.releasedBytes,0);
    assert.ok(mailStorage(db).reusableBytes>0);
    assert.deepEqual(box.getOriginal('0'),original);
    files=0;
    assert.throws(()=>checkMailSpace(dir,1),/inode/);
    files=100;
    free=workspaceHeadroom+16*1024*1024;
    assert.ok(optimizeMail(db,dir).releasedBytes>0);
  } finally {mock.mock.restore();syncBuiltinESMExports();}
});

test('settings reports aggregate sizes and can optimize old mail on a narrow screen',async t=>{
  const {dir,box}=fixture(t,true);
  box.putOriginal('private-original',original);
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['server/index.js','--production'],{
    env:{...process.env,MMS_DATA_DIR:dir,MMS_EPHEMERAL_AUTH:'1',PORT:String(port)},
    stdio:['ignore','pipe','inherit'],windowsHide:true});
  let browser;
  try {
    for await (const chunk of child.stdout) if (chunk.toString().includes('MMS ready')) break;
    const info=async()=> (await fetch(origin+'/api/storage')).json();
    const before=await info();
    assert.equal(before.candidates,1);
    assert.ok(before.availableBytes>0 && before.workBytes>0 && before.accountBytes>0);
    assert.doesNotMatch(JSON.stringify(before),/private-original|example\.test|Subject|sqlite|password/);
    assert.equal((await fetch(origin+'/api/storage/optimize',{method:'POST'})).status,400);
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:390,height:860}});
    await page.goto(origin+'/?view=settings');
    const panel=page.getByRole('region',{name:'서버 저장 공간'});
    const action=panel.getByRole('button',{name:'저장 공간 최적화',exact:true});
    await action.waitFor();
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
    page.once('dialog',dialog=>dialog.dismiss());
    await action.click();
    assert.equal((await info()).candidates,1);
    page.once('dialog',dialog=>dialog.accept());
    const response=page.waitForResponse(r=>r.url().endsWith('/api/storage/optimize'));
    await action.click();
    assert.equal((await response).status(),202);
    await panel.getByText(/원문 1건을 압축/).waitFor();
    assert.ok(await action.isDisabled());
    const after=await info();
    assert.equal(after.job.result.compressed,1);
    assert.ok(after.mailBytes<before.mailBytes);
    assert.deepEqual(box.getOriginal('private-original'),original);
  } finally {
    await browser?.close();
    if(child.exitCode===null) {const exit=once(child,'exit');child.kill();await exit;}
  }
});
