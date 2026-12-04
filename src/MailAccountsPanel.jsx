import React,{useState} from 'react';
import {Mail,Plus,ExternalLink} from 'lucide-react';
import EntryDialog from './EntryDialog.jsx';
import {MailWebDialog,MailFile} from './WebmailTools.jsx';
import {mailProviders} from '../shared/mail-providers.js';

export default function MailAccountsPanel({data,api,run}) {
  const rows=data.mailAccounts;
  const [provider,setProvider]=useState('mailplug'),[email,setEmail]=useState('');
  const [receive,setReceive]=useState(true),[send,setSend]=useState(!rows.length);
  const [dialog,setDialog]=useState(null),[busy,setBusy]=useState(false);
  const [web,setWeb]=useState(null);
  async function change(fn,message) {
    setBusy(true);
    try {return await run(fn,message);} finally {setBusy(false);}
  }
  function patch(row,field,value) {
    return change(()=>api('/mail/accounts/'+encodeURIComponent(row.email),'PATCH',{[field]:value}));
  }
  const hints={mailplug:'Mailplug 앱 비밀번호를 사용합니다.',gmail:'Google 계정에서 2단계 인증 후 발급한 앱 비밀번호를 사용합니다.',
    naver:'네이버 메일 설정에서 IMAP/SMTP를 켜고 2단계 인증용 애플리케이션 비밀번호를 사용합니다.'};
  return <section className="panel connection-panel mail-accounts">
    <div className="connection-title"><span className="connection-symbol"><Mail size={21}/></span><div>
      <h2>메일 계정</h2><p>수신할 계정은 여러 개, 초안 작성과 발송에 사용할 계정은 하나만 선택할 수 있습니다.</p>
    </div></div>
    <div className="connection-body">
      {rows.length>0 && <div className="accounts-table"><table><thead><tr><th>연결 계정</th><th>수신</th><th>발신</th><th>관리</th></tr></thead>
        <tbody>{rows.map(row=><tr key={row.email}><td><strong>{row.email}</strong><small>{mailProviders[row.provider].name}
          {row.sync.running?' · 동기화 중':row.receive && row.sync.lastAt?' · '+new Date(row.sync.lastAt).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'})+' 동기화':''}</small>
          <small>{row.access==='manual'?'웹메일에서 직접 처리':row.access==='web'?(row.webConnected?'PC 웹메일 연결됨':'PC 웹메일 재연결 필요'):!row.connected?'앱 비밀번호 또는 웹메일 연결 필요':''}</small>
          {row.receive && row.sync.error && <small role="alert">{row.sync.error}</small>}{row.receive && row.sync.classificationError && <small role="status">AI 분류 재시도 대기 · {row.sync.classificationError}</small>}</td>
          <td><input type="checkbox" aria-label={row.email+' 수신'} checked={row.receive} disabled={busy} onChange={e=>patch(row,'receive',e.target.checked)}/></td>
          <td><input type="checkbox" aria-label={row.email+' 발신'} checked={row.send} disabled={busy} onChange={e=>patch(row,'send',e.target.checked)}/></td>
          <td><div className="inline"><a className="text-btn" href={mailProviders[row.provider].web} target="_blank" rel="noreferrer" aria-label={row.email+' 웹메일 열기'}><ExternalLink size={15}/></a>
            <button className="text-btn" disabled={busy} onClick={()=>setWeb({email:row.email,provider:row.provider})}>웹메일로 연결</button>
            {row.receive && row.access==='manual' && <MailFile account={row.email} folder="inbox" run={run}/>}
            <button className="text-btn" disabled={busy} onClick={()=>setDialog({email:row.email,provider:row.provider})}>재인증</button>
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
      <button className="button" disabled={busy || !email.trim() || (!receive && !send)} onClick={()=>setWeb({email:email.trim(),provider,receive,send})}>웹메일로 계정 연결</button>
      <p className="hint">{hints[provider]}</p>
    </div>
    {dialog && <EntryDialog secret title={mailProviders[dialog.provider].name+' 계정 연결'} label={dialog.email+' 앱 비밀번호'} onClose={()=>setDialog(null)}
      onSubmit={async password=>{
        try {await api('/mail/login','POST',{...dialog,password});}
        catch(e){if(e.code!=='mail_login_required')throw e;setDialog(null);setWeb({...dialog,reason:e.message});return true;}
        await run(()=>true,'메일 계정을 연결했습니다.');setDialog(null);setEmail('');setSend(false);return true;
      }}/>}
    {web && <MailWebDialog row={{email:web.email,provider:web.provider,receive:web.receive,send:web.send}} reason={web.reason} data={data} api={api} run={run} close={()=>setWeb(null)}/>}
  </section>;
}
