import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';

test('two open Chrome tabs show one native notification for a new inbox message',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'mms-notification-')),source=join(dir,'mail.json');
  const account='notifications@example.test', password='fixture-only';
  const fixture={account,password,date:Date.now(),inbox:[1],sent:[1],drafts:[],denied:[]};
  await writeFile(source,JSON.stringify(fixture));
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const base='http://127.0.0.1:'+probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const server=spawn(process.execPath,['--import','./tests/fixtures/mailplug-sync.js','server/index.js','--production'],{
    env:{...process.env,PORT:new URL(base).port,MMS_DATA_DIR:join(dir,'data'),MMS_EPHEMERAL_AUTH:'1',MMS_TEST_MAILBOX:source},
    windowsHide:true,stdio:['ignore','pipe','inherit']
  });
  let browser;
  try {
    for await (const chunk of server.stdout) if (chunk.toString().includes('MMS ready')) break;
    const post=async(path,body)=>{
      const res=await fetch(base+'/api'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.ok(res.ok, path+' '+await res.text());
    };
    browser=await chromium.launch({channel:'chrome',headless:true});
    const context=await browser.newContext({permissions:['notifications']});
    await context.addInitScript(()=>{
      const show=ServiceWorkerRegistration.prototype.showNotification;
      ServiceWorkerRegistration.prototype.showNotification=async function(title,options) {
        await show.call(this,title,options);
        const log=JSON.parse(localStorage.getItem('test-notifications') || '[]');
        localStorage.setItem('test-notifications',JSON.stringify([...log,options.data.threadId]));
      };
    });
    const first=await context.newPage(), second=await context.newPage();
    for (const page of [first,second]) {
      await page.goto(base+'/?view=settings');
      await page.getByRole('heading',{name:'새 메일 알림'}).waitFor();
      assert.equal(await page.getByText('브리핑 날씨 지역').count(),0);
    }
    await first.getByRole('button',{name:'알림 끄기'}).click();
    await second.getByRole('button',{name:'알림 켜기'}).click();
    await first.getByRole('button',{name:'알림 끄기'}).waitFor();
    await post('/mail/login',{provider:'mailplug',email:account,password,receive:true,send:true});
    async function waitForInbox(size) {
      const until=Date.now()+15000;
      while (Date.now()<until) {
        const state=await (await fetch(base+'/api/state')).json();
        if (state.threads.length===size && !state.sync.running && state.sentItems.length) return;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.fail('Fixture mailbox did not finish syncing');
    }
    await waitForInbox(1);
    const notifications=page=>page.evaluate(()=>JSON.parse(localStorage.getItem('test-notifications') || '[]'));
    assert.deepEqual(await notifications(first),[]);
    fixture.inbox.push(2);fixture.sent.push(2);await writeFile(source,JSON.stringify(fixture));
    await post('/mail/sync',{});
    await first.waitForFunction(()=>localStorage.getItem('test-notifications'));
    await waitForInbox(2);
    const state=await (await fetch(base+'/api/state')).json();
    const id=state.threads.find(t=>t.subject==='Received 2').id;
    assert.deepEqual(await notifications(first),[id]);
    await first.evaluate(async()=> (await (await navigator.serviceWorker.ready).getNotifications()).forEach(n=>n.close()));
    await first.reload();
    await first.getByRole('button',{name:'알림 끄기'}).click();
    fixture.inbox.push(3);await writeFile(source,JSON.stringify(fixture));
    await post('/mail/sync',{});
    await second.getByRole('button',{name:'알림 켜기'}).waitFor();
    await first.goto(base+'/?view=today&thread='+id);
    await first.locator('.detail-panel').getByRole('heading',{name:'Received 2'}).waitFor();
    assert.deepEqual(await notifications(second),[id]);
  } finally {
    await browser?.close();
    if (server.exitCode===null) {const exit=once(server,'exit');server.kill();await exit;}
  }
});
