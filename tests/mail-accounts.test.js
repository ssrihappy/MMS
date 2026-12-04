import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {createStore} from '../server/store.js';
import {mailAccounts} from '../server/mail-accounts.js';

test('legacy connection keeps both roles and sender selection survives restart',()=>{
  const store=createStore(mkdtempSync(join(tmpdir(),'mms-roles-')));
  try {
    store.put('meta',{id:'pop3-account',account:'me@example.test'});
    let accounts=mailAccounts(store);
    assert.equal(accounts.sender,'me@example.test');
    assert.equal(accounts.get(accounts.sender).receive,true);
    accounts.update('sender@example.test','gmail',{send:true});
    accounts=mailAccounts(store);
    assert.equal(accounts.list.length,2);assert.equal(accounts.sender,'sender@example.test');
    accounts.remove(accounts.sender);assert.equal(mailAccounts(store).sender,'');
  } finally {store.db.close();}
});

test('two provider inboxes share the briefing, and replies are handed off to the selected sender’s webmail',async()=>{
  const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(r=>probe.close(r));
  const child=spawn(process.execPath,['--import','./tests/fixtures/provider-mail.js','server/index.js','--production'],{
    env:{...process.env,MMS_DATA_DIR:mkdtempSync(join(tmpdir(),'mms-multi-')),MMS_EPHEMERAL_AUTH:'1',PORT:String(port)},
    stdio:['ignore','pipe','ignore'],windowsHide:true});
  const request=(path,method='GET',body)=>fetch('http://127.0.0.1:'+port+'/api'+path,{method,
    headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const state=async()=>(await request('/state')).json();
  const gmail='inbox@example.test',naver='mms.fixture+send@naver.com';
  try {
    for await(const chunk of child.stdout) if(chunk.toString().includes('MMS ready')) break;
    for(const [email,provider] of [[gmail,'gmail'],[naver,'naver']]) {
      assert.equal((await request('/mail/login','POST',{email,provider,password:'fixture',receive:email===gmail,send:email===naver})).status,200);
    }
    assert.equal((await state()).mailAccounts.find(a=>a.email===naver).receive,false);
    assert.equal((await request('/mail/accounts/'+naver,'PATCH',{receive:true})).status,200);
    let s=await state();
    for(let i=0;s.sync.running && i<100;i++){await new Promise(r=>setTimeout(r,20));s=await state();}
    assert.deepEqual(s.threads.map(t=>t.mailAccount).sort(),[gmail,naver]);
    assert.equal(s.sendAccount,naver);assert.equal(s.mailAccounts.filter(a=>a.send).length,1);
    const thread=s.threads.find(t=>t.mailAccount===gmail);
    const generate=()=>request('/drafts/generate','POST',{threadId:thread.id,prompt:'답장'});
    const d=await (await generate()).json(),review={to:d.to,body:d.body,subject:d.subject,updatedAt:d.updatedAt};
    assert.equal(d.to,'person@example.test');
    assert.equal((await request('/drafts/'+d.id+'/send','POST',{...review,from:gmail})).status,410);
    assert.equal((await request('/drafts/'+d.id+'/save','POST',{...review,from:naver})).status,200);
    assert.equal((await request('/drafts/'+d.id+'/send','POST',{...review,from:naver})).status,410);
    assert.equal((await state()).drafts[0].status,'saved');
    await request('/mail/accounts/'+gmail,'PATCH',{receive:false});
    assert.deepEqual((await state()).threads.map(t=>t.mailAccount),[naver]);
    assert.equal((await request('/threads/'+thread.id+'/open')).status,404);
    await request('/mail/accounts/'+naver,'PATCH',{send:false});
    assert.equal((await state()).sendAccount,'');assert.equal((await generate()).status,400);
    await request('/mail/accounts/'+gmail,'PATCH',{receive:true,send:true});
    assert.equal((await state()).threads.length,2);
  } finally {child.kill();}
});
