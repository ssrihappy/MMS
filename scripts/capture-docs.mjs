import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const images = process.argv[2] || join(root, 'docs/images');
const data = await mkdtemp(join(tmpdir(), 'mms-docs-'));
const portProbe = createServer();
portProbe.listen(0, '127.0.0.1');
await once(portProbe, 'listening');
const port = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const base = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, [join(root, 'bin/mms.mjs'), 'start', '--port', String(port), '--data-dir', data], {
  cwd: tmpdir(), stdio: ['ignore','pipe','inherit'], windowsHide: true, env: {...process.env, MMS_EPHEMERAL_AUTH:'1'},
});
let browser;
try {
  await new Promise((ready, reject) => {
    const timer = setTimeout(() => reject(Error('MMS startup timed out')), 20000);
    server.once('exit', code => { clearTimeout(timer); reject(Error('MMS exited: '+code)); });
    server.stdout.on('data', chunk => {
      if (chunk.toString().includes('MMS ready at '+base)) { clearTimeout(timer); ready(); }
    });
  });
  const state = await (await fetch(base+'/api/state')).json();
  for (const key of ['mailAccounts','threads','todos','notes','drafts','sentItems','waiting','audit']) assert.equal(state[key].length, 0, key);
  assert.equal(state.settings.name,'사용자');
  for (const provider of ['strata','openai','claude','gemini']) assert.equal(state.settings[provider+'Model'],'');
  assert.ok(Object.values(state.connections).every(value=>!value));
  await mkdir(images,{recursive:true});
  browser = await chromium.launch({channel:'chrome',headless:true});
  const page = await browser.newPage({ viewport:{width:1440,height:960}, deviceScaleFactor:1, locale:'ko-KR', timezoneId:'Asia/Seoul' });
  await page.route('**/*', route => new URL(route.request().url()).origin===base ? route.continue() : route.abort());
  const shot = (target, file) => target.screenshot({path:join(images,file+'.png'),animations:'disabled'});
  await page.goto(base);
  await page.getByRole('button',{name:'수신 계정 설정'}).waitFor();
  await shot(page,'briefing');
  await page.getByRole('button',{name:'수신 계정 설정'}).click();
  const mail=page.locator('section').filter({has:page.getByRole('heading',{name:'메일 계정',exact:true})}).last();
  await shot(mail,'mail-settings');
  await mail.getByLabel('메일 계정 주소').fill('mailbox@example.test');
  await mail.getByRole('button',{name:'웹메일로 계정 연결'}).click();
  const web=page.getByRole('dialog',{name:'웹메일 연결'});
  await shot(web,'webmail-login');
  await web.getByRole('button',{name:'닫기'}).click();
  await mail.getByLabel('메일 계정 주소').fill('');
  const ai=page.locator('section').filter({has:page.getByRole('heading',{name:'AI 모델 설정'})}).last();
  await shot(ai,'ai-settings');
  await ai.getByRole('button',{name:'OpenAI 연결 설정'}).click();
  await page.evaluate(()=>{window.open=()=>null;});
  await ai.getByRole('button',{name:'ChatGPT 로그인',exact:true}).click();
  await ai.getByRole('link',{name:'ChatGPT 승인 페이지 열기'}).waitFor();
  await shot(ai,'remote-login');
  await ai.getByRole('button',{name:'연결 해제',exact:true}).click();
  await page.setViewportSize({width:1440,height:1280});
  await page.getByRole('button',{name:'캘린더',exact:true}).click();
  await page.getByRole('button',{name:'일정 추가'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('일정 제목').fill('예시 · 다음 주 일정 확인');
  await shot(dialog,'calendar');
  await dialog.getByRole('button',{name:'수동 일정 등록'}).click();
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'메모장',exact:true}).click();
  await page.getByRole('button',{name:'새 메모'}).click();
  await page.getByLabel('메모 제목').fill('예시 · 설치 확인');
  await page.getByLabel('메모 내용',{exact:true}).fill('## 확인할 일\n- [x] 브리핑 열기\n- [ ] 첫 메모 저장하기');
  await page.getByText('자동 저장됨',{exact:true}).waitFor();
  await shot(page.locator('section.editor'),'note');
  await page.getByRole('button',{name:'저장',exact:true}).click();
  await page.reload();
  await page.getByRole('button',{name:'메모장',exact:true}).click();
  await page.getByRole('heading',{name:'예시 · 설치 확인'}).waitFor();
  console.log('Captured six app views. Clean-state checks, remote sign-in, calendar registration and note persistence passed.');
} finally {
  await browser?.close();
  server.kill();
}

