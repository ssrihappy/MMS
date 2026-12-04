import { randomBytes, randomUUID } from 'node:crypto';

const minute=60000;
const denied=()=>Object.assign(Error('웹메일 연결이 만료되었습니다. 설정에서 새 연결 코드를 발급하세요.'),{status:401});
const offline=()=>Object.assign(Error('PC 웹메일 연결을 시작하고 Mailplug에 로그인해 주세요.'),{code:'mail_login_required'});
const uncertain=()=>Object.assign(Error('웹메일 처리 결과가 확인되지 않았습니다. 웹메일에서 결과를 확인해 주세요.'),{code:'web_unknown'});

// A claimed write is never handed to a second browser, even after a timeout or disconnect.
export function createMailWebBridge({now=Date.now,notify=()=>{},timeout=90000}={}) {
  const pairs=new Map(), sessions=new Map(), online=new Map();
  function close(session) {
    if (!session) return;
    sessions.delete(session.token);
    if (online.get(session.account)===session) online.delete(session.account);
    for (const job of session.jobs.values()) job.finish(job.claimed && job.write?uncertain():offline());
    notify();
  }
  function sweep() {
    for (const [code,p] of pairs) if (p.until<=now()) pairs.delete(code);
    for (const s of sessions.values()) if (s.until<=now()) close(s);
  }
  function session(token,ready=true) {
    sweep();
    const s=sessions.get(token);
    if (!s || ready && !s.ready) throw denied();
    return s;
  }
  return {
    issue(account,roles,url) {
      sweep();
      for (const [key,p] of pairs) if(p.account===account) pairs.delete(key);
      for (const s of sessions.values()) if(s.account===account && !s.ready) close(s);
      const code=randomBytes(12).toString('hex'), until=now()+10*minute;
      pairs.set(code,{account,roles,url,until}); return {code,expiresAt:new Date(until).toISOString()};
    },
    claim(code) {
      sweep();
      const p=pairs.get(code);
      if (!p) throw denied();
      pairs.delete(code);
      const token=randomBytes(32).toString('base64url');
      sessions.set(token,{...p,token,ready:false,jobs:new Map()});
      return {token,account:p.account,webmailUrl:p.url};
    },
    ready(token,email,register) {
      const s=session(token,false);
      if (email!==s.account) throw Error('설정의 메일 주소와 웹메일의 로그인 계정이 다릅니다.');
      if (!s.ready) {
        register(s.account,s.roles);
        close(online.get(s.account));
        s.ready=true;online.set(s.account,s);
      }
      s.until=now()+2*minute;notify();return {ok:true};
    },
    connected(account) {sweep();return online.has(account);},
    request(account,action,input={}) {
      sweep();const s=online.get(account);
      if (!s) return Promise.reject(offline());
      const id=randomUUID(), write=action==='send' || action==='save';
      return new Promise((resolve,reject)=>{
        const finish=(error,value)=>{clearTimeout(timer);s.jobs.delete(id);error?reject(error):resolve(value);};
        const job={id,action,input,write,claimed:false,finish};
        const timer=setTimeout(()=>finish(job.claimed && write?uncertain():offline()),timeout);
        s.jobs.set(id,job);
      });
    },
    authorize(token) {session(token);},
    next(token) {
      const s=session(token);s.until=now()+2*minute;
      const job=[...s.jobs.values()].find(j=>!j.claimed);
      if (!job) return {job:null};
      job.claimed=true;
      return {job:{id:job.id,action:job.action,input:job.input}};
    },
    result(token,{id,value,failure}) {
      const s=session(token),job=s.jobs.get(id);
      if (!job?.claimed) throw Object.assign(Error('웹메일 요청이 끝났습니다.'),{status:409});
      if(failure) job.finish(failure==='unknown'?uncertain():failure==='login'?offline():
        Object.assign(Error('웹메일이 요청을 완료하지 않았습니다. 로그인 계정과 원본 메일을 확인해 주세요.'),{code:'web_rejected'}));
      else job.finish(null,value);
      if (failure==='login') close(s);
      return {ok:true};
    },
    leave(token) {close(session(token,false));},
    revoke(account) {
      for (const [key,p] of pairs) if(p.account===account) pairs.delete(key);
      for (const s of sessions.values()) if(s.account===account) close(s);
    },
    clear() {pairs.clear();for(const s of sessions.values()) close(s);}
  };
}
