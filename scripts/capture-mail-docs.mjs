import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const root=fileURLToPath(new URL('../',import.meta.url)),dir=await mkdtemp(join(tmpdir(),'mms-docs-mail-'));
const account='office@example.test',password='fixture-screen',source=join(dir,'fixture.json');
await writeFile(source,JSON.stringify({account,password,date:Date.now(),inbox:[1],sent:[1,2],denied:[],drafts:[]}));
const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');
const port=probe.address().port;await new Promise(r=>probe.close(r));
const base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['--import',new URL('../tests/fixtures/mailplug-sync.js',import.meta.url).href,'server/index.js','--production'],{
  cwd:root,env:{...process.env,MMS_TEST_MAILBOX:source,PORT:String(port),MMS_EPHEMERAL_AUTH:'1',MMS_DATA_DIR:join(dir,'data')},
  stdio:['ignore','pipe','inherit'],windowsHide:true});
let browser;
try {
  await new Promise((ready,reject)=>{server.once('exit',()=>reject(Error('MMS stopped')));server.stdout.on('data',b=>{if(b.toString().includes('MMS ready'))ready();});});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'ko-KR',timezoneId:'Asia/Seoul'});
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
  await page.goto(base+'/?view=settings');await page.getByLabel('메일 계정 주소').fill(account);
  await page.getByRole('button',{name:'계정 연결',exact:true}).click();
  await page.getByRole('dialog').getByLabel(account+' 앱 비밀번호').fill(password);
  await page.getByRole('button',{name:'등록 및 연결'}).click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  const panel=page.locator('.mail-accounts').filter({has:page.getByRole('heading',{name:'메일 계정',exact:true})});await panel.getByText('IMAP · 인증 성공',{exact:true}).waitFor();
  await panel.getByText('POP3 · 인증 성공',{exact:true}).waitFor();
  await panel.screenshot({path:join(root,'docs/images/mail-protocols.png')});
  await page.getByRole('navigation').getByRole('button',{name:'보낸메일함'}).click();
  await page.locator('.waiting-list .sent-row').nth(1).waitFor();
  assert.equal(await page.locator('.waiting-list .tabs [aria-pressed=true]').textContent(),'전체');
  await page.locator('.waiting-list').screenshot({path:join(root,'docs/images/sent-mailbox.png')});
  console.log('Captured settings and sent mail from the running MMS with an isolated example account.');
} finally {await browser?.close();server.kill();}
