import React, { useEffect, useState } from 'react';
import { periods, todoPeriod } from '../shared/todos.js';
import { todoSchedule } from '../shared/schedule.js';
import { GripVertical, Link } from 'lucide-react';
import SentMail from './SentMail.jsx';

const holdMs = 5000;
const fadeMs = 650;

export default function MailTodoList({ todos, run, api, setSelected, analysis, suggestions }) {
  const [dragging,setDragging]=useState(null), [over,setOver]=useState(null);
  const [tick, setTick] = useState(0);
  const [pending, setPending] = useState({});
  async function toggle(todo, checked) {
    const completeThread = checked && todo.source !== 'ai' && todo.threadId ? window.confirm('연결된 메일도 완료로 표시할까요?') : false;
    const status = checked ? 'done' : 'open';
    setPending(current => ({...current, [todo.id]:{status, completedAt:checked ? new Date().toISOString() : null}}));
    try { await run(() => api('/todos/' + todo.id, 'PATCH', {status,completeThread})); }
    finally {
      setPending(current => { const next = {...current}; delete next[todo.id]; return next; });
    }
  }
  const now = Date.now();
  const rows = [];
  let nextChange = Infinity;
  for (const saved of todos) {
    const todo = pending[saved.id] ? {...saved, ...pending[saved.id]} : saved;
    if (!['open','done'].includes(todo.status)) continue;
    let fading = false;
    if (todo.status === 'done') {
      const start = Date.parse(todo.completedAt) + holdMs;
      if (!Number.isFinite(start) || now >= start + fadeMs) continue;
      fading = now >= start;
      nextChange = Math.min(nextChange, fading ? start + fadeMs : start);
    }
    rows.push({todo, fading});
  }

  useEffect(() => {
    if (!Number.isFinite(nextChange)) return;
    const timer = setTimeout(() => setTick(tick + 1), Math.max(0, nextChange - Date.now()));
    return () => clearTimeout(timer);
  }, [nextChange, tick]);

  function move(id,section) {
    setDragging(null);setOver(null);
    const todo=todos.find(t=>t.id===id);
    if(todo && todoPeriod(todo.section)!==section)run(()=>api('/todos/'+id,'PATCH',{section}));
  }
  return <div className="todo-periods">
    {analysis?.error && <p role="status" className="warning">자동 분석 대기 · {analysis.error}</p>}
    {analysis?.warning && <p role="status" className="warning">{analysis.warning}</p>}
    {suggestions}
    {periods.map(section=>{
      const items=rows.filter(({todo})=>todoPeriod(todo.section)===section);
      return <section key={section} aria-label={section} className={'todo-group period-zone'+(over===section?' drag-over':'')}
        onDragOver={e=>{if(dragging){e.preventDefault();e.dataTransfer.dropEffect='move';setOver(section);}}}
        onDrop={e=>{e.preventDefault();if(dragging)move(dragging,section);}}>
        <h3>{section} <small>{items.length}</small></h3>
        {!items.length&&<p className="todo-empty">이곳으로 할 일 이동</p>}
        {items.map(({todo,fading})=><div key={todo.id} id={'todo-'+todo.id} tabIndex={-1} draggable={!pending[todo.id]}
          onDragStart={e=>{e.dataTransfer.setData('text/plain',todo.id);e.dataTransfer.effectAllowed='move';setDragging(todo.id);}}
          onDragEnd={()=>{setDragging(null);setOver(null);}}
          className={'todo-line mail-todo'+(todo.status==='done'?' completed':'')+(fading?' fading':'')}
          style={{transitionDuration:fadeMs+'ms'}}>
          <input type="checkbox" aria-label={todo.text} checked={todo.status==='done'} disabled={!!pending[todo.id]} onChange={e=>toggle(todo,e.target.checked)}/>
          <span>{todo.text}{todo.receivedAt&&<small className="todo-mail-date">{new Date(todo.receivedAt).toLocaleString('ko-KR')} {todo.sentId?'발송':'수신'}</small>}</span>
          {todo.sentId&&<SentMail id={todo.sentId} api={api}/>}
          {todo.tag&&<small>{todo.tag}</small>}
          {todo.threadId&&<button className="icon-btn" aria-label="출처 메일 보기" onClick={()=>setSelected(todo.threadId)}><Link size={14}/></button>}
          <TodoSchedule todo={todo} save={changes=>run(()=>api('/todos/'+todo.id,'PATCH',changes))}/>
          <label className="move-period"><select aria-label={todo.text+' 기간 변경'} value={section} onChange={e=>move(todo.id,e.target.value)}>{periods.map(p=><option key={p}>{p}</option>)}</select>
          </label><span className="period-handle" title="드래그로 기간 이동"><GripVertical size={17}/></span>
        </div>)}
      </section>;
    })}
  </div>;
}

function TodoSchedule({todo,save}) {
  const schedule=todoSchedule(todo);
  return <details className="todo-schedule"><summary>{schedule.date || '일정 설정'}</summary>
    <div className="schedule-fields">
      <select aria-label={todo.text+' 일정 종류'} value={schedule.kind} onChange={e=>save({kind:e.target.value})}>
        <option value="task">할 일</option><option value="meeting">미팅</option>
      </select>
      <input type="date" aria-label={todo.text+' 일정 날짜'} value={schedule.date} onChange={e=>save({due:e.target.value})}/>
      <input type="time" aria-label={todo.text+' 일정 시간'} value={schedule.time} onChange={e=>save({time:e.target.value})}/>
    </div>
  </details>;
}
