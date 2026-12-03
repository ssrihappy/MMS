import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.js';
import { createDiscord } from '../server/integrations.js';
import { createDiscordDigest } from '../server/discord-digest.js';

function setup(t) {
  const directory=mkdtempSync(join(tmpdir(),'mms-discord-'));
  const store=createStore(directory);
  t.after(()=>{store.db.close();rmSync(directory,{recursive:true,force:true});});
  let connection={id:'channel',since:0},time;
  const sent=[], boxes=[];
  const discord={connection:()=>connection,send:async content=>{sent.push(content);}};
  const scheduler=()=>createDiscordDigest({discord,store,receiveBoxes:()=>boxes,
    inbox:()=>'https://gw.mailplug.com/mail/inbox',port:4317,now:()=>time});
  return {discord,sent,boxes,scheduler,at:value=>{time=Date.parse(value+'+09:00');},connect:value=>{connection=value;}};
}

const mail=(subject,receivedAt,extra={})=>({id:subject,subject,receivedAt:receivedAt+'+09:00',
  sender:'기획팀',summary:'검토를 부탁드립니다.',state:'open',...extra});
const box=(provider,rows)=>({provider,account:provider+'@example.test',workspace:{list:()=>rows}});

test('weekend reports select open mail by Korean receipt date across accounts and link each item',async t=>{
  const f=setup(t),tick=f.scheduler();
  f.boxes.push(box('mailplug',[
    mail('전일 첫 메일','2026-07-31T00:00:00',{sourceUrl:'https://gw.mailplug.com/mail/read/123'}),
    mail('전일 마지막 메일','2026-07-31T23:59:59'),
    ...['done','on_hold','waiting'].map(state=>mail('제외'+state,'2026-07-31T12:00:00',{state})),
    mail('예시','2026-07-31T08:00:00',{demo:true}),
    mail('이전 메일','2026-07-30T23:59:59'),
  ]),box('gmail',[mail('당일 첫 메일','2026-08-01T00:00:00',{messageId:'<sample@example.test>'})]),
  box('naver',[mail('당일 마지막 메일','2026-08-01T17:00:00',{id:'safe-id'}),mail('늦은 메일','2026-08-01T17:01:00')]));
  f.at('2026-08-01T08:59:59');await tick();assert.equal(f.sent.length,0);
  f.at('2026-08-01T09:00:00');await Promise.all([tick(),tick()]);
  assert.equal(f.sent.length,1);assert.match(f.sent[0],/전일.*2026-07-31.*2건/);
  assert.match(f.sent[0],/전일 첫 메일.*기획팀.*mailplug@example.test/);
  assert.match(f.sent[0],/검토를 부탁드립니다/);assert.match(f.sent[0],/mail\/read\/123/);
  assert.match(f.sent[0],/mail\/allmail\?search=/);assert.doesNotMatch(f.sent[0],/당일|예시|제외|이전 메일/);
  f.at('2026-08-01T16:59:59');await tick();assert.equal(f.sent.length,1);
  f.at('2026-08-01T17:30:00');await f.scheduler()();await f.scheduler()();
  assert.equal(f.sent.length,2);assert.match(f.sent[1],/당일.*2026-08-01.*2건/);
  assert.match(f.sent[1],/mail.google.com.*rfc822msgid/);assert.match(f.sent[1],/127.0.0.1:4317\/\?thread=safe-id/);
  assert.doesNotMatch(f.sent[1],/늦은 메일|전일 첫 메일/);
});

test('a new connection waits for its next slot and sends an empty report',async t=>{
  const f=setup(t),tick=f.scheduler();
  f.at('2026-12-31T15:30:00');f.connect(null);await tick();
  f.connect({id:'new',since:Date.parse('2026-12-31T15:29:00+09:00')});await tick();
  assert.equal(f.sent.length,0);
  f.at('2026-12-31T17:00:00');await tick();
  assert.match(f.sent[0],/당일.*2026-12-31.*0건/);
  f.at('2027-01-01T09:00:00');await tick();assert.match(f.sent[1],/전일.*2026-12-31.*0건/);
});

test('a restarted digest resumes at the failed page and keeps every mail link intact',async t=>{
  const f=setup(t);
  const rows=Array.from({length:48},(_,i)=>mail('Report '+i,'2026-12-01T10:00:00',{id:'item-'+i,summary:'내용 '.repeat(85)}));
  f.boxes.push(box('naver',rows));f.at('2026-12-02T09:00:00');
  const send=f.discord.send;
  f.discord.send=async content=>{if (f.sent.length===1) throw Error('unavailable');await send(content);};
  await assert.rejects(f.scheduler()(),/unavailable/);assert.equal(f.sent.length,1);
  rows.length=0;
  f.discord.send=send;await f.scheduler()();await f.scheduler()();
  assert.ok(f.sent.length>1);assert.ok(f.sent.every(page=>page.length<=4000));
  const ids=f.sent.join('\n').match(/\?thread=item-\d+\)/g);
  assert.equal(ids.length,48);assert.equal(new Set(ids).size,48);
});

test('saved webhook drives test and digest delivery and disconnect revokes it',async()=>{
  const entries=new Map(),vault={get:k=>entries.get(k),set:async(k,v)=>entries.set(k,v)};
  const requests=[],fetcher=async(url,options)=>{requests.push({url,payload:JSON.parse(options.body)});return {ok:true};};
  const api=createDiscord(vault,fetcher);
  await assert.rejects(api.connect('https://example.test/hook'),/Webhook/);
  const hook='https://discord.com/api/webhooks/123/test-token';
  await api.connect(hook);const original=api.connection();await api.connect(hook);
  const restored=createDiscord(vault,fetcher);
  assert.deepEqual(restored.connection(),original);
  await restored.send('요약');
  assert.equal(requests[0].url,hook+'?wait=true');assert.equal(requests[0].payload.embeds[0].description,'요약');
  assert.deepEqual(requests[0].payload.allowed_mentions,{parse:[]});
  await api.disconnect();await assert.rejects(restored.send('요약'),/Webhook/);assert.equal(requests.length,1);
});
