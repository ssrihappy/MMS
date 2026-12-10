import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {mkdtempSync,readFileSync,writeFileSync,statSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

test('manual Mailplug password, two real 30-second polls, webmail drafts, POP to IMAP fallback and persistent restart',{timeout:115000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-mail-poll-')),source=join(dir,'fixture.json'),data=join(dir,'data');
  const account='office@example.test',password='fixture-password-'+Date.now();
  const read=()=>JSON.parse(readFileSync(source,'utf8'));
  const update=patch=>writeFileSync(source,JSON.stringify({...read(),...patch}));
  writeFileSync(source,JSON.stringify({account,password,date:Date.now(),inbox:[1],sent:[1],drafts:[],denied:[]}));
  const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(r=>probe.close(r));
  const root=process.env.MMS_TEST_APP || fileURLToPath(new URL('../',import.meta.url));
  const fixture=new URL('./fixtures/mailplug-sync.js',import.meta.url).href;
  let child;
  async function start(){
    child=spawn(process.execPath,['--import',fixture,resolve(root,'server/index.js'),'--production'],{cwd:root,windowsHide:true,
      env:{...process.env,MMS_DATA_DIR:data,PORT:String(port),MMS_EPHEMERAL_AUTH:'0',MMS_TEST_MAILBOX:source},stdio:['ignore','pipe','inherit']});
    await new Promise((ready,reject)=>{
      child.once('error',reject);child.once('exit',code=>reject(Error('MMS stopped: '+code)));
      child.stdout.on('data',bytes=>{if(bytes.toString().includes('MMS ready'))ready();});
    });
  }
  async function stop(){if(child && child.exitCode===null){const end=once(child,'exit');child.kill();await end;}}
  const api=async(path,body)=>{
    const res=await fetch('http://127.0.0.1:'+port+'/api'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    return {code:res.status,data:await res.json()};
  };
  const login=(pass=password)=>api('/mail/login',{provider:'mailplug',email:account,password:pass,receive:true,send:true});
  async function waitFor(predicate,timeout=38000) {
    const until=Date.now()+timeout;
    do {const {data}=await api('/state');if(predicate(data))return data;await delay(170);} while(Date.now()<until);
    throw Error('Mailbox polling did not reach expected state');
  }
  try {
    await start();
    const result=await login();assert.equal(result.code,200);
    assert.deepEqual(Object.keys(result.data.protocols).sort(),['imap','pop3']);
    assert.ok(Object.values(result.data.protocols).every(p=>p.ok));
    let state=await waitFor(s=>s.threads.length===1 && s.sentItems.length===1);
    assert.equal(state.threads[0].arrivalSequence,undefined);
    assert.equal(state.waiting.length,0);assert.equal(state.settings.pollMinutes,0.5);
    assert.equal(state.sync.method,'POP3');assert.equal(state.waitingSync.method,'IMAP');
    assert.equal((await login('fixture-rejected')).code,400);
    assert.ok(!JSON.stringify((await api('/state')).data).includes(password));
    const {data:d}=await api('/drafts/generate',{threadId:state.threads[0].id,prompt:'확인했습니다.'});
    const review={from:account,to:d.to,body:d.body,subject:d.subject,updatedAt:d.updatedAt};
    assert.equal((await api('/drafts/'+d.id+'/send',review)).code,410);
    const transfer=await api('/drafts/'+d.id+'/save',review);assert.equal(transfer.code,200);
    assert.equal(new URL(transfer.data.remoteUrl).pathname,'/mail/draft');assert.equal(transfer.data.status,'saved');
    const savedReply=read().drafts[0];
    assert.equal(savedReply.contentType,'text/html');
    assert.ok(savedReply.html.startsWith('<p>'));
    assert.match(savedReply.html,/&gt; fixture body 1/);
    assert.equal(savedReply.reply,'<received1@example.test>');
    assert.deepEqual(savedReply.references,['<root@example.test>','<previous@example.test>','<received1@example.test>']);
    assert.deepEqual(savedReply.to,['contact@example.test','peer@example.test']);
    assert.deepEqual(savedReply.cc,['reviewer@example.test']);
    assert.equal(savedReply.bcc,undefined);
    assert.ok(savedReply.body.startsWith(d.body));
    assert.equal(savedReply.body.split('----- 원본 메일 -----').length,2);
    assert.match(savedReply.body,/> fixture body 1/);
    assert.doesNotMatch(savedReply.body,/private@example/);
    const editedReply={...savedReply,body:'웹메일에서 수정한 본문',html:'<p>웹메일에서 수정한 본문</p>'};
    update({drafts:[editedReply]});
    assert.equal((await api('/drafts/'+d.id+'/save',review)).code,200);
    assert.deepEqual(read().drafts,[editedReply]);
    update({inbox:[1,2],sent:[1,2]});state=await waitFor(s=>s.threads.length===2 && s.sentItems.length===2);
    assert.ok(state.threads.find(m=>m.subject==='Received 2').arrivalSequence>0);
    const first=[Date.parse(state.sync.lastAt),Date.parse(state.waitingSync.lastAt)];
    update({inbox:[1,2,3],sent:[1,2,3]});state=await waitFor(s=>s.threads.length===3 && s.sentItems.length===3);
    const deltas=[Date.parse(state.sync.lastAt)-first[0],Date.parse(state.waitingSync.lastAt)-first[1]];
    for (const d of deltas) assert.ok(d>=28500 && d<=32500,'unexpected interval '+d);
    t.diagnostic('Observed automatic inbox/sent intervals (ms): '+deltas.join(', '));
    update({denied:['pop3'],password:'rotated-'+password,inbox:[1,2,3,4]});
    const partial=await login('rotated-'+password);assert.equal(partial.code,200);
    assert.equal(partial.data.protocols.pop3.authDenied,true);assert.equal(partial.data.protocols.imap.ok,true);
    state=await waitFor(s=>s.threads.length===4 && s.sync.method==='IMAP');
    assert.equal(new Set(state.threads.map(m=>m.messageId)).size,4);
    await stop();await start();
    state=await waitFor(s=>s.mailAccounts[0]?.connected && s.sync.lastAt && s.threads.length===4 && s.sentItems.length===3);
    assert.ok(!readFileSync(join(data,'accounts.sqlite')).includes(Buffer.from(password)));
    if(process.platform!=='win32') assert.equal(statSync(join(data,'accounts.key')).mode & 0o777,0o600);
    update({inbox:[1,2,3,4,5]});assert.equal((await api('/mail/sync',{})).code,200);
    const final=(await api('/state')).data;
    assert.equal(final.threads.length,5);
    assert.ok(final.threads.find(m=>m.subject==='Received 5').arrivalSequence>0);
  } finally {await stop();}
});
