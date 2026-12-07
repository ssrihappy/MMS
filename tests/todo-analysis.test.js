import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore, mailboxStore, markdown } from '../server/store.js';
import { createTodoAnalysis } from '../server/todo-analysis.js';

test('analysis reads newest first, commits complete batches and resumes without reopening completed tasks', async () => {
  const db = createStore(mkdtempSync(join(tmpdir(), 'mms-todos-')));
  const account = 'person@example.org', workspace = mailboxStore(db, account);
  const settings = { provider:'strata', strataModel:'selected-model', name:'테스트' };
  const calls = [];
  let invalid = true;
  const ai = { available: () => true, async text(config, instruction, {recipient, messages}) {
    assert.equal(config.strataModel, 'selected-model'); assert.equal(recipient.email, account);
    calls.push(messages.map(m=>m.subject));
    if (invalid && calls.length === 2) return '{"messages":[]}';
    return JSON.stringify({messages:messages.map(m=>({ n:m.n, tasks: m.subject==='3' ? [] : [{text:'확인 '+m.subject, assignedToMe:true, importance:'normal',period:m.subject==='6'?'금주':undefined}] })).reverse()});
  }};
  const make = () => createTodoAnalysis({account, workspace, ai, now:()=>Date.UTC(2026,10,8), emit() {}});
  try {
    for (let i=1;i<=7;i++) workspace.put('threads',{id:String(i),subject:String(i),body:'보내 주세요.',receivedAt:'2026-11-0'+i,state:i===7?'done':'open'});
    const first=make();
    const run=first.analyze(settings);
    await assert.rejects(first.analyze(settings), {status:409});
    await assert.rejects(run, /체크리스트/);
    assert.deepEqual(calls, [['6','5','4','3','2'],['1']]);
    assert.equal(first.state.running,false);
    assert.equal(workspace.ids('todo-analysis').length,5);
    const [newest]=workspace.list('todos');
    workspace.put('todos',{...newest,status:'done'});
    invalid=false;
    assert.deepEqual(await make().analyze(settings),{processed:1,added:1});
    assert.deepEqual(await make().analyze(settings),{processed:0,added:0});
    const todos=workspace.list('todos');
    assert.deepEqual(todos.map(t=>t.threadId),['6','5','4','2','1']);
    assert.equal(todos[0].status,'done');
    assert.equal(todos[0].section,'금주');
    assert.equal(todos[1].section,'언젠가');
    assert.match(markdown(todos),/\[x\] 확인 6/);
    assert.deepEqual(mailboxStore(db,'other@example.org').list('todos'),[]);
  } finally { db.db.close(); }
});

