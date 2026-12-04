import React, { useState } from 'react';
import DraftLanguageSelect from './DraftLanguageSelect.jsx';
import {MailFile} from './WebmailTools.jsx';
import {webmailLinks} from '../shared/webmail-links.js';
import { X, Copy, ExternalLink, Send, FolderInput } from 'lucide-react';

const labels = { sent:'발송 완료', sending:'발송 중', send_unknown:'발송 여부 확인 필요', saved:'웹메일 임시저장됨',
  preparing_transfer:'웹메일 연결 중',saving_remote:'웹메일 임시저장 중',save_unknown:'임시저장 확인 필요' };

export default function DraftEditor({ draft, run, api, account, webmailUrl, accountRow }) {
  const [edits, setEdits] = useState({});
  const [pending, setPending] = useState(false);
  const [translating, setTranslating] = useState(false);
  const transferring=['preparing_transfer','saving_remote'].includes(draft.status);
  const handed=draft.status==='web_pending',manual=accountRow?.access==='manual';
  const canSend = !transferring && !handed && !['sent','sending','send_unknown','save_unknown'].includes(draft.status);
  const links=webmailLinks(accountRow?.provider || 'mailplug',account,webmailUrl,draft.sourceAccount && draft.sourceAccount!==account?{}:draft);
  const destination=draft.threadId || draft.messageId?links.reply:links.compose;
  const locked = !canSend || draft.status==='saved';
  const d = locked ? draft : { ...draft, ...edits };
  const dirty = ['to', 'subject', 'body'].some(key => d[key] !== draft[key]);
  const field = (key, value) => setEdits(current => ({ ...current, [key]: value }));
  const path = '/drafts/' + draft.id;

  async function translate(language) {
    if (!language || pending) return;
    setPending(true);
    setTranslating(true);
    try {
      const translated=await run(()=>api(path+'/translate','POST',{language,subject:d.subject,body:d.body}));
      if (translated) setEdits(current=>({...current,...translated}));
    } finally {setTranslating(false);setPending(false);}
  }
  async function save() {
    setPending(true);
    try {
      const saved = await run(() => api(path, 'PUT', {to:d.to, subject:d.subject, body:d.body}), '초안을 저장했습니다.');
      if (saved) setEdits({});
    } finally { setPending(false); }
  }
  async function send() {
    if (!window.confirm('이 메일을 발송할까요?\n\n보내는 사람  ' + account + '\n받는 사람  ' + d.to + '\n제목  ' + d.subject)) return;
    setPending(true);
    try {
      await run(() => api(path + '/send', 'POST', {from:account, to:d.to, subject:d.subject, body:d.body}), '메일 서버에서 발송을 접수했습니다.');
    } finally { setPending(false); }
  }
  async function handoff() {
    if(pending || dirty)return;
    const popup=window.open('about:blank','_blank');
    if(popup) popup.opener=null;
    setPending(true);
    try {
      const result=await run(()=>api(path+'/web-handoff','POST',{from:account,to:d.to,subject:d.subject,body:d.body}));
      if(result && popup && !popup.closed)popup.location.replace(destination);
      else popup?.close();
    } finally {setPending(false);}
  }
  async function copyBody() {
    if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(d.body);
    else {
      const el=document.getElementById('body-'+draft.id);el.focus();el.select();
      if(!document.execCommand('copy'))throw Error('선택된 본문을 Ctrl+C로 복사하세요.');
    }
    return true;
  }
  async function transfer() {
    if (pending) return;
    setPending(true);
    try {
      const result=await run(()=>api(path+'/save','POST',{from:account,to:(d.to||'').trim(),subject:d.subject,body:d.body,
        updatedAt:draft.updatedAt}),'웹메일 임시보관함에 저장했습니다.');
      if (result) setEdits({});
    } finally {setPending(false);}
  }

  return <section className="panel draft-card" id={'draft-'+draft.id} tabIndex={-1}>
    <div className="section-heading">
      <span className={'badge ' + (draft.status === 'sent' ? 'green' : draft.demo || draft.status === 'send_unknown' ? 'orange' : 'blue')}>
        {handed?'웹메일 발송 확인 대기':labels[draft.status] || (draft.demo ? '예시 템플릿' : '로컬 초안')}
      </span><button className="icon-btn" aria-label="초안 닫고 삭제" title="초안 닫고 삭제" disabled={pending || transferring || draft.status==='sending'}
        onClick={()=>run(()=>api(path,'DELETE'),'초안을 삭제했습니다.')}><X size={17}/></button>
    </div>
    <label className="field">받는 사람<input type="email" value={d.to || ''} placeholder="name@example.com" readOnly={locked || pending} onChange={e => field('to', e.target.value)} /></label>
    <label className="field">제목<input value={d.subject} readOnly={locked || pending} onChange={e => field('subject', e.target.value)} /></label>
    {!locked && draft.subjectSuggestions?.length>0 && <div className="subject-suggestions" role="group" aria-label="추천 제목">
      <small>추천 제목</small>{draft.subjectSuggestions.map(subject=><button key={subject} type="button"
        className="button" aria-pressed={d.subject===subject} disabled={pending} onClick={()=>field('subject',subject)}>{subject}</button>)}
    </div>}
    <textarea id={'body-'+draft.id} aria-label="초안 본문" value={d.body} readOnly={locked || pending} onChange={e => field('body', e.target.value)} />
    {canSend && /첨부/.test(d.body) && <p className="hint warning">첨부 파일이 필요하면 웹메일에서 파일을 추가하고 발송해 주세요.</p>}
    {draft.sendError && <p className="hint warning" role="status">{draft.sendError}</p>}
    <div className="inline">
      {!locked && <DraftLanguageSelect value="" onChange={translate} disabled={pending || !d.subject?.trim() || !d.body?.trim()}
        placeholder={translating?'번역 중…':'번역'}/>}
      {!locked && <button className="button" disabled={pending || !dirty} onClick={save}>수정 저장</button>}
      {canSend && !manual && <button className="button primary" disabled={pending || dirty || !account || !d.to?.trim() || !d.subject?.trim() || !d.body?.trim()} onClick={send}><Send size={14} />메일 발송</button>}
      {canSend && <button className={'button'+(manual?' primary':'')} disabled={pending || dirty || !account || !d.to?.trim() || !d.subject?.trim() || !d.body?.trim()} onClick={handoff}>{draft.threadId?'웹메일에서 회신':'웹메일에서 발송'}</button>}
      {!manual && (!locked || transferring) && <button className="button" disabled={pending || transferring || !account || !d.subject?.trim() || !d.body?.trim()} onClick={transfer}><FolderInput size={14}/>{transferring?'전달 중…':'임시저장으로 전달'}</button>}
      <button className="button" onClick={() => run(copyBody, '본문을 복사했습니다.')}><Copy size={14} />본문 복사</button>
      <a className="button" href={draft.remoteUrl || draft.sourceUrl || webmailUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} />{draft.remoteUrl?'웹메일 임시보관함 열기':'웹메일 열기'}</a>
    </div>
    {(handed || draft.status==='send_unknown') && <div>
      {handed && <p>{account} 계정으로 로그인해 {draft.threadId?'원본에서 답장을 선택하고':'메일쓰기를 열고'} 수신자·제목·본문을 확인한 뒤 발송하세요. <a href={destination} target="_blank" rel="noreferrer">웹메일 작성 화면 열기</a></p>}
      <p>보낸메일함에서 발송 원본(.eml)을 내려받아 초안과 대조하세요.</p>
      <div className="inline"><a className="button" href={links.sent} target="_blank" rel="noreferrer">보낸메일함 열기</a>
        <MailFile account={account} folder="sent" draftId={draft.id} run={run}/>
        {handed && <button className="text-btn" onClick={()=>{if(window.confirm('웹메일 보낸메일함에서 미발송을 확인했나요?'))run(()=>api(path+'/web-handoff','DELETE'));}}>미발송 확인 후 편집</button>}</div>
    </div>}
    {draft.status === 'sent' ? <p className="hint">{draft.sentFrom} · {new Date(draft.sentAt).toLocaleString('ko-KR')} 발송</p>
      : canSend && <p className="hint">{!account ? '설정에서 메일 계정으로 로그인해 주세요.' : dirty ? '수정한 내용을 저장하면 발송할 수 있습니다.' : '보내는 사람 · ' + account}</p>}
  </section>;
}
