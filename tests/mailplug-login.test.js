import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
import {openMailplugAccount} from '../server/mailplug-session.js';
import {createDraftLogin} from '../server/mailplug-login.js';
import {createBrowserMail} from '../server/browser-mail.js';
import {transferDraft} from '../server/draft-transfer.js';

const origin='https://fixture.mailplug.com', account='owner@example.test';
const blockedDns='--host-resolver-rules=MAP * ~NOTFOUND';

test('a fresh server profile keeps the reviewed draft local and exposes the login action',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'mms-no-mail-session-'));
  const mail=createBrowserMail(directory,{launcher:{launchPersistentContext(){assert.fail('unexpected browser launch');}}});
  let row={id:'1',status:'local',updatedAt:'initial',subject:'subject',body:'reviewed body',to:''};
  const workspace={get:()=>row,put:(_,draft)=>(row=draft)};
  try{
    await assert.rejects(transferDraft({account,workspace},row.id,{...row,from:account},
      (draft,start)=>mail.saveDraft({webmailUrl:origin},account,draft,start),()=>{}),{code:'mailplug_login_required'});
    assert.equal(row.status,'local');
    assert.equal(row.needsMailplugLogin,true);
    assert.equal(row.body,'reviewed body');
  }finally{await mail.close();await rm(directory,{recursive:true,force:true});}
});

test('a login redirect and a rejected profile both request reauthentication before a draft can be written',async()=>{
  const browser=await chromium.launch({channel:'chrome',args:[blockedDns]});
  try{
    const context=await browser.newContext();
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/redirect')return route.fulfill({status:302,headers:{Location:'https://login.mailplug.com/login'}});
      if(url.pathname==='/expired')return route.fulfill({contentType:'text/html',body:"<script>fetch('/api/v2/mail/me/profile')</script>"});
      return route.fulfill({status:url.hostname==='login.mailplug.com'?200:401,body:''});
    });
    for(const path of ['/redirect','/expired']){
      const page=await context.newPage();
      await assert.rejects(openMailplugAccount(page,origin+path,account,3000),{code:'mailplug_login_required'});
      await page.close();
    }
  }finally{await browser.close();}
});

test('remote login waits for a viewer, releases the profile, and verifies the same account after relaunch',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'mms-login-test-'));
  const launches=[];
  let connectViewer,closed=0,expires=false;
  const login=createDraftLogin(directory,{
    async launchPersistentContext(path,options){
      launches.push(options.headless);
      const ctx=await chromium.launchPersistentContext(path,{channel:'chrome',headless:true,args:[blockedDns]});
      await ctx.route('**/*',route=>{
        const path=new URL(route.request().url()).pathname;
        if(path==='/api/v2/mail/me/profile')return route.fulfill({
          status:expires && options.headless?401:200,json:{emailAddress:account}
        });
        return route.fulfill({contentType:'text/html',body:"<script>fetch('/api/v2/mail/me/profile')</script>"});
      });
      return ctx;
    }
  },{timeout:15000,displayFactory:async()=>({
    viewerConnected:new Promise(resolve=>{connectViewer=resolve;}),close:async()=>{closed++;}
  })});
  try{
    for(const expected of ['connected','failed']){
      login.start(origin,account);
      await delay(20);
      assert.equal(login.state().phase,'waiting');
      assert.equal(launches.length,expires?2:0);
      assert.throws(()=>login.start(origin,'other@example.test'),/다른 발신/);
      connectViewer();
      while(login.busy)await delay(25);
      assert.equal(login.state().phase,expected,login.state().error);
      if(expires)assert.match(login.state().error,/로그인/);
      expires=true;
    }
    assert.deepEqual(launches,[false,true,false,true]);
    assert.equal(closed,2);
    login.start(origin,account);
    await login.close();
    assert.equal(login.busy,false);
    assert.equal(login.state().phase,'failed');
    assert.equal(launches.length,4);
  }finally{await login.close();await rm(directory,{recursive:true,force:true,maxRetries:3});}
});
