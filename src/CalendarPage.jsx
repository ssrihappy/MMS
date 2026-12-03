import React, { useEffect,useRef,useState } from 'react';
import { ChevronLeft,ChevronRight,Plus,PenLine,Trash2,ExternalLink } from 'lucide-react';
import ScheduleDialog from './ScheduleDialog.jsx';
import { dateKey,todoSchedule,replyDates } from '../shared/schedule.js';

const names={task:'할 일',meeting:'미팅',reply:'회신 대기'};
const days=['일','월','화','수','목','금','토'];

function useToday() {
  const [today,setToday]=useState(()=>dateKey(new Date()));
  useEffect(()=>{
    let timer;
    function update() {
      const now=new Date();
      setToday(dateKey(now));
      const midnight=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);
      clearTimeout(timer);
      timer=setTimeout(update,midnight-now+25);
    }
    update();
    window.addEventListener('focus',update);
    document.addEventListener('visibilitychange',update);
    return ()=>{clearTimeout(timer);window.removeEventListener('focus',update);document.removeEventListener('visibilitychange',update);};
  },[]);
  return today;
}

function todoEntry(t) {
  const path='/todos/'+encodeURIComponent(t.id);
  const origin=t.threadId?'/api/threads/'+encodeURIComponent(t.threadId)+'/open':
    t.sentId?'/api/sent/'+encodeURIComponent(t.sentId)+'/open':
    t.calendarUrl || (t.originalText?'/api/calendar'+path+'/original':null);
  return {...todoSchedule(t),key:'todo:'+t.id,text:t.text,title:t.text,description:t.description,
    editPath:path,deletePath:'/calendar'+path,origin,allowUrl:!t.threadId&&!t.sentId,calendarUrl:t.calendarUrl};
}

function replyEntries(mail) {
  const result=[];
  for (const {slot,edit,date,title} of replyDates(mail)) {
    const id=encodeURIComponent(mail.id),path='/calendar/replies/'+id+'/'+slot;
    result.push({key:'reply:'+id+':'+slot,kind:'reply',title,text:date?(slot==='due'?'회신 기한 · ':'확인 예정 · ')+title:title,
      date,time:edit.time || '',description:edit.description ?? mail.summary,editPath:path,deletePath:path,origin:'/api/sent/'+id+'/open'});
  }
  return result;
}

