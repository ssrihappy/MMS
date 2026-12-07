import React, { useState } from 'react';
import {draftBodyWithOriginal} from '../shared/draft-reply.js';
import DraftLanguageSelect from './DraftLanguageSelect.jsx';
import { X, Copy, ExternalLink, FolderInput } from 'lucide-react';

const labels = { sent:'발송 완료', sending:'발송 중', send_unknown:'발송 여부 확인 필요', saved:'웹메일 임시저장됨',
  preparing_transfer:'웹메일 연결 중',saving_remote:'웹메일 임시저장 중',save_unknown:'임시저장 확인 필요' };

export default function DraftEditor({ draft, run, api, account, webmailUrl }) {
  const [edits, setEdits] = useState({});
  const [pending, setPending] = useState(false);
  const [translating, setTranslating] = useState(false);
  const transferring=['preparing_transfer','saving_remote'].includes(draft.status);
  const canSend = !transferring && !['sent','sending','send_unknown','save_unknown'].includes(draft.status);
  const locked = !canSend || draft.status==='saved';
  const d = locked ? draft : { ...draft, ...edits };
  const dirty = ['to', 'cc', 'subject', 'body', 'includeOriginal'].some(key => d[key] !== draft[key]);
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
      const saved = await run(() => api(path, 'PUT', {to:d.to, cc:d.cc, subject:d.subject, body:d.body, includeOriginal:d.includeOriginal}), '초안을 저장했습니다.');
      if (saved) setEdits({});
    } finally { setPending(false); }
  }
  async function copyBody() {
    const body=draftBodyWithOriginal(d);
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(body);
    else {
      const field=document.createElement('textarea');
      field.value=body;document.body.append(field);
      try {
        field.select();
        if (!document.execCommand('copy')) throw Error('본문을 복사하지 못했습니다.');
      } finally {field.remove();}
    }
    return true;
  }
  async function transfer() {
    if (pending) return;
    setPending(true);
    try {
      const result=await run(()=>api(path+'/save','POST',{from:account,to:(d.to||'').trim(),cc:d.cc,subject:d.subject,body:d.body,includeOriginal:d.includeOriginal,
        updatedAt:draft.updatedAt}),'웹메일 임시보관함에 저장했습니다.');
      if (result) setEdits({});
    } finally {setPending(false);}
  }

  return <section className="panel draft-card" id={'draft-'+draft.id} tabIndex={-1}>
    <div className="section-heading">
      <span className={'badge ' + (draft.status === 'sent' ? 'green' : draft.demo || draft.status === 'send_unknown' ? 'orange' : 'blue')}>
        {labels[draft.status] || (draft.demo ? '예시 템플릿' : '로컬 초안')}
      </span><button className="icon-btn" aria-label="초안 닫고 삭제" title="초안 닫고 삭제" disabled={pending || transferring || draft.status==='sending'}
        onClick={()=>run(()=>api(path,'DELETE'),'초안을 삭제했습니다.')}><X size={17}/></button>
    </div>
    <label className="field">받는 사람<input type="email" multiple value={d.to || ''} placeholder="name@example.com" readOnly={locked || pending} onChange={e => field('to', e.target.value)} /></label>
    {(d.threadId || d.cc) && <label className="field">참조<input type="email" multiple value={d.cc || ''} placeholder="여러 주소는 쉼표로 구분" readOnly={locked || pending} onChange={e=>field('cc',e.target.value)}/></label>}
    <label className="field">제목<input value={d.subject} readOnly={locked || pending} onChange={e => field('subject', e.target.value)} /></label>
    {!locked && draft.subjectSuggestions?.length>0 && <div className="subject-suggestions" role="group" aria-label="추천 제목">
      <small>추천 제목</small>{draft.subjectSuggestions.map(subject=><button key={subject} type="button"
        className="button" aria-pressed={d.subject===subject} disabled={pending} onClick={()=>field('subject',subject)}>{subject}</button>)}
    </div>}
    <textarea id={'draft-body-'+draft.id} aria-label="초안 본문" value={d.body} readOnly={locked || pending} onChange={e => field('body', e.target.value)} />
    {d.originalQuote && <div className="draft-original">
      <label><input type="checkbox" checked={d.includeOriginal!==false} disabled={locked || pending}
        onChange={e=>field('includeOriginal',e.target.checked)}/> 회신에 원본 메일 포함</label>
      <details><summary>원본 메일 보기</summary><div className="prewrap">{d.originalQuote}</div></details>
    </div>}
    {canSend && /첨부/.test(d.body) && <p className="hint warning">첨부 파일이 필요하면 웹메일에서 파일을 추가하고 발송해 주세요.</p>}
    {draft.sendError && <p className="hint warning" role="status">{draft.sendError}</p>}
    <div className="inline">
      {!locked && <DraftLanguageSelect value="" onChange={translate} disabled={pending || !d.subject?.trim() || !d.body?.trim()}
        placeholder={translating?'번역 중…':'번역'}/>}
      {!locked && <button className="button" disabled={pending || !dirty} onClick={save}>수정 저장</button>}
      {(!locked || transferring) && <button className="button primary" disabled={pending || transferring || !account || !d.subject?.trim() || !d.body?.trim()} onClick={transfer}><FolderInput size={14}/>{transferring?'전달 중…':'임시저장으로 전달'}</button>}
      <button className="button" onClick={() => run(copyBody,'본문을 복사했습니다.')}><Copy size={14} />본문 복사</button>
      <a className={draft.remoteUrl?'button primary':'button'} href={draft.remoteUrl || webmailUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} />{draft.remoteUrl?'웹메일에서 보내기':'웹메일 열기'}</a>
    </div>
    {draft.status === 'sent' ? <p className="hint">{draft.sentFrom} · {new Date(draft.sentAt).toLocaleString('ko-KR')} 발송</p>
      : canSend && <p className="hint">{!account ? '설정에서 메일 계정으로 로그인해 주세요.' : draft.remoteUrl ? '웹메일 임시보관함에서 초안을 열고 보내기를 누르세요.' : '웹메일에 초안을 전달한 뒤 보내기를 누르세요. 보내는 계정 · ' + account}</p>}
  </section>;
}
