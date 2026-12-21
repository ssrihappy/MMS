import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs, {mkdtempSync,rmSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createStore,mailboxStore} from '../server/store.js';
import {createMailAccess} from '../server/mail-access.js';
import {createWaiting} from '../server/waiting.js';
import {isStorageFull} from '../server/storage.js';
import {createTodoAnalysis} from '../server/todo-analysis.js';
import {recoverDraftTransfers} from '../server/draft-transfer.js';

test('reopening an initialized account and mailbox needs no write transaction',t=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-no-journal-'));
  const account='cached@example.test';
  const open=store=>{
    const workspace=mailboxStore(store,account);
    createWaiting({workspace,account});
    createTodoAnalysis({workspace,account});
    recoverDraftTransfers(store.db);
  };
  let store=createStore(dir);
  try {
    store.put('credentials',{id:'mail:'+account,value:{password:'fixture'}});
    open(store);
    store.db.close();
    const exec=DatabaseSync.prototype.exec;
    t.mock.method(DatabaseSync.prototype,'exec',function(sql){
      assert.doesNotMatch(sql,/BEGIN IMMEDIATE/i);
      return exec.call(this,sql);
    });
    store=createStore(dir);
    store.db.exec('PRAGMA query_only=ON');
    open(store);
    assert.equal(store.get('credentials','mail:'+account).value.password,'fixture');
  } finally {
    if (store.db.isOpen) store.db.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
});

// Exhaust a test AUTOINCREMENT sequence to make SQLite itself raise SQLITE_FULL
// from the selected write, without consuming space on the developer's disk.
function failWrite(db,schema,trigger) {
  db.exec(`CREATE TABLE ${schema}.exhausted(id INTEGER PRIMARY KEY AUTOINCREMENT);
    INSERT INTO ${schema}.exhausted VALUES(9223372036854775807);
    CREATE TRIGGER ${schema}.fail_write ${trigger}
    BEGIN INSERT INTO exhausted VALUES(NULL); END`);
}

test('failed draft deletion and app password save retain the previous data and can be retried',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-full-'));
  const store=createStore(dir), {db}=store;
  const account='inbox@example.test', key='mail:'+account;
  const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const request=(path,method='GET',body)=>fetch('http://127.0.0.1:'+port+'/api'+path,{
    method,headers:{'Content-Type':'application/json'},body:body && JSON.stringify(body)
  });
  const state=async()=> (await request('/state')).json();
  const login=password=>request('/mail/login','POST',{provider:'gmail',email:account,password,receive:true,send:true});
  let child;
  try {
    store.put('credentials',{id:key,value:{password:'old-password'}});
    store.put('meta',{id:'imports-paused'});
    const ws=mailboxStore(store,'');
    ws.put('drafts',{id:'draft',status:'local',body:'unchanged'});
    child=spawn(process.execPath,['--import','./tests/fixtures/provider-mail.js','server/index.js','--production'],{
      env:{...process.env,MMS_DATA_DIR:dir,MMS_EPHEMERAL_AUTH:'0',PORT:String(port)},
      stdio:['ignore','pipe','inherit'],windowsHide:true});
    for await(const chunk of child.stdout) if(chunk.toString().includes('MMS ready')) break;

    failWrite(db,'work','BEFORE DELETE ON records');
    const remove=()=>request('/drafts/draft','DELETE');
    const blocked=await remove();
    assert.equal(blocked.status,507);
    assert.match((await blocked.json()).error,/초안.*임시 공간/);
    assert.equal((await state()).drafts[0].body,'unchanged');
    db.exec('DROP TRIGGER work.fail_write');
    assert.equal((await remove()).status,200);
    assert.deepEqual((await state()).drafts,[]);

    // Fail the last write, after both the encrypted password and the roles changed.
    failWrite(db,'main',"BEFORE DELETE ON records WHEN OLD.id='imports-paused'");
    assert.equal((await login('bad-password')).status,400);
    const failed=await login('fixture');
    assert.equal(failed.status,507);
    const problem=await failed.json();
    assert.equal(problem.code,'storage_full');
    assert.match(problem.error,/앱 비밀번호.*저장.*공간/);
    assert.doesNotMatch(JSON.stringify(problem),/fixture|old-password/);
    assert.equal(store.get('credentials',key).value.password,'old-password');
    assert.deepEqual(store.get('meta','mail-accounts').accounts,[]);
    assert.deepEqual((await state()).mailAccounts,[]);
    assert.equal((await state()).importsPaused,true);
    db.exec('DROP TRIGGER main.fail_write; DROP TABLE main.exhausted');
    failWrite(db,'main',"BEFORE INSERT ON records WHEN NEW.id='todo-clock'");
    assert.equal((await login('fixture')).status,507);
    assert.equal(store.get('credentials',key).value.password,'old-password');
    assert.deepEqual(store.get('meta','mail-accounts').accounts,[]);
    assert.equal(mailboxStore(store,account).get('meta','mail-import-history'),null);
    assert.equal((await state()).importsPaused,true);
    db.exec('DROP TRIGGER main.fail_write');
    assert.equal((await login('fixture')).status,200);
    assert.equal(store.get('credentials',key).value.password,'fixture');
    assert.equal((await state()).sendAccount,account);
    assert.equal((await state()).importsPaused,false);
    const saved=store.get('credentials',key);
    failWrite(db,'accounts','BEFORE INSERT ON entries');
    const reauth=await login('fixture');
    assert.equal(reauth.status,507);
    assert.match((await reauth.json()).error,/앱 비밀번호/);
    assert.deepEqual(store.get('credentials',key),saved);
    assert.equal((await state()).mailAccounts[0].connected,true);
    db.exec('DROP TRIGGER accounts.fail_write');
    assert.equal((await login('fixture')).status,200);
    for(const schema of ['accounts','main','work'])
      assert.equal(db.prepare(`PRAGMA ${schema}.quick_check`).get().quick_check,'ok');
  } finally {
    if(child && child.exitCode===null) {const exit=once(child,'exit');child.kill();await exit;}
    db.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
});