test('manual and hourly analysis combine both mailboxes, persist the next run and process changes once', async () => {
  const db=createStore(mkdtempSync(join(tmpdir(),'mms-auto-todos-')));
  const account='owner@example.test',workspace=mailboxStore(db,account),hour=3600000;
  const config={provider:'strata',strataModel:'test',name:'담당자'};
  let time=Date.UTC(2026,11,3),syncs=0,release;
  const requests=[];
  const incoming={id:'in',subject:'견적',email:'partner@example.test',receivedAt:'2026-12-01',body:'자료 부탁드립니다.',messageId:'<in@example.test>'};
  const sent={id:'out',subject:'RE: 견적',recipients:[incoming.email],sentAt:'2026-12-02',body:'금요일에 자료를 보내겠습니다.',messageId:'<out@example.test>'};
  const ai={available:()=>true,async text(config,instruction,{messages}){
    requests.push(messages);
    if(requests.length===1) await new Promise(r=>{release=r;});
    if(requests.length===3) throw Error('AI unavailable');
    return JSON.stringify({messages:messages.map(m=>({n:m.n,tasks:m.existingTasks.length?[]:
      [{text:'견적 자료 보내기',assignedToMe:true,importance:'normal'},{text:'상대가 하는 일',assignedToMe:false,importance:'high'}],
      completedIds:m.existingTasks.filter(t=>t.status==='open').map(t=>t.id)}))});
  }};
  const make=()=>createTodoAnalysis({account,workspace,ai,settings:()=>config,emit(){},now:()=>time,async prepare(){
    syncs++;workspace.put('threads',incoming);workspace.put('sent',sent);
  }});
  try {
    let service=make();
    time+=hour/2;await service.tick();assert.equal(syncs,0);
    const first=service.analyze(config);
    while(!release) await new Promise(r=>setImmediate(r));
    await assert.rejects(service.analyze(config),{status:409});await service.tick();
    release();assert.deepEqual(await first,{processed:2,added:1});
    assert.deepEqual(requests[0][0].newMessages.map(m=>m.direction),['sent','received']);
    assert.equal(workspace.list('todos')[0].sentId,'out');
    workspace.put('threads',{...incoming,id:'reply',observedAt:new Date(time).toISOString(),subject:'완료 확인',replyToIds:[sent.messageId],messageId:'<reply>',receivedAt:'2026-12-03',body:'보내주신 자료 받았습니다.'});
    service=make();time+=hour-1;await service.tick();assert.equal(syncs,1);
    time++;await service.tick();assert.equal(syncs,2);
    assert.equal(requests[1][0].context.length,2);
    assert.equal(requests[1][0].newMessages.length,1);
    assert.equal(workspace.list('todos')[0].status,'done');
    time+=hour;await service.tick();assert.equal(requests.length,2);
    workspace.put('sent',{...sent,id:'new',messageId:'<new>',subject:'다음 회의',sentAt:'2026-12-04'});
    time+=hour;await service.tick();assert.equal(service.state.error,'AI unavailable');
    time+=hour;await make().tick();assert.equal(requests.length,4);
    assert.ok(workspace.get('todo-analysis','sent:new'));
  } finally { db.db.close(); }
});

test('upgrading a mailbox ignores old work, retries the assigned AI, and imports late arrivals once',async()=>{
  const db=createStore(mkdtempSync(join(tmpdir(),'mms-todo-window-')));
  const account='owner@example.test', workspace=mailboxStore(db,account);
  let time=Date.UTC(2026,11,7,10),connected=false;
  const boundary=time-14*86400000, calls=[],related=[];
  const settings={provider:'strata',aiAssignments:{other:'openai'},openaiModel:'chosen'};
  const ai={available:config=>connected && config.model==='chosen',async text(config,prompt,{messages}){
    calls.push(messages.flatMap(m=>m.newMessages.map(x=>x.subject)));
    related.push(...messages.filter(m=>m.subject==='late').flatMap(m=>m.existingTasks.map(t=>t.id)));
    return JSON.stringify({messages:messages.map(m=>({n:m.n,tasks:[]}))});
  }};
  const make=()=>createTodoAnalysis({workspace,account,ai,emit(){},settings:()=>settings,now:()=>time});
  try {
    workspace.put('meta',{id:'mail-import-history',inboxSince:null,sentSince:null});
    for (const [id,stamp] of [['old',boundary-1],['edge',boundary]]) {
      workspace.put('threads',{id,messageId:'<'+id+'>',receivedAt:new Date(stamp).toISOString(),subject:id,body:id});
      workspace.put('sent',{id,sentAt:new Date(stamp).toISOString(),subject:'sent '+id,body:id,recipients:[]});
    }
    workspace.put('todos',{id:'keep',threadId:'old',source:'ai',status:'open',text:'existing'});
    const service=make();
    await assert.rejects(service.analyze(settings),/OpenAI/);
    connected=true;await service.tick();
    assert.deepEqual(calls.flat().sort(),['edge','sent edge']);
    time+=3600000;
    workspace.put('threads',{id:'late',replyToIds:['<old>'],receivedAt:new Date(boundary-86400000).toISOString(),
      observedAt:new Date(time).toISOString(),subject:'late',body:'late'});
    await make().analyze(settings);await make().analyze(settings);
    assert.deepEqual(calls.flat().sort(),['edge','late','sent edge']);
    assert.equal(workspace.get('todos','keep').status,'open');
    assert.deepEqual(related,['keep']);
  } finally { db.db.close(); }
});
