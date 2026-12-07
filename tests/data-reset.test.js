import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { chromium } from 'playwright';
import { createStore, mailboxStore } from '../server/store.js';
import { windowsProtect } from '../server/account-store.js';
import { createVault } from '../server/vault.js';

test('legacy settings, profiles, credentials and work migrate and reopen in separate databases',()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-migrate-')), path=join(dir,'mms.sqlite');
  const old=new DatabaseSync(path);
  old.exec('PRAGMA journal_mode=WAL; CREATE TABLE records(kind TEXT,id TEXT,value TEXT,PRIMARY KEY(kind,id))');
  const insert=old.prepare('INSERT INTO records VALUES (?,?,?)');
  insert.run('pop3/test@example.test/meta','profile',JSON.stringify({id:'profile',signature:'migration-private-signature'}));
  insert.run('settings','main',JSON.stringify({id:'main',name:'migration-private-name'}));
  insert.run('notes','note',JSON.stringify({id:'note',body:'saved work'}));
  old.close();
  const legacy=join(dir,'credentials.dpapi');
  if(process.platform==='win32') writeFileSync(legacy,windowsProtect(Buffer.from(JSON.stringify({strata:{token:'migration-private-token'}}))));
  try {
    for(let run=0;run<2;run++) {
      const store=createStore(dir);
      try {
        const vault=createVault(dir,store);
        assert.equal(mailboxStore(store,'test@example.test').get('meta','profile').signature,'migration-private-signature');
        assert.equal(store.get('settings','main').name,'migration-private-name');
        assert.equal(store.db.prepare("SELECT count(*) AS n FROM main.records").get().n,0);
        assert.equal(store.db.prepare("SELECT value FROM work.records WHERE kind='notes'").get().value,JSON.stringify({id:'note',body:'saved work'}));
        if(process.platform==='win32' && vault.persistent) {assert.equal(vault.get('strata').token,'migration-private-token');assert.equal(existsSync(legacy),false);}
      } finally {store.db.close();}
    }
    for(const name of ['accounts.sqlite','mms.sqlite','workspace.sqlite'])
      assert.equal(readFileSync(join(dir,name)).includes(Buffer.from('migration-private-')),false);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('settings reset buttons isolate mailbox, work and account data',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-reset-'));
  const account='reset@example.test';
  function seedMail(store) {
    const ws=mailboxStore(store,account);
    ws.put('threads',{id:'msg',subject:'test',state:'open',category:'참고',receivedAt:'2026-01-01',sender:'tester'});
    ws.putOriginal('msg',Buffer.from('original'));
    ws.put('sent',{id:'sent',subject:'response',sentAt:'2026-01-02',analysis:{waiting:true,due:'2026-01-07'}});
  }
  const fixture=createStore(dir),ws=mailboxStore(fixture,account);
  fixture.put('meta',{id:'mail-accounts',sender:account,accounts:[{email:account,provider:'mailplug',receive:true}]});
  fixture.put('notes',{id:'note',body:'note',versions:[]});
  ws.put('meta',{id:'profile',signature:'custom closing'});
  ws.put('todos',{id:'task',text:'scheduled work',due:'2026-01-01',status:'open',threadId:'msg',section:'오늘'});
  ws.put('drafts',{id:'draft',subject:'work',status:'local',threadId:'msg'});
  seedMail(fixture);
  fixture.db.close();
  const probe=createServer().listen(0,'127.0.0.1'); await once(probe,'listening');
  const port=probe.address().port;await new Promise(r=>probe.close(r));
  const child=spawn(process.execPath,['server/index.js','--production'],{
    env:{...process.env,PORT:String(port),MMS_DATA_DIR:dir,MMS_EPHEMERAL_AUTH:'1'},stdio:['ignore','pipe','ignore'],windowsHide:true
  });
  let browser;
  try {
    for await(const chunk of child.stdout) if(chunk.toString().includes('MMS ready')) break;
    const base='http://localhost:'+port, state=async()=>(await fetch(base+'/api/state')).json();
    browser=await chromium.launch({channel:'chrome'});
    const page=await browser.newPage();
    await page.goto(base+'/?view=settings',{waitUntil:'domcontentloaded'});
    async function reset(name,scope) {
      page.once('dialog',dialog=>dialog.accept());
      const response=page.waitForResponse(r=>r.url().endsWith('/api/reset/'+scope));
      await page.getByRole('button',{name,exact:true}).click();
      assert.equal((await response).status(),200);
    }
    page.once('dialog',dialog=>dialog.dismiss());
    await page.getByRole('button',{name:'메일함 초기화',exact:true}).click();
    assert.equal((await state()).threads.length,1);
    await reset('메일함 초기화','mail');
    let s=await state();
    assert.equal(s.threads.length+s.sentItems.length,0);
    assert.equal(s.todos.find(t=>t.id==='task').threadId,undefined);
    assert.ok(s.todos.some(t=>t.due==='2026-01-07'));
    assert.equal(s.notes.length+s.drafts.length,2);
    assert.equal(s.settings.signature,'custom closing');
    const check=createStore(dir);
    assert.equal(mailboxStore(check,account).getOriginal('msg'),null);
    seedMail(check);check.db.close();
    await reset('모든 저장 정보 초기화','work');
    s=await state();
    assert.equal(s.threads.length+s.sentItems.length+s.todos.length+s.notes.length+s.drafts.length,0);
    assert.equal(s.settings.signature,'custom closing');assert.equal(s.mailAccount,account);
    const refill=createStore(dir);
    seedMail(refill);refill.put('notes',{id:'keep',body:'keep'});refill.db.close();
    await reset('계정정보 초기화','accounts');
    s=await state();
    assert.equal(s.mailAccounts.length,0);assert.equal(s.notes.length,1);
    assert.equal(s.settings.strataBaseUrl,'http://localhost:8080/v1');
    const saved=createStore(dir);
    try {
      const ws=mailboxStore(saved,account);
      assert.equal(ws.get('meta','profile'),null);assert.ok(ws.getOriginal('msg'));assert.ok(ws.get('threads','msg'));
    } finally {saved.db.close();}
  } finally {
    await browser?.close();
    if(child.exitCode===null) {const stopped=once(child,'exit');child.kill();await stopped;}
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
});
