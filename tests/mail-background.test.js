import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {simpleParser} from 'mailparser';
import { chromium } from 'playwright';
import { createBrowserMail } from '../server/browser-mail.js';
import { createStore,mailboxStore,seed } from '../server/store.js';
import {transferDraft} from '../server/draft-transfer.js';
import { defaults, migrateSettings } from '../server/settings.js';

test('Mailplug API reuses session cookies in the background after login, closing and restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mms-background-'));
  const store = createStore(directory); seed(store); migrateSettings(store);
  const launches = []; let expired = false, listFailure = false, sentBodyReads=0;
  const saves=[];
  const raw = 'From: fixture@example.test\r\nMessage-ID: <42@example.test>\r\n\r\nbody';
  const launcher = { async launchPersistentContext(profile, options) {
    launches.push(options.headless);
    const context = await chromium.launchPersistentContext(profile, { ...options, headless: true, args: [...options.args, '--host-resolver-rules=MAP * ~NOTFOUND'] });
    if (launches.length === 1) await context.addCookies([
      { name: 'mail_session', value: 'fixture-session', domain: '.mailplug.com', path: '/' },
    ]);
    await context.route('https://gw.mailplug.com/**', async route => {
      if (route.request().url().includes('/resource-servers/')) return route.fulfill({ json: { mailResourceUrl: 'https://fixture.mailplug.com' } });
      if (new URL(route.request().url()).pathname==='/mail/setting/mailboxes') return route.fulfill({
        contentType:'text/html; charset=utf-8',body:`<script>fetch('https://fixture.mailplug.com/api/v2/mail/me/profile',{credentials:'include'})</script>
        <table><tr><td>임시 보관함</td><td><button onclick="window.open('/eml_popup')">가져오기</button></td></tr></table>`
      });
      if (new URL(route.request().url()).pathname==='/eml_popup') return route.fulfill({
        contentType:'text/html; charset=utf-8',body:`<select><option selected>임시 보관함</option></select><input type="file">
        <button onclick="importFile()">가져오기</button><output></output>
        <script>async function importFile(){const data=await document.querySelector('input').files[0].text();
        const r=await fetch('/fixture-import',{method:'POST',body:data});if(r.ok) document.querySelector('output').textContent='성공 : 1건';}</script>`
      });
      if (new URL(route.request().url()).pathname==='/fixture-import') {
        saves.push(await simpleParser(route.request().postDataBuffer()));
        return route.fulfill({body:'ok'});
      }
      const loggedIn = (route.request().headers().cookie || '').includes('mail_session=fixture-session');
      return route.fulfill({ contentType: 'text/html', body: loggedIn ? '<main>API inbox</main><script>setTimeout(() => { document.cookie = "login_domain=example.test; domain=.mailplug.com; path=/"; }, 100)</script>' : '<input type="password">' });
    });
    await context.route('https://fixture.mailplug.com/**', async route => {
      const headers = { 'Access-Control-Allow-Origin': 'https://gw.mailplug.com', 'Access-Control-Allow-Credentials': 'true' };
      if (expired) return route.fulfill({ status: 401, headers, json: { error: 'session expired' } });
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/me/profile')) return route.fulfill({headers,json:{emailAddress:'owner@example.test',displayName:'테스트'}});
      if (path.endsWith('/mailboxes')) return route.fulfill({ headers, json: { value: [{ type: 2, mailboxId: 9 },{type:3,mailboxId:10}] } });
      if (path.includes('/mailboxes/10/messages')) {
        const item={messageId:81,internetMessageId:'<sent@example.test>',subject:'납기 확인',fromRecipient:{emailAddress:'owner@example.test'},sentDateTime:new Date().toISOString()};
        if (!path.endsWith('/messages')) sentBodyReads++;
        return route.fulfill({headers,json:path.endsWith('/messages')?{total:1,value:[item]}:
          {...item,toRecipients:[{emailAddress:'supplier@example.test'}],body:'<p>납기를 알려 주세요.</p>'}});
      }
      if (path.endsWith('/messages')) {
        const item={ messageId: 42, subject: '동기화 확인', fromRecipient: { displayName: '테스트 담당자', emailAddress: 'fixture@example.test' }, receivedDateTime: '2026-11-11T02:00:00Z' };
        const value=new URL(route.request().url()).searchParams.has('search') ? [{...item,messageId:41},item] : [item];
        return route.fulfill({status:listFailure?503:200,headers,json:{total:value.length,value}});
      }
      if (path.endsWith('/eml')) return route.fulfill({headers,body:path.endsWith('/42/eml')?raw:raw.replace('<42','<41')});
      return route.fulfill({ headers, json: { body: '<p>검토 후 회신 부탁드립니다.</p><script>ignore()</script>' } });
    });
    return context;
  } };
  let connector = createBrowserMail(directory, { launcher });
  try {
    assert.equal((await connector.open(defaults)).connected, true);
    const account='owner@example.test',workspace=mailboxStore(store,account);
    const draft=workspace.put('drafts',{status:'local',updatedAt:'v1',to:'',subject:'처음',body:'처음',messageId:'<original@example.test>',originalQuote:'> 원문 <내용>',includeOriginal:true});
    const input={from:account,updatedAt:'v1',to:'a@example.test, b@example.test',cc:'c@example.test, A@example.test',subject:'편집한 제목',body:'<참고>\n초안'};
    const save=(d,start)=>connector.saveDraft(defaults,account,d,start,{verifyImap:async receipt=>
      saves.some(s=>s.messageId===receipt.remoteMessageId && s.subject===d.subject)?{...receipt,remoteId:82}:null});
    await assert.rejects(connector.saveDraft(defaults,'other@example.test',draft,()=>assert.fail()),/같은 계정/);
    let refreshes=0;
    const onSaved=()=>{refreshes++;};
    const result=await transferDraft({workspace,account},draft.id,input,save,()=>{},onSaved);
    assert.equal(result.status,'saved');assert.equal(result.remoteMessageId,saves[0].messageId);
    await transferDraft({workspace,account},draft.id,input,save,()=>{},onSaved);
    assert.equal(refreshes,1);
    assert.equal(saves.length,1);
    assert.equal(saves[0].html.trimEnd(),'<p>&lt;참고&gt;<br>초안<br><br>&gt; 원문 &lt;내용&gt;</p>');
    assert.equal(saves[0].subject,input.subject);
    assert.deepEqual(saves[0].to.value.map(r=>r.address),['a@example.test','b@example.test']);
    assert.deepEqual(saves[0].cc.value.map(r=>r.address),['c@example.test']);
    assert.equal(saves[0].bcc,undefined);
    const [sent]=await connector.collectSent(defaults,'owner@example.test',new Set());
    assert.equal(sent.body,'납기를 알려 주세요.');
    assert.deepEqual(sent.recipients,['supplier@example.test']);
    assert.equal(sent.sourceUrl,'https://gw.mailplug.com/mail/sent/messages/81');
    assert.deepEqual(await connector.collectSent(defaults,'owner@example.test',new Set(['81'])),[]);
    const aliases=[];
    assert.deepEqual(await connector.collectSent(defaults,'owner@example.test',new Set(),false,new Set(['<sent@example.test>']),m=>aliases.push(m)),[]);
    assert.deepEqual(aliases,[{webId:'81',messageId:'<sent@example.test>'}]);
    assert.equal(sentBodyReads,1);
    await assert.rejects(connector.collectSent(defaults,'different@example.test',new Set()),/같은 계정/);
    assert.equal(await connector.openOriginal(defaults,{subject:'동기화 확인',email:'fixture@example.test'},Buffer.from(raw)),
      'https://gw.mailplug.com/mail/inbox/messages/42');
    assert.equal(connector.status().open, true);
    assert.equal((await connector.verify(defaults)).connected, true);
    assert.equal(connector.status().open, false);
    assert.equal(connector.status().background, true);
    assert.deepEqual(launches, [false, true]);
    const first = await connector.collect(store, defaults);
    assert.equal(first.method, 'api'); assert.equal(first.scanned, 1); assert.equal(first.added, 1);
    assert.equal((await connector.collect(store, defaults)).added, 0);
    const message = store.list('threads').find(thread => !thread.demo);
    assert.equal(message.email, 'fixture@example.test'); assert.match(message.body, /회신/); assert.doesNotMatch(message.body, /ignore/);
    await connector.close();
    assert.equal(connector.status().sessionAvailable, true);
    assert.equal((await connector.collect(store, defaults)).added, 0);
    assert.equal(launches.at(-1), true);
    await connector.close(); connector = createBrowserMail(directory, { launcher });
    assert.equal((await connector.collect(store, defaults)).method, 'api');
    assert.equal(connector.status().open, false);

    listFailure = true;
    assert.equal((await connector.verify(defaults)).connected, false);
    await assert.rejects(() => connector.collect(store, defaults), /목록 요청/);
    listFailure = false;
    assert.equal((await connector.collect(store, defaults)).scanned, 1);
    expired = true;
    assert.equal((await connector.verify(defaults)).status, 'login_required');
    await assert.rejects(() => connector.collect(store, defaults), { code: 'mail_login_required' });
    assert.equal(connector.status().connected, false);
    await connector.disconnect(); assert.equal(connector.status().sessionAvailable, false);
    await assert.rejects(() => connector.collect(store, defaults), { code: 'mail_login_required' });
    connector = createBrowserMail(directory, { launcher });
    await assert.rejects(() => connector.collect(store, defaults), { code: 'mail_login_required' });
    assert.equal(connector.status().open, false);
  } finally { await connector.close(); store.db.close(); }
});
