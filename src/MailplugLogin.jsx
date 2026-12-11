import React,{useEffect,useRef,useState} from 'react';

export default function MailplugLogin({api,account,required}) {
  const dialog=useRef(null),[info,setInfo]=useState(null),[pending,setPending]=useState(false);
  const active=info && ['starting','waiting','checking','wrong_account'].includes(info.phase);
  async function start(){
    dialog.current.showModal();
    setPending(true);
    try {setInfo(await api('/mail/draft-login','POST',{from:account}));}
    catch(e){setInfo({phase:'failed',error:e.message});}
    finally{setPending(false);}
  }
  useEffect(()=>{
    if(!active)return;
    let closed=false;
    const timer=setInterval(async()=>{
      try {const result=await api('/mail/draft-login');if(!closed)setInfo(result);}
      catch(e){if(!closed)setInfo({phase:'failed',error:e.message});}
    },1500);
    return ()=>{closed=true;clearInterval(timer);};
  },[active,api]);
  return <><button className={required?'button primary':'button'} type="button" onClick={start}>Mailplug 로그인</button>
    <dialog className="entry-dialog" ref={dialog} aria-label="Mailplug 로그인" onClose={()=>setInfo(null)}>
      <h2>Mailplug 로그인</h2>
      {pending || info?.phase==='starting'?<p>로그인 창을 열고 있습니다.</p>:null}
      {['waiting','wrong_account'].includes(info?.phase) && <>
        <p>{info.phase==='wrong_account'?'다른 계정이 열려 있습니다. 발신 계정으로 바꿔 주세요.':'Mailplug 창에서 로그인해 주세요.'} 발신 계정 · {account}</p>
        {info.remote && <><a className="button primary" href="http://127.0.0.1:65137/vnc.html?autoconnect=1&resize=scale" target="_blank" rel="noreferrer">서버 로그인 화면 열기</a>
          <details open><summary>처음 연결할 때 필요한 SSH 명령</summary><p>PC 터미널에서 아래 SSH 연결을 열어 두세요. 사용자명과 서버 주소에는 평소 MMS 서버에 접속할 때 쓰는 값을 입력하세요.</p>
            <pre>ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:65137:{info.socket} 사용자명@서버주소</pre></details></>}
      </>}
      {info?.phase==='checking' && <p>창을 닫은 뒤에도 로그인이 유지되는지 확인하고 있습니다.</p>}
      {info?.phase==='connected' && <p role="status">발신 계정을 확인했습니다. 초안에서 임시보관함에 저장을 눌러 주세요.</p>}
      {info?.phase==='failed' && <p role="alert">{info.error}</p>}
      <button type="button" className="button" onClick={()=>dialog.current.close()}>닫기</button>
    </dialog></>;
}
