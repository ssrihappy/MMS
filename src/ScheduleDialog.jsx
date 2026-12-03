import React,{useEffect,useRef,useState} from 'react';
import { Clock,Sparkles,X } from 'lucide-react';

export default function ScheduleDialog({thread,event,initialDate='',api,onClose,onSaved}) {
  const dialog=useRef(null);
  const [title,setTitle]=useState(event?.title ?? thread?.subject ?? ''),[date,setDate]=useState(event?.date || initialDate),[time,setTime]=useState(event?.time || '');
  const [kind,setKind]=useState(event?.kind || 'meeting'),[pending,setPending]=useState(''),[error,setError]=useState('');
  const [prompt,setPrompt]=useState(''),[description,setDescription]=useState(event?.description || ''),[url,setUrl]=useState(event?.calendarUrl || '');
  const standalone=!thread && (!event || event.allowUrl);
  const dialogTitle=event?'일정 수정':thread?'메일 일정 등록':'일정 추가';
  useEffect(()=>{dialog.current.showModal();},[]);
  async function save(mode) {
    if (pending) return;
    setPending(mode);setError('');
    try {
      const path=event?.editPath || (thread?'/threads/'+encodeURIComponent(thread.id)+'/schedule':'/calendar/events');
      const fields={mode,text:title,due:date,time,kind,description,...(standalone?{calendarUrl:url}:{})};
      const saved=await api(path,event?'PATCH':'POST',mode==='ai'?{mode,prompt,selectedDate:initialDate}:fields);
      await onSaved({...saved,due:saved.due || date});
    } catch(e) {setError(e.message);} finally {setPending('');}
  }
  return <dialog ref={dialog} className="entry-dialog mail-schedule-dialog" aria-label={dialogTitle}
    onCancel={e=>{e.preventDefault();if(!pending)onClose();}}>
    <header><h2><Clock size={18}/> {dialogTitle}</h2><button className="icon-btn" aria-label="닫기" disabled={!!pending} onClick={onClose}><X size={18}/></button></header>
    {thread && <p>{thread.subject}</p>}
    {!event && <>{!thread && <label className="field">줄글로 일정 입력<textarea rows={3} maxLength={5000} value={prompt} onChange={e=>setPrompt(e.target.value)}
      placeholder="예: 다음 주 화요일 오후 3시에 영업팀과 견적 검토 회의"/><small>날짜를 생략하면 선택한 날짜({initialDate})에 등록합니다.</small></label>}
      <button className="button" disabled={!!pending || (!thread && !prompt.trim())} onClick={()=>save('ai')}><Sparkles size={15}/>{pending==='ai'?'일정 확인 중…':'AI 일정 자동등록'}</button></>}
    <form onSubmit={e=>{e.preventDefault();save('manual');}}>
      <label className="field">일정 제목<input required maxLength={1000} value={title} onChange={e=>setTitle(e.target.value)}/></label>
      <div className="form-grid"><label className="field">날짜<input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label>
        <label className="field">시간 (선택)<input type="time" value={time} onChange={e=>setTime(e.target.value)}/></label></div>
      {kind!=='reply' && <label className="field">일정 종류<select value={kind} onChange={e=>setKind(e.target.value)}><option value="meeting">미팅</option><option value="task">할 일</option></select></label>}
      <label className="field">메모<textarea rows={2} maxLength={5000} value={description} onChange={e=>setDescription(e.target.value)}/></label>
      {standalone && <label className="field">원문 링크 (선택)<input type="url" value={url} maxLength={2048} onChange={e=>setUrl(e.target.value)} placeholder="https://"/></label>}
      {error && <p className="warning" role="alert">{error}</p>}
      <div className="inline"><button type="submit" className="button primary" disabled={!!pending}>{pending?'처리 중…':event?'수정 저장':'수동 일정 등록'}</button></div>
    </form>
  </dialog>;
}
