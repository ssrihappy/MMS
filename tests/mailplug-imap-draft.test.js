import test from 'node:test';
import assert from 'node:assert/strict';
import {simpleParser} from 'mailparser';
import {saveMailplugImapDraft} from '../server/mailplug-imap-draft.js';

function fixture() {
  const account='owner@example.test',messages=new Map(),trash=new Map();
  let nextUid=20,card={id:'d',status:'local',updatedAt:'initial',subject:'초안',body:'첫 본문',to:'',cc:'',
    includeOriginal:true,originalQuote:'> 원문',messageId:'<reply@example.test>'};
  const client={
    capabilities:new Map([['MOVE',true]]),
    list:async()=>[{path:'Drafts',specialUse:'\\Drafts'},{path:'Trash',specialUse:'\\Trash'}],
    mailboxOpen:async()=>({uidValidity:5n,uidNext:nextUid}),
    search:async q=>[...messages].filter(([,m])=>q.header.subject===m.envelope.subject).map(([uid])=>uid),
    fetchOne:async uid=>messages.get(uid)||false,
    async append(path,source,flags){
      assert.equal(path,'Drafts');assert.ok(flags.includes('\\Draft'));
      const p=await simpleParser(source),uid=nextUid++;
      messages.set(uid,{source,envelope:{subject:p.subject,messageId:p.messageId,from:p.from.value,to:p.to?.value,cc:p.cc?.value}});
      return {uid};
    },
    async messageMove(uid,path,{uid:byUid}){
      assert.ok(byUid);assert.equal(path,'Trash');assert.ok(messages.has(uid));
      trash.set(uid,messages.get(uid));messages.delete(uid);return true;
    }
  };
  const mailbox={account,provider:'mailplug',access:{imap:fn=>fn(client)},
    workspace:{get:()=>structuredClone(card),put:(_,r)=>(card=structuredClone(r))}};
  const save=(fields={})=>saveMailplugImapDraft(mailbox,'d',{from:account,updatedAt:card.updatedAt,
    to:card.to,cc:card.cc,subject:card.subject,body:card.body,replace:card.status==='saved',...fields},
    'https://gw.mailplug.com/mail/inbox',()=>{},()=>{});
  return {save,client,messages,trash,get card(){return card;}};
}

test('settings IMAP resaves only the reviewed draft, including renamed subjects, recipients and reply headers',async()=>{
  const f=fixture(),first=await f.save();
  f.messages.set(90,{...f.messages.get(first.remoteId),envelope:{...f.messages.get(first.remoteId).envelope,messageId:'<other@example.test>'}});
  const next=await f.save({subject:'수정 제목',body:'수정 <본문>',to:'one@example.test',cc:'two@example.test'});
  const parsed=await simpleParser(f.messages.get(next.remoteId).source);
  assert.equal(parsed.subject,'수정 제목');assert.match(parsed.html,/수정 &lt;본문&gt;<br><br>&gt; 원문/);
  assert.equal(parsed.inReplyTo,'<reply@example.test>');assert.equal(parsed.cc.value[0].address,'two@example.test');
  assert.deepEqual([...f.trash.keys()],[first.remoteId]);assert.deepEqual([...f.messages.keys()],[90,next.remoteId]);
  assert.equal((await f.save()).remoteId,next.remoteId);
  assert.equal((await f.save({updatedAt:first.updatedAt})).remoteId,next.remoteId);
  await assert.rejects(f.save({updatedAt:'stale',body:'stale content'}),/다시 열어/);
  assert.equal(f.messages.size,2);
});

test('recovery after an APPEND acknowledgement is lost reuses the verified copy',async()=>{
  const f=fixture();await f.save();
  const append=f.client.append;
  f.client.append=async(...args)=>{await append(...args);throw Error('connection closed after APPEND');};
  await assert.rejects(f.save({body:'두 번째 본문'}),/closed/);
  assert.equal(f.card.status,'save_unknown');assert.equal(f.messages.size,2);assert.equal(f.trash.size,0);
  f.client.append=()=>assert.fail('duplicate APPEND');
  const result=await f.save({resume:true});
  assert.equal(result.body,'두 번째 본문');assert.equal(result.imapPending,null);
  assert.equal(f.messages.size,1);assert.equal(f.trash.size,1);
});

test('an IMAP server without APPENDUID exposes its newly stored draft after a fresh SELECT',async()=>{
  const f=fixture(),append=f.client.append,open=f.client.mailboxOpen,search=f.client.search;
  let stale=false,writes=0;
  f.client.append=async(...args)=>{writes++;await append(...args);stale=true;return {};};
  f.client.search=(...args)=>stale?[]:search(...args);
  f.client.mailboxOpen=(...args)=>{stale=false;return open(...args);};
  const saved=await f.save();
  assert.equal(saved.status,'saved');assert.equal(writes,1);assert.equal(f.messages.size,1);
});

test('retry after a lost MOVE reply completes without moving a second item',async()=>{
  const f=fixture();await f.save();
  const move=f.client.messageMove;
  f.client.messageMove=async(...args)=>{await move(...args);throw Error('lost MOVE reply');};
  await assert.rejects(f.save({body:'세 번째 본문'}),/lost MOVE/);
  assert.equal(f.messages.size,1);assert.equal(f.trash.size,1);
  f.client.messageMove=()=>assert.fail('duplicate MOVE');
  assert.equal((await f.save({resume:true})).status,'saved');
});

test('unverified changes in either copy never move the old draft',async()=>{
  const f=fixture(),first=await f.save();
  const original=f.messages.get(first.remoteId),originalBytes=original.source;
  original.source=Buffer.concat([originalBytes,Buffer.from('\r\nchanged')]);
  await assert.rejects(f.save({body:'새 본문'}),/변경됐거나/);
  assert.equal(f.card.status,'saved');assert.equal(f.messages.size,1);
  original.source=originalBytes;
  const append=f.client.append;
  f.client.append=async(...args)=>{const r=await append(...args);f.messages.get(r.uid).source=Buffer.from('Subject: other\r\n\r\nwrong');return r;};
  await assert.rejects(f.save({body:'새 본문'}),/본문을 확인/);
  assert.equal(f.trash.size,0);assert.ok(f.messages.has(first.remoteId));
});
