import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {createBrowserMail} from './browser-mail.js';
import {mailAddress} from './pop3.js';
import {mailUrl} from './settings.js';

export function companionOrigin(value) {
  const url=new URL(value);
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if(url.username || url.password || url.pathname!=='/' || url.search || url.hash ||
      !(url.protocol==='https:' || local && url.protocol==='http:')) throw Error('HTTPS MMS 주소 또는 SSH 터널의 http://127.0.0.1 주소를 입력하세요.');
  return url.origin;
}

export async function runMailCompanion(directory,address) {
  const input=createInterface({input:stdin,output:stdout});
  let origin,code;
  try {
    origin=companionOrigin(address || (await input.question('MMS 서버 주소 [http://127.0.0.1:4317]  ')).trim() || 'http://127.0.0.1:4317');
    code=(await input.question('MMS 설정에서 발급한 웹메일 연결 코드  ')).trim();
  } finally {input.close();}
  let token;
  async function call(path,body) {
    const r=await fetch(origin+'/api/mail/web/'+path,{method:'POST',redirect:'error',
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body || {}),signal:AbortSignal.timeout(45000)});
    const result=await r.json();
    if(!r.ok) throw Object.assign(Error(result.error || 'MMS 연결에 실패했습니다.'),{status:r.status});
    return result;
  }
  const claim=await call('claim',{code}); token=claim.token;
  const account=mailAddress(claim.account),settings={webmailUrl:mailUrl(claim.webmailUrl)};
  const browser=createBrowserMail(directory,{desktopAccount:account});
  let stop=false;
  const interrupt=()=>{stop=true;};
  process.once('SIGINT',interrupt);
  try {
    console.log('열린 Chrome 창에서 '+account+' 계정으로 로그인하세요.');
    const email=await browser.loginDesktop(settings);
    await call('ready',{email});
    console.log('웹메일에 연결했습니다. 이 창과 Chrome을 열어 두세요. 종료하려면 Ctrl+C를 누르세요.');
    while(!stop) {
      const {job}=await call('next');
      if(!job){await delay(1200);continue;}
      let value,failure;
      try {value=await browser.desktopWork(settings,job);}
      catch(e) {failure=e.code==='web_unknown'?'unknown':e.code==='mail_login_required'?'login':'rejected';}
      await call('result',{id:job.id,value,failure});
      if(failure==='login')throw Error('웹메일 세션이 만료됐거나 계정이 바뀌었습니다. 다시 연결하세요.');
    }
  } finally {
    process.off('SIGINT',interrupt);
    await call('leave').catch(()=>{});
    await browser.close();
  }
}
