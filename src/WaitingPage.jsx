import React,{useEffect,useState} from 'react';
import { Check, Clock, ExternalLink, RefreshCw, RotateCcw, Search } from 'lucide-react';
import SentMail from './SentMail.jsx';
import {MailFile,MailWebDialog} from './WebmailTools.jsx';
import {webmailLinks} from '../shared/webmail-links.js';

const statuses={waiting:'회신 대기',done:'완료'};
const notices={done:'완료 처리했습니다.',auto:'완료 처리를 해제했습니다.',dismissed:'회신 대기에서 삭제했습니다.'};

export default function WaitingPage({data,run,api,selected}) {
  const state=data.waitingSync,sender=data.mailAccounts.find(row=>row.send);
  const [web,setWeb]=useState(false);
  const links=sender && webmailLinks(sender.provider,sender.email,data.settings.webmailUrl);
  const [filter,setFilter]=useState('waiting'),[search,setSearch]=useState('');
  const [expanded,setExpanded]=useState(selected),[checked,setChecked]=useState([]),[saving,setSaving]=useState(false);
  const query=search.trim().toLowerCase();
  const [,setTime]=useState(0);
  const now=Date.now();
  const rows=data.sentItems.filter(m=>m.status===filter && (m.status!=='done' || m.expiresAt>now) &&
    (m.subject+' '+m.recipients.join(' ')).toLowerCase().includes(query));
  const nextExpiry=rows.reduce((next,m)=>Math.min(next,m.expiresAt ?? Infinity),Infinity);
  useEffect(()=>{
    if (!Number.isFinite(nextExpiry)) return;
    const timer=setTimeout(()=>setTime(Date.now()),Math.max(0,nextExpiry-Date.now()));
    return ()=>clearTimeout(timer);
  },[nextExpiry]);
  const selection=rows.filter(m=>checked.includes(m.id));
  async function update(ids,status) {
    setSaving(true);
    try {
      const result=await run(()=>status==='dismissed'?api('/waiting','DELETE',{ids}):api('/waiting','PATCH',{ids,status}),notices[status]);
      if(result) setChecked(current=>current.filter(id=>!ids.includes(id)));
    } finally {setSaving(false);}
  }
  const refresh=connect=>run(()=>api('/waiting/refresh','POST',{connect}));
  const allSelected=rows.length>0 && selection.length===rows.length;
  return <section className="mail-panel waiting-list">
    <div className="section-heading"><h2>보낸메일함 <span>{rows.length}</span></h2><div className="inline">
      {sender && <a className="button" href={links.sent} target="_blank" rel="noreferrer">웹메일 보낸메일함</a>}
      {sender && (state.sourceError || sender.access==='manual' || sender.access==='web' && !sender.webConnected) && <>
        <button className="button" onClick={()=>setWeb(true)}>웹메일로 연결</button><MailFile account={sender.email} folder="sent" run={run}/></>}
      {web && <MailWebDialog row={{email:sender.email,provider:sender.provider}} data={data} api={api} run={run} close={()=>setWeb(false)}/>}
      <button className="button" disabled={!data.sendAccount||state.running} onClick={()=>refresh(false)}>
        <RefreshCw size={14} className={state.running?'spin':''}/>{state.running?'분석 중':'회신 대기 분석'}</button>
    </div></div>
    <div className="filter-bar"><div className="tabs">{Object.entries(statuses).map(([key,label])=><button key={key} aria-pressed={filter===key}
      className={filter===key?'selected':''} onClick={()=>{setFilter(key);setChecked([]);setExpanded(null);}}>{label}</button>)}</div>
      <label className="search-box"><Search size={16}/><input aria-label="보낸 메일 검색" placeholder="제목, 수신자 검색" value={search}
        onChange={e=>{setSearch(e.target.value);setChecked([]);}}/></label></div>
    {rows.length>0 && <div className="sent-selection"><label><input type="checkbox" disabled={saving} checked={allSelected}
      ref={el=>{if(el) el.indeterminate=selection.length>0&&!allSelected;}}
      onChange={()=>setChecked(allSelected?[]:rows.map(m=>m.id))}/> 전체 선택</label>
      {selection.length>0 && <><small>{selection.length}건 선택</small>
        <button className="button" disabled={saving} onClick={()=>update(selection.map(m=>m.id),filter==='done'?'auto':'done')}>{filter==='done'?'선택 완료 해제':'선택 완료'}</button>
        {selection.every(m=>m.status==='waiting') && <button className="button" disabled={saving} onClick={()=>update(selection.map(m=>m.id),'dismissed')}>선택 삭제 ({selection.length})</button>}
      </>}</div>}
    <div className="mail-list">{rows.map(m=>{
      const open=expanded===m.id,recipient=m.recipients.join(', ') || '수신자 미상';
      return <article key={m.id} id={'waiting-'+m.id} tabIndex={-1} className={'mail-row sent-row'+(open?' selected':'')}>
        <input className="sent-check" type="checkbox" aria-label={m.subject} checked={checked.includes(m.id)} disabled={saving}
          onChange={()=>setChecked(ids=>ids.includes(m.id)?ids.filter(id=>id!==m.id):[...ids,m.id])}/>
        <button className="mail-main" aria-expanded={open} onClick={()=>setExpanded(open?null:m.id)}>
          <span className="avatar">{recipient[0].toUpperCase()}</span><div className="mail-copy">
            <div className="sender-line"><b>{recipient}</b><small>To</small><time>{new Date(m.sentAt).toLocaleString('ko-KR')}</time></div>
            <h3>{m.subject}</h3><p>{m.preview}</p><div className="mail-tags">
              <span className={'badge '+(m.status==='done'?'green':m.status==='waiting'?'blue':'')}>{statuses[m.status]}</span>
              {m.status==='waiting' && <span className="due"><Clock size={12}/>{m.due || '기한 미정'}</span>}
            </div></div></button>
        <div className="row-actions">
          {m.status==='done'
            ? <button title="완료 해제" aria-label={m.subject+' 완료 해제'} disabled={saving} onClick={()=>update([m.id],'auto')}><RotateCcw size={16}/></button>
            : <button title="완료 처리" aria-label={m.subject+' 완료 처리'} disabled={saving} onClick={()=>update([m.id],'done')}><Check size={16}/></button>}
        </div>
        {open && <div className="sent-detail">{m.summary && <p>{m.summary}</p>}{m.quote && <blockquote>{m.quote}</blockquote>}
          {m.status==='waiting' && <label>확인 예정일 <input type="date" value={m.followUp||''} onChange={e=>run(()=>api('/waiting/'+m.id,'PATCH',{followUp:e.target.value}))}/></label>}
          {m.sourceUrl?<a className="button" href={m.sourceUrl} target="_blank" rel="noreferrer">보낸 메일 열기 <ExternalLink size={13}/></a>:<SentMail id={m.id} api={api}/>}
        </div>}
      </article>;
    })}</div>
    {!rows.length && <p className="sent-empty">{query?'검색 결과가 없습니다.':filter==='waiting'?'현재 분석된 회신 대기 항목이 없습니다.':'최근 24시간 동안 완료 처리한 메일이 없습니다.'}</p>}
    <div className="list-footer">{filter==='done'?'완료 처리 후 24시간 동안 표시합니다.':'발송 메일 '+state.analyzed+'건 분석'}{state.lastAt && ' · '+state.method+' 동기화 '+new Date(state.lastAt).toLocaleString('ko-KR')}</div>
    {state.sourceError && <p className="warning" role="status">보낸메일함 · {state.sourceError}</p>}
    {state.error && <p className="warning" role="alert">{state.error}</p>}
  </section>;
}
