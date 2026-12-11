export const mailplugSignInRequired=()=>Object.assign(
  Error('MMS의 Mailplug 로그인이 필요합니다. 초안에서 ‘Mailplug 로그인’을 열고 발신 계정으로 로그인해 주세요.'),
  {code:'mailplug_login_required',status:409}
);

export function isMailplugProfile(response) {
  const u=new URL(response.url());
  return u.protocol==='https:' && /(^|\.)mailplug\.(com|co\.kr)$/.test(u.hostname) && u.pathname==='/api/v2/mail/me/profile';
}

export async function openMailplugAccount(tab,url,account,timeout=20000) {
  let timer,done,fail;
  const verified=new Promise((resolve,reject)=>{done=resolve;fail=reject;});
  const loginUrl=url=>new URL(url).hostname==='login.mailplug.com';
  const navigate=frame=>{
    if(frame===tab.mainFrame() && loginUrl(frame.url())) fail(mailplugSignInRequired());
  };
  const response=async r=>{
    if(r.status()>=300 && r.status()<400 && r.request().isNavigationRequest() && r.frame()===tab.mainFrame()){
      const location=r.headers().location;
      if(location && loginUrl(new URL(location,r.url())))return fail(mailplugSignInRequired());
    }
    if(!isMailplugProfile(r))return;
    if([401,403].includes(r.status()))return fail(mailplugSignInRequired());
    if(!r.ok())return fail(Error('Mailplug에서 로그인 계정을 확인하지 못했습니다 (HTTP '+r.status()+').'));
    try {
      const email=(await r.json()).emailAddress?.toLowerCase();
      if(email!==account) return fail(Object.assign(Error('Mailplug 로그인에서 MMS 발신 계정과 같은 계정을 선택해 주세요.'),{code:'mailplug_login_required'}));
      done();
    } catch(e){fail(e);}
  };
  const closed=()=>fail(Error('메일 계정 확인 중 Chrome 창이 닫혔습니다.'));
  tab.on('response',response);tab.on('framenavigated',navigate);tab.on('close',closed);
  try {
    timer=setTimeout(()=>fail(Error('Mailplug가 계정 확인에 응답하지 않았습니다. 웹메일 연결 상태를 확인해 주세요.')),timeout);
    await Promise.all([verified,tab.goto(url,{waitUntil:'domcontentloaded',timeout})]);
  } finally {
    clearTimeout(timer);tab.off('response',response);tab.off('framenavigated',navigate);tab.off('close',closed);
  }
}
