import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {createBrowserMail} from '../server/browser-mail.js';
import {createStore,mailboxStore} from '../server/store.js';
import {createMailWebBridge} from '../server/mail-web-bridge.js';
import {companionOrigin} from '../server/mail-web-client.js';
import {beginWebHandoff,importSentFile} from '../server/web-handoff.js';
import {sendDraft} from '../server/smtp.js';
import {afterMailAuthFailure} from '../server/web-mailbox.js';

test('only a known authentication failure may switch an attempted submission to webmail',async()=>{
  let attempts=0;
  const fail=code=>()=>{throw Object.assign(Error(code),{code});};
  const web=()=>++attempts;
  assert.equal(await afterMailAuthFailure(fail('EAUTH'),web,()=>true),1);
  await assert.rejects(()=>afterMailAuthFailure(fail('ETIMEDOUT'),web,()=>true));
  await assert.rejects(()=>afterMailAuthFailure(fail('EENVELOPE'),web,()=>true));
  await assert.rejects(()=>afterMailAuthFailure(fail('EAUTH'),web,()=>false));
  assert.equal(attempts,1);
});

const account='mailbox@example.test',other='other@example.test';
const raw=(from,to,subject,id,body,parent)=>Buffer.from(['From: '+from,'To: '+to,'Subject: '+subject,'Message-ID: '+id,
  'Date: '+new Date().toUTCString(),'Content-Type: text/plain; charset=utf-8',...(parent?['In-Reply-To: '+parent]:[]),'',body].join('\r\n'));

test('PC pairing expires, checks identity and never reissues a claimed write',async()=>{
  let time=0;
  const bridge=createMailWebBridge({now:()=>time,timeout:1000});
  const first=bridge.issue(account,{},'').code;time=600001;
  assert.throws(()=>bridge.claim(first));
  const code=bridge.issue(account,{},'').code,{token}=bridge.claim(code);
  assert.throws(()=>bridge.claim(code));assert.throws(()=>bridge.ready(token,other,()=>{}));
  assert.equal(bridge.connected(account),false);bridge.ready(token,account,()=>{});
  const pending=bridge.request(account,'send',{}),outcome=assert.rejects(pending,e=>e.code==='web_unknown');
  assert.equal(bridge.next(token).job.action,'send');assert.equal(bridge.next(token).job,null);
  bridge.leave(token);await outcome;
  assert.throws(()=>bridge.next(token));assert.throws(()=>companionOrigin('http://server.example.test'));
  assert.equal(companionOrigin('http://127.0.0.1:4318'),'http://127.0.0.1:4318');
});

test('webmail handoff blocks repeat sending until an exact sent EML confirms the draft',async()=>{
  const store=createStore(mkdtempSync(join(tmpdir(),'mms-eml-'))),workspace=mailboxStore(store,account);
  const draft={id:'d',status:'local',to:other,subject:'Reply',body:'Reviewed body',messageId:'<source@example.test>'};
  const box={workspace,account},review={...draft,from:account};
  try {
    workspace.put('drafts',draft);beginWebHandoff(box,'d',review);
    await assert.rejects(()=>sendDraft(box,'d',review,()=>{},()=>assert.fail('delivered twice')),/웹메일/);
    await assert.rejects(()=>importSentFile(box,raw(other,account,'Reply','<result@example.test>',draft.body),'d'));
    await assert.rejects(()=>importSentFile(box,raw(account,other,'Reply','<result@example.test>',draft.body),'d'),/회신/);
    const sent=raw(account,other,'Reply','<result@example.test>',draft.body,draft.messageId);
    assert.deepEqual(await importSentFile(box,sent,'d'),{ok:true});
    assert.deepEqual(await importSentFile(box,sent,'d'),{ok:true});
    assert.equal(workspace.list('sent').length,1);assert.equal(workspace.list('drafts').length,0);
  } finally {store.db.close();}
});

