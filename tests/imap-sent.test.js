import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readSentFolder,sentCollector } from '../server/imap-sent.js';
import { imapBatch } from '../server/imap-cursor.js';
import { createWaiting } from '../server/waiting.js';
import { createStore,mailboxStore } from '../server/store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('sent backfill keeps its two-week boundary and skips deleted mail after a restart or UID change',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-sent-history-')),account='me@example.test';
  let time=new Date(2024,2,31,12).getTime(),db=createStore(dir),ws=mailboxStore(db,account),validity=1;
  const boundary=time-14*86400000,downloaded=[],windows=[];
  const stamps=[boundary-1,boundary,time];
  const client={
    list:async()=>[{specialUse:'\\Sent',path:'Sent'}],mailboxOpen:async()=>({uidValidity:validity,uidNext:stamps.length+1}),
    search:async({since})=>{windows.push(+since);return [1,2,3];},
    fetchAll:async ids=>ids.map(uid=>({uid,envelope:{messageId:'<'+uid+'>',subject:'메일 '+uid,from:[{address:account}],date:new Date(stamps[uid-1])},
      bodyStructure:{type:'text/plain',part:'1'}})),
    download:async uid=>{downloaded.push(uid);return {content:Readable.from(['body'])};}
  };
  const config={maxSyncMessages:1,syncDays:1};
  const make=()=>createWaiting({workspace:ws,account,now:()=>time,ai:{},emit(){},collectSent:sentCollector({account,
    readImap:(config,known,knownMessages,persist)=>readSentFolder(client,account,config,known,knownMessages,persist,ws)})});
  try {
    await make().syncSent(config);
    const [first]=ws.list('sent');ws.remove('sent',first.id);
    db.db.close();db=createStore(dir);ws=mailboxStore(db,account);
    time+=3*86400000;
    await make().syncSent(config);await make().syncSent(config);
    assert.deepEqual(downloaded,[3,2]);assert.deepEqual(windows,[boundary]);
    validity++;stamps[1]=time;stamps[2]=time;
    await make().syncSent(config);
    assert.deepEqual(downloaded,[3,2]);assert.equal(ws.list('sent').length,1);
    assert.ok(ws.get('sent-seen','imapId:'+JSON.stringify(['Sent','2',3])));
  } finally {db.db.close();}
});

test('IMAP reads the sent folder read-only, skips imported UIDs and attachments, and handles HTML mail',async()=>{
  const account='me@example.test',config={syncDays:30,maxSyncMessages:1};
  const client={
    list:async()=>[{name:'받은메일함',path:'INBOX'},{specialUse:'\\Sent',path:'INBOX.Sent'}],
    mailboxOpen:async(path,options)=>{assert.equal(path,'INBOX.Sent');assert.equal(options.readOnly,true);return {uidValidity:41n};},
    search:async()=>[1,2,3],
    fetchAll:async uids=>{assert.deepEqual(uids,[3,2]);return uids.map(uid=>({uid,envelope:{
      subject:'확인 요청',from:[{address:uid===2?'alias@example.test':account}],cc:[{address:'partner@example.test'}],
      date:uid===3?new Date(0):new Date(),messageId:'<m2@example.test>'},bodyStructure:{type:'multipart/mixed',childNodes:[
        {type:'text/plain',part:'1',disposition:'attachment'},{type:'text/html',part:'2'}]}}));},
    download:async(uid,part,options)=>{assert.equal(uid,2);assert.equal(part,'2');assert.equal(options.uid,true);
      return {content:Readable.from(['<p>회신 부탁드립니다.</p>'])};}
  };
  const [sent]=await readSentFolder(client,account,config,new Set(['["INBOX.Sent","41",1]']));
  assert.equal(sent.imapId,'["INBOX.Sent","41",2]');assert.equal(sent.messageId,'<m2@example.test>');
  assert.deepEqual(sent.recipients,['partner@example.test']);assert.match(sent.body,/회신 부탁드립니다/);
});

test('IMAP is preferred and a browser opens only after an explicit request',async()=>{
  const calls=[],workspace={get:()=>null};let rejected=false;
  const collect=sentCollector({account:'owner@example.test',
    readImap:async()=>{calls.push('imap');if(rejected)throw Error('IMAP 거절');return [];},
    webmail:{collectSent:async(_config,_account,_known,interactive)=>{assert.ok(interactive);calls.push('login');return [];}}});
  assert.equal((await collect({},workspace,false,true)).method,'IMAP');
  rejected=true;await assert.rejects(collect({},workspace,false,true),/IMAP 거절/);
  assert.equal((await collect({},workspace,true,false)).method,'웹메일');
  rejected=false;assert.equal((await collect({},workspace,false,false)).method,'IMAP');
  assert.deepEqual(calls,['imap','imap','login','imap']);
});

test('empty initial IMAP window skips old UIDs and an interrupted delta resumes after restart',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-uid-window-')),account='owner@example.test';
  const start=Date.now(), since=start-14*86400000;
  let db=createStore(dir),ws=mailboxStore(db,account),uidNext=81;
  const searches=[];
  const client={async search(query){
    searches.push(query);
    if (query.since) return [];
    return [80,81,82,83];
  }};
  const read=()=>imapBatch(client,ws,'INBOX',{uidValidity:3n,uidNext},since,2,start);
  try {
    let batch=await read();assert.deepEqual(batch.uids,[]);batch.commit();
    batch=await read();assert.deepEqual(batch.uids,[]);assert.equal(searches.length,1);
    uidNext=84;batch=await read();assert.deepEqual(batch.uids,[81,82]);
    db.db.close();db=createStore(dir);ws=mailboxStore(db,account);
    batch=await read();assert.deepEqual(batch.uids,[81,82]);batch.commit();
    batch=await read();assert.deepEqual(batch.uids,[83]);batch.commit();
    assert.deepEqual((await read()).uids,[]);
    assert.deepEqual(searches.slice(1).map(q=>q.uid),['81:*','81:*','83:*']);
  } finally {db.db.close();}
});