test('mail import preserves working space, retries the same message and keeps protocol status',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-space-'));
  const store=createStore(dir), account='test@example.test', workspace=mailboxStore(store,account);
  const source=Buffer.from('Date: '+new Date().toUTCString()+'\r\nSubject: test\r\n\r\nbody');
  const access=createMailAccess({account,provider:'mailplug',workspace,credential:()=>({password:'fixture'})},{
    pop3:async(_,collect)=>collect({list:async()=>[{uid:'example',number:1}],headers:async()=>source,read:async()=>source})
  });
  let available=32*1024, sentCalls=0;
  const sent=createWaiting({workspace,account,emit(){},collectSent:async()=>{
    sentCalls++;
    return {messages:[],method:'IMAP'};
  }});
  const stat=t.mock.method(fs,'statfsSync',()=>({bavail:available,bfree:64*1024,bsize:1024}));
  syncBuiltinESMExports();
  try {
    await assert.rejects(access.inbox(1),{code:'storage_low',status:507});
    assert.deepEqual(access.protocols,{});
    assert.deepEqual(workspace.ids('threads'),[]);
    assert.deepEqual(workspace.originalIds(),[]);
    assert.deepEqual(workspace.ids('pop3-seen'),[]);
    available=0;
    await sent.syncSent({});
    assert.equal(sentCalls,0);
    assert.match(sent.state.sourceError,/여유 공간/);
    workspace.put('drafts',{id:'small',status:'local'});
    workspace.remove('drafts','small');
    available=64*1024;
    await sent.syncSent({});
    assert.equal(sentCalls,1);
    assert.equal(sent.state.sourceError,null);
    assert.equal((await access.inbox(1)).added,1);
    assert.equal(workspace.originalIds().length,1);
    assert.equal((await access.inbox(1)).added,0);
    const {db}=store;
    const pages=db.prepare('PRAGMA main.page_count').get().page_count;
    db.exec('PRAGMA main.max_page_count='+pages);
    assert.throws(()=>workspace.transaction(()=>db.exec('INSERT INTO mail_originals VALUES(1,2,zeroblob(1000000))')),isStorageFull);
    assert.equal(db.isTransaction,false);
  } finally {
    stat.mock.restore();syncBuiltinESMExports();
    store.db.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
});
