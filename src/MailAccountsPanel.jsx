import React,{useState} from 'react';
import {Mail,Plus,ExternalLink} from 'lucide-react';
import EntryDialog from './EntryDialog.jsx';
import {mailProviders} from '../shared/mail-providers.js';

export default function MailAccountsPanel({data,api,run}) {
  const rows=data.mailAccounts;
  const [provider,setProvider]=useState('mailplug'),[email,setEmail]=useState('');
  const [receive,setReceive]=useState(true),[send,setSend]=useState(!rows.length);
  const [dialog,setDialog]=useState(null),[busy,setBusy]=useState(false);
  async function change(fn,message) {
    setBusy(true);
    try {return await run(fn,message);} finally {setBusy(false);}
  }
  function patch(row,field,value) {
    return change(()=>api('/mail/accounts/'+encodeURIComponent(row.email),'PATCH',{[field]:value}));
  }
  const hints={mailplug:'Mailplug 웹메일에서 POP3와 IMAP 외부 메일 사용을 켠 뒤 발급한 앱 비밀번호를 입력하세요.',gmail:'Google 계정에서 2단계 인증 후 발급한 앱 비밀번호를 사용합니다.',
    naver:'네이버 메일 설정에서 IMAP 사용을 켜고 2단계 인증용 애플리케이션 비밀번호를 사용합니다.'};
  return <section className="panel connection-panel mail-accounts">
    <div className="connection-title"><span className="connection-symbol"><Mail size={21}/></span><div>
      <h2>메일 계정</h2><p>수신 계정과 발신 계정의 메일함을 30초마다 확인합니다. 발신 계정은 하나만 선택할 수 있습니다.</p>
    </div></div>
    <div className="connection-body">
      {rows.length>0 && <div className="accounts-table"><table><thead><tr><th>연결 계정</th><th>수신</th><th>발신</th><th>관리</th></tr></thead>
        <tbody>{rows.map(row=><tr key={row.email}><td><strong>{row.email}</strong><small>{mailProviders[row.provider].name}
          {row.sync.running?' · 동기화 중':row.receive && row.sync.lastAt?' · '+new Date(row.sync.lastAt).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',second:'2-digit'})+' '+(row.sync.method || '수신')+' 조회':''}</small>
          {row.connected && Object.entries(row.protocols || {}).filter(([name])=>name==='imap' || (name==='pop3' && row.receive)).map(([name,check])=>
            <small key={name} role={check.ok?'status':'alert'}>{name.toUpperCase()} · {check.detail}</small>)}
          {row.send && data.waitingSync.lastAt && <small>보낸메일함 · {data.waitingSync.method} · {new Date(data.waitingSync.lastAt).toLocaleTimeString('ko-KR')}</small>}
          {!row.connected && <small>앱 비밀번호 등록 필요</small>}{row.receive && row.sync.error && <small role="alert">{row.sync.error}</small>}{row.receive && row.sync.classificationError && <small role="status">AI 분류 재시도 대기 · {row.sync.classificationError}</small>}</td>
          <td><input type="checkbox" aria-label={row.email+' 수신'} checked={row.receive} disabled={busy} onChange={e=>patch(row,'receive',e.target.checked)}/></td>
          <td><input type="checkbox" aria-label={row.email+' 발신'} checked={row.send} disabled={busy} onChange={e=>patch(row,'send',e.target.checked)}/></td>
          <td><div className="inline"><a className="text-btn" href={mailProviders[row.provider].web} target="_blank" rel="noreferrer" aria-label={row.email+' 웹메일 열기'}><ExternalLink size={15}/></a>
            <button className="text-btn" disabled={busy} title="앱 비밀번호 등록 또는 변경" onClick={()=>setDialog({email:row.email,provider:row.provider})}>재인증</button>
            <button className="text-btn" disabled={busy} onClick={()=>change(()=>api('/mail/accounts/'+encodeURIComponent(row.email),'DELETE'),'계정 연결을 해제했습니다.')}>연결 해제</button>
          </div></td></tr>)}</tbody></table></div>}
      <form className="account-add" onSubmit={e=>{e.preventDefault();setDialog({email:email.trim(),provider,receive,send});}}>
        <label className="field">메일 서비스<select value={provider} onChange={e=>setProvider(e.target.value)}>
          {Object.entries(mailProviders).map(([id,p])=><option key={id} value={id}>{p.name}</option>)}</select></label>
        <label className="field">메일 계정 주소<input type="email" required autoComplete="username" placeholder="name@example.com" value={email} onChange={e=>setEmail(e.target.value)}/></label>
        <label><input type="checkbox" checked={receive} onChange={e=>setReceive(e.target.checked)}/> 수신</label>
        <label><input type="checkbox" checked={send} onChange={e=>setSend(e.target.checked)}/> 발신</label>
        <button className="button primary" disabled={busy || (!receive && !send)}><Plus size={15}/>계정 연결</button>
      </form>
      <p className="hint">{hints[provider]}</p>
    </div>
    {dialog && <EntryDialog secret title={mailProviders[dialog.provider].name+' 계정 연결'} label={dialog.email+' 앱 비밀번호'} onClose={()=>setDialog(null)}
      onSubmit={async password=>{const {protocols}=await api('/mail/login','POST',{...dialog,password});
        const partial=Object.values(protocols).some(p=>!p.ok || p.detail.includes('실패'));
        await run(()=>true,partial?'앱 비밀번호를 저장했습니다. 계정별 연결 결과를 확인하세요.':'앱 비밀번호를 저장하고 메일 계정을 연결했습니다.');setDialog(null);setEmail('');setSend(false);return true;}}/>}
  </section>;
}
