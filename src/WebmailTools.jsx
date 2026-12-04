import React,{useEffect,useRef,useState} from 'react';
import {mailProviders} from '../shared/mail-providers.js';
import {webmailLinks} from '../shared/webmail-links.js';

export function MailFile({account,folder,draftId,run}) {
  const ref=useRef(null),[busy,setBusy]=useState(false);
  async function upload(e) {
    const file=e.target.files[0];e.target.value='';
    if(!file)return;
    setBusy(true);
    try {await run(async()=>{
      if(file.size>12*1024*1024)throw Error('12 MB 이하의 .eml 파일을 선택하세요.');
      const q=new URLSearchParams({account});if(draftId)q.set('draft',draftId);
      const r=await fetch('/api/mail/'+folder+'-file?'+q,{method:'POST',headers:{'Content-Type':'message/rfc822'},body:file});
      const result=await r.json();if(!r.ok)throw Error(result.error);return result;
    },draftId?'보낸메일 원본과 초안을 대조해 발송을 확인했습니다.':'메일 원본을 가져왔습니다.');} finally {setBusy(false);}
  }
  const label=draftId?'보낸 .eml로 발송 확인':folder==='inbox'?'받은 .eml 가져오기':'보낸 .eml 가져오기';
  return <><button type="button" className="button" disabled={busy} onClick={()=>ref.current.click()}>{label}</button>
    <input hidden ref={ref} aria-label={label+' 파일'} type="file" accept=".eml,message/rfc822" onChange={upload}/></>;
}

export function MailWebDialog({row,data,api,run,close,reason}) {
  const dialog=useRef(null),[pair,setPair]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const account=row.email,links=webmailLinks(row.provider,account,data.settings.webmailUrl);
  const connected=data.mailAccounts.some(m=>m.email===account && m.webConnected);
  const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  const tunnel=location.protocol!=='https:' && !local;
  const server=tunnel?'http://127.0.0.1:4318':location.origin;
  useEffect(()=>{dialog.current.showModal();},[]);
  async function pairPC() {
    setError('');setBusy(true);
    try {setPair(await api('/mail/web/pair','POST',row));}catch(e){setError(e.message);}finally{setBusy(false);}
  }
  async function manual() {
    setBusy(true);
    try {if(await run(()=>api('/mail/web/manual','POST',row),'웹메일에서 직접 처리하도록 등록했습니다.'))close();}
    finally{setBusy(false);}
  }
  return <dialog className="entry-dialog webmail-dialog" ref={dialog} aria-label="웹메일 연결" onCancel={close}>
    <h2>웹메일 연결</h2><p>{mailProviders[row.provider].name} · {account}</p>
    {reason && <p className="warning" role="status">{reason}</p>}
    {row.provider==='mailplug' && <section><h3>PC에서 로그인해 MMS와 동기화</h3>
      {connected && <p role="status">PC 웹메일이 연결되었습니다.</p>}
      <p>PC에서 Chrome과 MMS 웹메일 연결 프로그램을 열어 두면 받은메일, 보낸메일, 초안 발송과 회신을 처리합니다.</p>
      <button className="button primary" disabled={busy} onClick={pairPC}>{pair || connected?'새 연결 코드 발급':'PC 연결 코드 발급'}</button>
      {pair && <ol><li>{tunnel?<>PC 터미널에서 SSH 터널을 여세요. <code>ssh -N -L 4318:127.0.0.1:4317 사용자@{location.hostname}</code></>:
        <>PC에서 사용할 MMS 주소는 <code>{server}</code>입니다.</>}</li>
        <li>Windows 시작 메뉴에서 <b>MMS 웹메일 연결</b>을 열고 <code>{server}</code>를 입력하세요. npm으로 설치했다면 <code>mms webmail --server {server}</code>를 실행하세요.</li>
        <li>연결 코드 <strong><code>{pair.code}</code></strong>를 입력하세요. {new Date(pair.expiresAt).toLocaleTimeString('ko-KR')}까지 한 번 사용할 수 있습니다.</li>
        <li>열린 Chrome에서 {account} 계정으로 로그인하세요.</li></ol>}
    </section>}
    <h3>웹메일에서 직접 처리</h3><p>이 PC의 웹메일에서 최종 발송하고, 보낸메일 원본(.eml)을 MMS로 가져와 발송과 회신 대기를 확인할 수 있습니다.</p>
    <div className="inline"><a className="button" href={links.inbox} target="_blank" rel="noreferrer">웹메일 로그인 열기</a>
      <button className="button" disabled={busy} onClick={manual}>직접 처리로 등록</button></div>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="button" onClick={close}>닫기</button>
  </dialog>;
}