export default function CalendarPage({todos,waiting,api,reload,run,initialDate}) {
  const today=useToday();
  const [cursor,setCursor]=useState(initialDate || null);
  const currentMonth=today.slice(0,7), previousMonth=useRef(currentMonth);
  useEffect(()=>{
    const previous=previousMonth.current;
    if (previous!==currentMonth) setCursor(value=>value?.startsWith(previous)?null:value);
    previousMonth.current=currentMonth;
  },[currentMonth]);
  const [filter,setFilter]=useState('');
  const [active,setActive]=useState(null),[editor,setEditor]=useState(null),[removing,setRemoving]=useState(false);
  const agendaPanel=useRef(null);
  const selected=cursor || today;
  const day=new Date(selected+'T12:00:00'), year=day.getFullYear(), month=day.getMonth();
  const first=new Date(year,month,1).getDay(), count=new Date(year,month+1,0).getDate();
  const items=[
    ...todos.filter(t=>t.status==='open' && !t.calendarHidden).map(todoEntry),
    ...waiting.flatMap(replyEntries)
  ].filter(e=>!filter || e.kind===filter).sort((a,b)=>(a.time||'').localeCompare(b.time||'') || a.text.localeCompare(b.text,'ko'));
  const byDate=new Map();
  for (const item of items) {
    const key=item.date || '';
    if (!byDate.has(key)) byDate.set(key,[]);
    byDate.get(key).push(item);
  }
  async function remove(e) {
    if (removing || !window.confirm('캘린더에서 “'+e.title+'” 일정을 삭제할까요?')) return;
    setRemoving(true);
    try {if (await run(()=>api(e.deletePath,'DELETE'),'캘린더에서 일정을 삭제했습니다.')) setActive(null);}
    finally {setRemoving(false);}
  }
  function agenda(entries) {
    return entries.map(e=>{
      const label=<><span className={'schedule-type '+e.kind}>{names[e.kind]}</span><span>{e.time && <b>{e.time} </b>}{e.text}</span></>;
      return <div className="agenda-row" key={e.key}>
        {e.description?<button className="agenda-item" aria-expanded={active===e.key} onClick={()=>setActive(active===e.key?null:e.key)}>{label}</button>:
          <div className="agenda-item">{label}</div>}
        <div className="agenda-actions" role="group" aria-label={e.title+' 일정 관리'}><button className="button" disabled={removing} onClick={()=>setEditor({event:e})}><PenLine size={14}/>수정</button>
        <button className="button" disabled={removing} onClick={()=>remove(e)}><Trash2 size={14}/>삭제</button>
        {e.origin?<a className="button" href={e.origin} target="_blank" rel="noreferrer"><ExternalLink size={14}/>원문 링크</a>:
          <button className="button" disabled title="연결된 원문이 없습니다."><ExternalLink size={14}/>원문 링크</button>}</div>
        {e.description && active===e.key && <p className="agenda-description prewrap">{e.description}</p>}
      </div>;
    });
  }
  function changeMonth(offset) { setCursor(dateKey(new Date(year,month+offset,1))); }
  const undated=byDate.get('') || [];
  return <section className="panel calendar-panel">
    <div className="section-heading"><h2 aria-live="polite">{year}년 {month+1}월</h2><div className="inline">
      <button className="button primary" onClick={()=>setEditor({})}><Plus size={15}/>일정 추가</button>
      <button className="icon-btn" aria-label="이전 달" onClick={()=>changeMonth(-1)}><ChevronLeft size={17}/></button>
      <button className="button" onClick={()=>setCursor(null)}>오늘</button>
      <button className="icon-btn" aria-label="다음 달" onClick={()=>changeMonth(1)}><ChevronRight size={17}/></button>
    </div></div>
    <div className="tabs calendar-filters">{['',...Object.keys(names)].map(k=><button key={k} aria-pressed={filter===k}
      className={filter===k?'selected':''} onClick={()=>setFilter(k)}>{names[k] || '전체'}</button>)}</div>
    <div className="calendar-month">
      {days.map(d=><span key={d} className="weekday">{d}</span>)}
      {Array.from({length:Math.ceil((first+count)/7)*7},(_,i)=>{
        const n=i-first+1;
        if (n<1 || n>count) return <span className="day-blank" key={i}/>;
        const key=dateKey(new Date(year,month,n)), entries=byDate.get(key)||[];
        return <div key={i} className={'calendar-day'+(key===selected?' selected':'')} aria-current={key===today?'date':undefined}>
          <button className="day-pick" aria-label={key+' 일정 '+entries.length+'건'} aria-pressed={key===selected}
            onClick={()=>{setCursor(key);setActive(null);}}><b>{n}</b></button>
          {entries.slice(0,2).map(e=><button key={e.key} className={'day-event '+e.kind} title={e.text} aria-expanded={key===selected && active===e.key}
            onClick={()=>{setCursor(key);setActive(e.key);agendaPanel.current?.focus();}}>{e.time} {e.text}</button>)}
          {entries.length>2 && <small>+{entries.length-2}건</small>}
        </div>;
      })}
    </div>
    <div className="calendar-agenda" ref={agendaPanel} tabIndex={-1}><h3>{month+1}월 {day.getDate()}일 ({days[day.getDay()]})</h3>
      {byDate.has(selected)?agenda(byDate.get(selected)):<p>등록된 일정이 없습니다.</p>}
      <details><summary>날짜 미정 · {undated.length}건</summary>{agenda(undated)}</details>
    </div>
    {editor && <ScheduleDialog event={editor.event} initialDate={selected} api={api} onClose={()=>setEditor(null)}
      onSaved={async saved=>{await reload();setEditor(null);setCursor(saved.due);setFilter('');setActive(editor.event?.key || (saved.id?'todo:'+saved.id:null));}}/>}
  </section>;
}
