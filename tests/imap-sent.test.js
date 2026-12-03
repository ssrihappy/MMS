import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readSentFolder,sentCollector } from '../server/imap-sent.js';
import { createWaiting } from '../server/waiting.js';
import { createStore,mailboxStore } from '../server/store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('sent backfill keeps its first-month boundary and skips deleted mail after a restart or UID change',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-sent-history-')),account='me@example.test';
  let time=new Date(2024,2,31,12).getTime(),db=createStore(dir),ws=mailboxStore(db,account),validity=1;
  const boundary=new Date(2024,1,29,12).getTime(),downloaded=[],windows=[];
  const stamps=[boundary-1,boundary,time];
  const client={
    list:async()=>[{specialUse:'\\Sent',path:'Sent'}],mailboxOpen:async()=>({uidValidity:validity}),
    search:async({since})=>{windows.push(+since);return [1,2,3];},
    fetchAll:async ids=>ids.map(uid=>({uid,envelope:{messageId:'<'+uid+'>',subject:'메일 '+uid,from:[{address:account}],date:new Date(stamps[uid-1])},
      bodyStructure:{type:'text/plain',part:'1'}})),
    download:async uid=>{downloaded.push(uid);return {content:Readable.from(['body'])};}
  };
  const config={maxSyncMessages:1,syncDays:1};
  const make=()=>createWaiting({workspace:ws,account,now:()=>time,ai:{},emit(){},collectSent:sentCollector({account,password:()=>'',webmail:{},
    imap:(_a,_p,config,known,knownMessages,persist)=>readSentFolder(client,account,config,known,knownMessages,persist)})});
  try {
    await make().syncSent(config);
    const [first]=ws.list('sent');ws.remove('sent',first.id);
    db.db.close();db=createStore(dir);ws=mailboxStore(db,account);
    time+=3*86400000;
    await make().syncSent(config);await make().syncSent(config);
    assert.deepEqual(downloaded,[3,2]);assert.deepEqual(windows,[boundary,boundary,boundary]);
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
      subject:'확인 요청',from:[{address:uid===3?'else@example.test':account}],cc:[{address:'partner@example.test'}],
      date:new Date(),messageId:'<m2@example.test>'},bodyStructure:{type:'multipart/mixed',childNodes:[
        {type:'text/plain',part:'1',disposition:'attachment'},{type:'text/html',part:'2'}]}}));},
    download:async(uid,part,options)=>{assert.equal(uid,2);assert.equal(part,'2');assert.equal(options.uid,true);
      return {content:Readable.from(['<p>회신 부탁드립니다.</p>'])};}
  };
  const [sent]=await readSentFolder(client,account,config,new Set(['["INBOX.Sent","41",1]']));
  assert.equal(sent.imapId,'["INBOX.Sent","41",2]');assert.equal(sent.messageId,'<m2@example.test>');
  assert.deepEqual(sent.recipients,['partner@example.test']);assert.match(sent.body,/회신 부탁드립니다/);
});

test('saved credentials sync silently, auth refusal backs off, and web login only opens on request',async()=>{
  const calls=[];let rejected=false;
  const collect=sentCollector({account:'owner@example.test',password:()=>'fixture',now:()=>10000,
    imap:async(account,password)=>{calls.push('imap');assert.equal(password,'fixture');
      if(rejected)throw Object.assign(Error('IMAP 거절'),{code:'imap_auth'});return [];},
    webmail:{collectSent:async(config,account,known,interactive)=>{calls.push(interactive?'login':'session');return [];}}});
  assert.equal((await collect({},[],false,true)).method,'IMAP');
  rejected=true;assert.equal((await collect({},[],false,true)).method,'웹메일');
  await collect({},[],false,true);await collect({},[],true,false);
  rejected=false;assert.equal((await collect({},[],false,false)).method,'IMAP');
  assert.deepEqual(calls,['imap','imap','session','session','login','imap']);
});
