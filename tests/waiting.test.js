import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore,mailboxStore } from '../server/store.js';
import { createWaiting } from '../server/waiting.js';

test('sent polling survives restart and coalesces draft transfers during a collection',async()=>{
  const store=createStore(mkdtempSync(join(tmpdir(),'mms-sent-poll-')));
  const account='owner@example.test',workspace=mailboxStore(store,account);
  let time=Date.UTC(2026,11,3),calls=0,release;
  const load=()=>createWaiting({workspace,account,emit(){},now:()=>time,async collectSent(_config,_saved,interactive,background){
    assert.equal(interactive,false);assert.equal(background,true);
    calls++;
    if (calls===2) await new Promise(resolve=>{release=resolve;});
    return {method:'IMAP',messages:[]};
  }});
  try {
    let waiting=load();
    await waiting.tick({});
    time+=29999;
    waiting=load();
    await waiting.refresh({},false,true);
    await waiting.tick({});
    assert.equal(calls,1);
    time++;
    const poll=waiting.tick({});
    assert.equal(calls,2);
    const draft=waiting.afterDraft({});
    assert.equal(draft,waiting.afterDraft({}));
    assert.equal(calls,2);
    release();await Promise.all([poll,draft]);
    assert.equal(calls,3);
    time+=10000;
    await waiting.afterDraft({});
    assert.equal(calls,4);
    time+=20000;
    await waiting.tick({});assert.equal(calls,4);
    time+=10000;
    await waiting.tick({});assert.equal(calls,5);
  } finally {store.db.close();}
});

test('completed mail expires after 24 hours across restarts and old holds resume AI tracking',()=>{
  const store=createStore(mkdtempSync(join(tmpdir(),'mms-completed-')));
  const workspace=mailboxStore(store,'owner@example.test');
  let time=Date.UTC(2026,11,3);
  const load=()=>createWaiting({workspace,account:'owner@example.test',emit(){},now:()=>time});
  try {
    const mail={analysis:{waiting:true},sentAt:new Date(time-86400000*5).toISOString(),body:'원문'};
    workspace.put('sent',{...mail,id:'old',manualStatus:'done'});
    workspace.put('sent',{...mail,id:'held',manualStatus:'on_hold'});
    workspace.put('sent',{...mail,id:'pending'});
    const waiting=load();
    assert.deepEqual(waiting.list().map(m=>m.id).sort(),['held','pending']);
    assert.throws(()=>waiting.updateStatus(['held'],'on_hold'));
    waiting.updateStatus(['pending'],'done');
    time+=86400000-1;
    waiting.updateStatus(['pending'],'done');
    assert.equal(load().listAll().filter(m=>m.status==='done').length,2);
    time++;
    assert.deepEqual(load().listAll().map(m=>m.id),['held']);
    assert.equal(workspace.get('sent','pending').body,'원문');
  } finally {store.db.close();}
});

test('sent mail, successful SMTP records and subsequent replies update the same waiting item',async()=>{
  const store=createStore(mkdtempSync(join(tmpdir(),'mms-waiting-')));
  const account='owner@example.test',workspace=mailboxStore(store,account), recipients=['partner@example.test'];
  const sent={webId:'7',sentAt:'2026-12-01T10:00:00Z',subject:'일정',body:'금요일까지 일정을 알려주세요.',recipients,messageId:'<one@example.test>'};
  workspace.put('drafts',{id:'out',sentMessageId:sent.messageId,sentAt:sent.sentAt,sentFrom:account,status:'sent',to:recipients[0],subject:sent.subject,body:sent.body});
  workspace.put('drafts',{id:'unconfirmed',status:'send_unknown',subject:'제외'});
  let calls=0;
  const ai={available:()=>true,text:async(config,prompt,{messages})=>{
    calls++;assert.equal(messages.length,1);
    return JSON.stringify({messages:[{n:1,waiting:messages[0].replies.length===0,summary:'상대방에게 일정 확인을 요청했습니다.',
      due:'2026-12-04',quote:'금요일까지 일정을 알려주세요.'}]});
  }};
  const waiting=createWaiting({account,workspace,ai,now:()=>Date.UTC(2026,11,4),emit(){},collectSent:async(_config,saved)=>({method:'웹메일',messages:saved.get('sent-seen','webId:7')?[]:[sent]})});
  try {
    await waiting.refresh({});
    assert.equal(waiting.list().length,1);assert.equal(waiting.list()[0].due,'2026-12-04');
    assert.equal(workspace.list('sent').length,1);await waiting.refresh({});assert.equal(calls,1);
    workspace.put('threads',{id:'unrelated',subject:'RE: 일정',email:'other@example.test',receivedAt:'2026-12-02T00:00:00Z',body:'기타'});
    await waiting.refresh({});assert.equal(calls,1);
    workspace.put('threads',{id:'reply',subject:'주제 변경',replyToIds:[sent.messageId],email:recipients[0],receivedAt:'2026-12-02T01:00:00Z',body:'확정 일정을 보냅니다.'});
    await waiting.refresh({});assert.equal(calls,2);assert.equal(waiting.list().length,0);
    workspace.remove('threads','reply');
    await waiting.refresh({});assert.equal(waiting.list().length,1);
    const id=waiting.list()[0].id;
    assert.throws(()=>waiting.updateStatus([id,'missing'],'done'));
    assert.equal(waiting.list().length,1);
    waiting.updateStatus([id],'done');
    await waiting.refresh({});
    assert.equal(waiting.listAll()[0].status,'done');
    assert.equal(waiting.list().length,0);
    waiting.updateStatus([id],'auto');
    assert.equal(waiting.list().length,1);
    waiting.updateStatus([id],'dismissed');waiting.updateStatus([id],'dismissed');
    const restored=createWaiting({account,workspace,ai,now:()=>Date.UTC(2026,11,4),emit(){},collectSent:async()=>({messages:[sent],method:'웹메일'})});
    await restored.refresh({});
    assert.equal(restored.list().length,0);
    assert.equal(workspace.get('sent',id).body,sent.body);
    assert.equal(mailboxStore(store,'other@example.test').list('sent').length,0);
  } finally {store.db.close();}
});
