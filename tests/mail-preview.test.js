import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import {chromium} from 'playwright';
import {createStore,mailboxStore} from '../server/store.js';

test('old sent mail resolves both inline images and previews the attached paper', async () => {
  const email = 'preview@example.test', subject = 'Paper and figures';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=','base64');
  const printer = await chromium.launch({channel:'chrome',headless:true});
  let paper;
  try {
    const page = await printer.newPage();
    await page.setContent('<h1>Paper</h1>');
    paper = await page.pdf();
  } finally {await printer.close();}
  const source = await new MailComposer({from:email,to:'reader@example.test',messageId:'<report@example.test>',subject,
    text:'image.png [cid:first@lab]\nimage.png [cid:second@lab]',
    html:'<p>Figure one</p><img src="cid:first@lab"><p>Figure two</p><img src="cid:second%40lab"><img src="https://tracker.invalid/read">',
    attachments:[...['first@lab','second@lab'].map(cid=>({cid,filename:'image.png',content:png})),
      {filename:'paper.pdf',content:paper},{filename:'notes.txt',content:'test'}]
  }).compile().build();
  const dir = await mkdtemp(join(tmpdir(),'mms-inline-'));
  const store = createStore(dir), workspace = mailboxStore(store,email);
  workspace.put('sent',{id:'report',subject,body:'image.png [cid:first@lab]',sentAt:new Date().toISOString(),
    recipients:['reader@example.test'],imapId:'["Sent","6",12]',messageId:'<report@example.test>',analysis:{waiting:true}});
  workspace.putOriginal('received',source);
  workspace.put('threads',{id:'received',subject:'Received paper',source:'imap',state:'open',category:'참고',
    savedAt:new Date().toISOString(),receivedAt:new Date().toISOString(),sender:'Reader',body:'cached text',attachments:[]});
  store.db.close();
  const probe = createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port, base = 'http://127.0.0.1:'+port;
  await new Promise(resolve=>probe.close(resolve));
  const server = spawn(process.execPath,['--import','./tests/fixtures/preview-imap.js','server/index.js','--production'],{
    env:{...process.env,PORT:String(port),MMS_DATA_DIR:dir,MMS_EPHEMERAL_AUTH:'1',MMS_PREVIEW_FIXTURE:source.toString('base64')},
    stdio:['ignore','pipe','inherit'],windowsHide:true});
  let browser;
  try {
    for await (const data of server.stdout) if (data.toString().includes('MMS ready')) break;
    const login = await fetch(base+'/api/mail/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email,password:'fixture-'+email})});
    assert.equal(login.status,200);
    browser = await chromium.launch({channel:'chrome',headless:true});
    const page = await browser.newPage({viewport:{width:480,height:800}});
    await page.goto(base+'/?view=waiting');
    await page.locator('.mail-main').filter({hasText:subject}).click();
    await page.getByText('발송 메일 보기',{exact:true}).click();
    const figures = page.locator('.mail-html img');
    await figures.nth(1).waitFor();
    assert.deepEqual(await figures.evaluateAll(async imgs=>Promise.all(imgs.map(async img=>{
      await img.decode();
      return [img.naturalWidth,new URL(img.src).pathname];
    }))),[[1,'/api/sent/report/attachments/0'],[1,'/api/sent/report/attachments/1']]);
    assert.doesNotMatch(await page.locator('.sent-original').innerText(),/\[cid:/);
    const pdf = await page.getByRole('link',{name:'paper.pdf 미리보기'}).getAttribute('href');
    const response = await fetch(base+pdf);
    assert.equal(response.headers.get('content-type'),'application/pdf');
    assert.match(response.headers.get('content-disposition'),/^inline/);
    assert.match(await response.text(),/^%PDF/);
    const opened = page.waitForEvent('popup');
    await page.getByRole('link',{name:'paper.pdf 미리보기'}).click();
    const viewer = await opened;
    await viewer.waitForURL(base+pdf);
    await viewer.waitForFunction(()=>document.contentType==='application/pdf');
    await viewer.close();
    const download = await fetch(base+pdf.split('?')[0]);
    assert.match(download.headers.get('content-disposition'),/^attachment/);
    assert.equal((await fetch(base+'/api/sent/report/attachments/3?preview=1')).status,415);
    const cached = await (await fetch(base+'/api/sent/report')).json();
    assert.equal(cached.warning,undefined);
    assert.equal(cached.attachments.length,4);
    await page.getByRole('button',{name:'리포지토리',exact:true}).click();
    await page.locator('.mail-main').filter({hasText:'Received paper'}).click();
    const received = page.getByRole('region',{name:'메일 원문'});
    await received.locator('.mail-html img').nth(1).waitFor();
    assert.equal(await received.locator('img').first().evaluate(async img=>{await img.decode();return img.naturalWidth;}),1);
    await page.goto(base+'/api/threads/received/open?local=1');
    assert.equal(await page.locator('article img').nth(1).evaluate(async img=>{await img.decode();return img.naturalWidth;}),1);
  } finally {await browser?.close();server.kill();}
});