test('a real Chrome session and MMS HTTP routes sync MIME and submit a threaded webmail reply once',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mms-pc-mail-')),store=createStore(dir),ws=mailboxStore(store,account);
  const thread=createHash('sha256').update(account+'\0web:7').digest('hex'),subject='Website review',parent='<origin@example.test>';
  const draft={id:'reply',threadId:thread,messageId:parent,status:'local',subject:'Re: Website review',to:other,body:'Received and reviewed'};
  ws.put('drafts',draft);store.db.close();
  const listener=createServer().listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;await new Promise(r=>listener.close(r));
  const child=spawn(process.execPath,['--import','./tests/fixtures/mail-login.js','server/index.js','--production'],{
    env:{...process.env,MMS_DATA_DIR:dir,MMS_EPHEMERAL_AUTH:'1',PORT:String(port)},stdio:['ignore','pipe','ignore'],windowsHide:true});
  const base='http://127.0.0.1:'+port+'/api',gw='https://gw.mailplug.com',apiBase='https://fixture.mailplug.com';
  const api=async(path,body,token)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',
    ...(token?{authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
  const original=raw(other,account,subject,parent,'Review this please'),sent=raw(account,other,draft.subject,'<sent@example.test>',draft.body,parent);
  const deliveries=[];let identity=account;
  const launcher={async launchPersistentContext(p,opts){
    assert.equal(opts.chromiumSandbox,true);
    const ctx=await chromium.launchPersistentContext(p,{channel:'chrome',headless:true});
    await ctx.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),path=u.pathname;
      const headers={'access-control-allow-origin':gw,'access-control-allow-credentials':'true','access-control-allow-headers':'content-type',
        'access-control-allow-methods':'GET, POST, OPTIONS'};
      const json=(data,status=200)=>route.fulfill({status,contentType:'application/json',headers,body:JSON.stringify(data)});
      if(u.origin===gw && path.startsWith('/resource-servers/'))return json({mailResourceUrl:apiBase});
      if(u.origin===gw)return route.fulfill({contentType:'text/html',body:'<script>document.cookie="login_domain=example.test; path=/"</script>'});
      if(u.origin!==apiBase)return route.abort();
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(path.endsWith('/me/profile'))return json({emailAddress:identity});
      if(path.endsWith('/mailboxes'))return json({value:[{type:2,mailboxId:20},{type:3,mailboxId:30}]});
      if(path.endsWith('/sendMail')) {deliveries.push(req.postDataJSON());return json({messageId:9});}
      if(path.endsWith('/eml'))return route.fulfill({contentType:'message/rfc822',headers,body:path.includes('/30/')?sent:original});
      if(path.endsWith('/messages/7'))return json({subject,internetMessageId:parent,body:'Review this please'});
      if(path.endsWith('/messages')){
        const inbox=path.includes('/20/');const list=inbox || deliveries.length?[{messageId:inbox?7:9,subject:inbox?subject:draft.subject,
          internetMessageId:inbox?parent:'<sent@example.test>',receivedDateTime:new Date().toISOString()}]:[];
        return json({value:list,total:list.length});
      }
      return json({},404);
    });
    return ctx;
  }};
  const browser=createBrowserMail(dir,{desktopAccount:account,launcher});
  const settings={webmailUrl:gw+'/mail/inbox'};let live=false,loop;
  try {
    for await(const chunk of child.stdout)if(chunk.toString().includes('MMS ready'))break;
    const bad=await api('/mail/login',{email:account,password:'rejected'});assert.equal(bad.data.code,'mail_login_required');
    const {data:pair}=await api('/mail/web/pair',{email:account,receive:true,send:true});
    const {data:claim}=await api('/mail/web/claim',{code:pair.code});
    const {token}=claim;
    assert.equal(await browser.loginDesktop(settings),account);
    assert.equal((await api('/mail/web/ready',{email:account},token)).status,200);
    live=true;
    loop=(async()=>{while(live) {
      const {data:{job}}=await api('/mail/web/next',{},token);
      if(job) {
        const value=await browser.desktopWork(settings,job);
        assert.equal((await api('/mail/web/result',{id:job.id,value},token)).status,200);
      }else await delay(10);
    }})();
    let state;
    for(let i=0;i<150;i++) {state=(await api('/state')).data;if(state.threads.length)break;await delay(30);}
    assert.equal(state.threads[0]?.messageId,parent);assert.equal(state.threads[0].webId,7);
    const review={from:account,to:other,subject:draft.subject,body:draft.body};
    const post=()=>api('/drafts/reply/send',review);
    assert.equal((await post()).data.status,'sent');assert.equal((await post()).data.status,'sent');
    assert.equal(deliveries.length,1);assert.equal(deliveries[0].transferMode,'reply');
    assert.equal(deliveries[0].referredMessageId,7);assert.equal(deliveries[0].sender.emailAddress,account);
    const fresh=await browser.desktopWork(settings,{action:'send',input:{...draft,parent:null}});
    assert.equal(fresh.id,9);assert.equal(deliveries.at(-1).transferMode,'send');
    const save=await browser.desktopWork(settings,{action:'save',input:{...draft,parent:null}});assert.equal(save.id,9);
    assert.equal(deliveries.at(-1).transferMode,'save');
    identity=other;await assert.rejects(()=>browser.desktopWork(settings,{action:'send',input:draft}),e=>e.code==='mail_login_required');
    assert.equal(deliveries.length,3);
  } finally {live=false;try{await loop;}finally{await browser.close();child.kill();}}
});
