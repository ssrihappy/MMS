import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { chromium } from 'playwright';
import { createStore, mailboxStore } from '../server/store.js';

test('briefing and repository open original mail and download its attachments, including older imports', async () => {
  const account = 'repository@example.test';
  const id = createHash('sha256').update(account + '\0existing').digest('hex');
  const dir = await mkdtemp(join(tmpdir(), 'mms-repository-'));
  const store = createStore(dir);
  mailboxStore(store, account).put('threads', {id, subject:'Legacy mail', sender:'Sender', receivedAt:new Date().toISOString(),
    source:'pop3', body:'저장된 본문', priority:'P3', category:'참고', state:'open'});
  const ws=mailboxStore(store,account);
  ws.put('todos',{id:'linked-today',threadId:id,section:'오늘',text:'오늘 원문 확인',status:'open'});
  ws.put('todos',{id:'linked-week',threadId:id,section:'금주',text:'주간 자료 준비',status:'open'});
  store.db.close();
  const probe = createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port, base = 'http://127.0.0.1:' + port;
  await new Promise(resolve => probe.close(resolve));
  const server = spawn(process.execPath, ['--import','./tests/fixtures/mail-login.js','server/index.js','--production'], {
    env:{...process.env, MMS_DATA_DIR:dir, PORT:String(port), MMS_EPHEMERAL_AUTH:'1'}, stdio:['ignore','pipe','ignore'], windowsHide:true
  });
  let browser;
  try {
    for await (const chunk of server.stdout) { if (chunk.toString().includes('MMS ready')) break; }
    const login = await fetch(base+'/api/mail/login', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:account, password:'fixture-'+account})});
    assert.equal(login.status,200);
    browser = await chromium.launch({channel:'chrome',headless:true});
    const page = await browser.newPage();
    page.context().setDefaultTimeout(15000);
    await page.goto(base);
    await page.getByRole('navigation').getByRole('button',{name:'보낸메일함',exact:true}).waitFor();
    assert.deepEqual(await page.locator('.sidebar nav button').evaluateAll(buttons=>buttons.map(b=>b.ariaLabel)),
      ['오늘의 브리핑','할 일','캘린더','초안 작성','보낸메일함','리포지토리','메모장']);
    await page.getByRole('link',{name:'MMS 홈'}).click();
    await page.reload();
    await page.getByRole('heading',{name:'설치와 연결'}).waitFor();
    await page.setViewportSize({width:375,height:812});
    assert.ok(await page.locator('.home-hero').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    await page.getByRole('button',{name:'설정 및 연결 열기'}).click();
    await page.getByRole('heading',{name:'설정 및 연결',exact:true}).waitFor();
    await page.setViewportSize({width:1280,height:720});
    await page.getByRole('link',{name:'MMS 홈'}).click();
    await page.getByRole('button',{name:'오늘의 브리핑 열기'}).click();
    const repository = page.getByRole('button',{name:'리포지토리',exact:true});
    assert.equal(await page.getByRole('button',{name:'메일 트리아지'}).count(),0);
    await repository.click();
    await page.getByRole('heading',{name:'장기보관한 메일이 없습니다'}).waitFor();
    await page.getByRole('button',{name:'오늘의 브리핑',exact:true}).click();
    const tabs=page.locator('#mail-list .tabs');
    assert.deepEqual(await tabs.getByRole('button').allTextContents(),['회신 필요','참고','완료','보류']);
    assert.equal(await tabs.locator('.selected').textContent(),'회신 필요');
    await tabs.getByRole('button',{name:'참고'}).click();
    const row = subject => page.locator('.mail-row').filter({has:page.getByRole('heading',{name:subject,exact:true})});
    for (const subject of ['New mail','Legacy mail']) {
      await row(subject).locator('.mail-main').click();
      const original = page.getByRole('region',{name:'메일 원문'});
      await original.getByText('첨부한 일정표입니다.',{exact:true}).waitFor();
      const download = page.waitForEvent('download');
      await original.getByRole('link',{name:/일정.bin/}).click();
      const file = await download;
      assert.equal(file.suggestedFilename(),'일정.bin');
      assert.deepEqual(await readFile(await file.path()),Buffer.from([0,255,1]));
      await page.getByRole('button',{name:'상세 닫기'}).click();
    }
    await row('Legacy mail').locator('.mail-main').click();
    await page.getByLabel('분류 수정').selectOption('회신 필요');
    await tabs.getByRole('button',{name:'회신 필요'}).click();
    await page.getByRole('heading',{name:/회신할 메일이 1건/}).waitFor();
    await row('Legacy mail').getByRole('button',{name:'Legacy mail 보류로 이동'}).click();
    await page.getByRole('heading',{name:/고생하셨어요/}).waitFor();
    await page.reload();
    await tabs.getByRole('button',{name:'보류'}).click();
    await row('Legacy mail').getByRole('button',{name:'Legacy mail 회신 필요로 이동'}).click();
    await row('Legacy mail').waitFor({state:'detached'});
    await tabs.getByRole('button',{name:'회신 필요'}).click();
    await page.getByRole('heading',{name:/회신할 메일이 1건/}).waitFor();
    await row('Legacy mail').getByRole('button',{name:'장기보관'}).click();
    await row('Legacy mail').waitFor({state:'detached'});
    await page.getByRole('heading',{name:/고생하셨어요/}).waitFor();
    assert.equal(await page.locator('.detail-panel').count(),0);
    await page.getByRole('button',{name:'할 일',exact:true}).click();
    await page.getByRole('checkbox',{name:'주간 자료 준비'}).waitFor();
    assert.equal(await page.getByRole('checkbox',{name:'오늘 원문 확인'}).count(),0);
    const exported=await (await fetch(base+'/api/export')).text();
    assert.match(exported,/주간 자료 준비/);assert.doesNotMatch(exported,/오늘 원문 확인/);
    await repository.click();
    await page.reload();
    await row('Legacy mail').locator('.mail-main').click();
    assert.equal(await row('New mail').count(),0);
    const open = page.getByRole('link',{name:'원본 메일로 이동'});
    const raw = await open.getAttribute('href');
    assert.equal(await open.getAttribute('download'),null);
    await page.route('**/open-webmail',route=>route.fulfill({status:400,json:{error:'웹메일 로그인 필요'}}));
    await open.click();
    const popup = page.waitForEvent('popup');
    await page.getByRole('link',{name:'저장된 원문 보기'}).click();
    const reader = await popup;
    await reader.getByRole('heading',{name:'Legacy mail'}).waitFor();
    await reader.getByText('첨부한 일정표입니다.',{exact:true}).waitFor();
    assert.match(await reader.getByRole('link',{name:'일정.bin'}).getAttribute('href'),/attachments\/0$/);
    await reader.close();
    const again = await fetch(base+'/api/threads/'+id+'/repository',{method:'PUT'});
    assert.equal(again.status,200);
    const state = await (await fetch(base+'/api/state')).json();
    assert.equal(state.threads.filter(mail=>mail.savedAt).length,1);
    assert.equal(state.threads.find(mail=>mail.id===id).state,'open');
    await row('Legacy mail').getByRole('button',{name:'Legacy mail 완료'}).click();
    await page.waitForFunction(async id=>(await (await fetch('/api/state')).json()).threads.find(t=>t.id===id).state==='done',id);
    await row('Legacy mail').getByRole('button',{name:'리포지토리에서 삭제'}).click();
    await page.getByRole('heading',{name:'장기보관한 메일이 없습니다'}).waitFor();
    assert.equal(await page.locator('.detail-panel').count(),0);
    await page.reload();
    await page.getByRole('heading',{name:'장기보관한 메일이 없습니다'}).waitFor();
    const preserved = (await (await fetch(base+'/api/state')).json()).threads.find(t=>t.id===id);
    assert.equal(preserved.state,'done');
    assert.equal(preserved.savedAt,undefined);
    assert.equal((await fetch(base+raw)).status,200);
    await page.getByRole('button',{name:'오늘의 브리핑',exact:true}).click();
    await page.getByRole('button',{name:'완료',exact:true}).click();
    await row('Legacy mail').getByRole('button',{name:'장기보관'}).click();
    await row('Legacy mail').waitFor({state:'detached'});
    const cached = createStore(dir);
    try {
      const workspace = mailboxStore(cached,account);
      workspace.put('threads',{...workspace.get('threads',id),sourceUrl:'https://gw.mailplug.com/mail/inbox/messages/42'});
    } finally { cached.db.close(); }
    const redirect = await fetch(base+raw,{redirect:'manual'});
    assert.equal(redirect.status,302);
    assert.equal(redirect.headers.get('location'),'https://gw.mailplug.com/mail/inbox/messages/42');
    const draft=await (await fetch(base+'/api/drafts/generate',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({prompt:'일정을 알려주세요.'})})).json();
    await page.goto(base+'/?view=drafts');
    const editor=page.locator('#draft-'+draft.id);
    await editor.getByLabel('초안 본문').fill('편집 중인 본문');
    const savePath='/api/drafts/'+draft.id+'/save';
    await page.route('**'+savePath,r=>r.fulfill({json:{status:'saved'}}));
    const request=page.waitForRequest(r=>new URL(r.url()).pathname===savePath);
    await editor.getByRole('button',{name:'임시저장으로 전달'}).click();
    assert.deepEqual((await request).postDataJSON(),{from:account,to:'',subject:draft.subject,body:'편집 중인 본문',updatedAt:draft.updatedAt});
    await fetch(base+'/api/connections/mail',{method:'DELETE'});
    assert.equal((await fetch(base+raw)).status,404);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
});
