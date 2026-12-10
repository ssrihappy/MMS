import HomePage from './HomePage.jsx';
import NotesPage from './NotesPage.jsx';
import CalendarPage from './CalendarPage.jsx';
import ScheduleDialog from './ScheduleDialog.jsx';
import WaitingPage from './WaitingPage.jsx';
import MailOriginal from './MailOriginal.jsx';
import EntryDialog from './EntryDialog.jsx';
import { periods } from '../shared/todos.js';
import { checklistTodos, needsReply } from '../shared/briefing.js';
import MailTodoList from './MailTodoList.jsx';
import DraftEditor from './DraftEditor.jsx';
import DraftLanguageSelect from './DraftLanguageSelect.jsx';
import { observeInbox } from './mail-notifications.js';
import SettingsPage from './SettingsPage.jsx';
import React,{useState,useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {Mail,LayoutDashboard,CheckSquare,Clock,FileText,PenLine,Settings,Search,ChevronRight,ArrowUpRight,Plus,Check,X,RefreshCw,Download,Sparkles,ArrowLeft,ArrowRight,Archive,Trash2,Inbox,Send,Link,ShieldCheck,CalendarDays,MoreHorizontal,ChevronDown,Command,NotebookPen} from 'lucide-react';
import './style.css';
async function api(path,method='GET',body,signal){const r=await fetch('/api'+path,{method,signal,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw Error(data.error);return data;}
const nav=[['today','오늘의 브리핑',LayoutDashboard],['todos','할 일',CheckSquare],['calendar','캘린더',CalendarDays],['drafts','초안 작성',PenLine],['waiting','보낸메일함',Send],['repository','리포지토리',Archive],['notes','메모장',NotebookPen]];
const labels={home:'MMS 홈', ...Object.fromEntries(nav.map(n=>n.slice(0,2)))};
const briefingTabs=['회신 필요','참고','완료','보류'];
const repositoryTabs=['전체','회신 필요','작업 요청','참고'];
function Badge({children,color=''}){return <span className={'badge '+color}>{children}</span>}
function App(){
 const [data,setData]=useState(null),[page,setPage]=useState(['settings','home',...nav.map(([id])=>id)].includes(new URLSearchParams(location.search).get('view'))?new URLSearchParams(location.search).get('view'):'today'),[filter,setFilter]=useState(page==='repository'?repositoryTabs[0]:briefingTabs[0]),[search,setSearch]=useState(''),[selected,setSelected]=useState(new URLSearchParams(location.search).get('thread')),[toast,setToast]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[compose,setCompose]=useState(null);
 const [rename,setRename]=useState(null);
 const [scheduleMail,setScheduleMail]=useState(null);
 const linkedThread=useRef(new URLSearchParams(location.search).get('thread'));
 useEffect(()=>{
   if (!data || !linkedThread.current) return;
   const id=linkedThread.current;
   linkedThread.current=null;
   if (page==='today' && selected===id && data.threads.some(t=>t.id===id && t.savedAt)) {
     setPage('repository');setFilter('전체');
     const url=new URL(location.href);url.searchParams.set('view','repository');history.replaceState(null,'',url);
   }
 },[data,page,selected]);
 const reload=()=>api('/state').then(setData).catch(e=>setError(e.message));
 const arrivals=useRef(new Map());
 useEffect(()=>{
   if (data) observeInbox(arrivals.current,data).catch(e=>setError(e.message));
 },[data]);
 useEffect(()=>{
   reload();
   const events=new EventSource('/api/events');
   events.onopen=reload;
   events.onmessage=reload;
   return ()=>events.close();
 },[]);
 useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),4500);return()=>clearTimeout(t);}},[toast]);
 async function run(fn,message){setBusy(true);setError('');try{const result=await fn();await reload();if(message)setToast(message);return result;}catch(e){setError(e.message);}finally{setBusy(false);}}
 const detailHeading=useRef(null);
 useEffect(()=>{detailHeading.current?.focus();},[selected,!!data]);
 function go(p){
   setPage(p);setSearch('');setFilter(p==='repository'?repositoryTabs[0]:briefingTabs[0]);setSelected(null);
   const url=new URL(location.href);url.searchParams.delete('thread');url.searchParams.set('view',p);
   history.replaceState(null,'',url);
 }
 function openItem(page,id){go(page);setSelected(id);}
 useEffect(()=>{
   const prefix={todos:'todo',waiting:'waiting',drafts:'draft'}[page];
   if (prefix && selected) {
     const element=document.getElementById(prefix+'-'+selected);
     element?.scrollIntoView({block:'center'});element?.focus({preventScroll:true});
   }
 },[page,selected]);
 function briefingFilter(category){
   setSelected(null);setSearch('');setFilter(category);
   document.getElementById('mail-list')?.scrollIntoView({behavior:'smooth'});
 }
 async function saveMail(thread){
   const result=await run(()=>api('/threads/'+encodeURIComponent(thread.id)+'/repository','PUT'));
   if(result){setSelected(id=>id===thread.id?null:id);setToast(result.warning||'리포지토리에 보관했습니다.');}
 }
 async function removeSavedMail(thread){
   const result=await run(()=>api('/threads/'+encodeURIComponent(thread.id)+'/repository','DELETE'),'리포지토리에서 삭제했습니다.');
   if(result)setSelected(id=>id===thread.id?null:id);
 }
 if(!data)return <div className="loading"><Mail size={36}/><h2>MMS</h2><p>{error||'메일 비서를 준비하고 있습니다.'}</p>{error&&<button onClick={reload}>다시 시도</button>}</div>;
 const repository=page==='repository';
 const inbox=data.threads.filter(t=>!t.savedAt), archived=data.threads.filter(t=>t.savedAt);
 const visibleThreads=repository?archived:inbox;
 const active=inbox.filter(t=>t.state==='open'),waiting=data.waiting,done=inbox.filter(t=>t.state==='done');
 const replies=active.filter(needsReply).length;
 const todos=checklistTodos(data.todos,data.threads),suggestions=todos.filter(t=>t.status==='suggested');
 const thread=visibleThreads.find(t=>t.id===selected);
 const counts={today:active.length,repository:archived.length,todos:todos.filter(t=>t.status==='open').length,waiting:waiting.length,drafts:data.drafts.length};
 const list=visibleThreads.filter(t=>(repository || (filter==='완료'?t.state==='done':filter==='보류'?t.state==='on_hold':t.state!=='done'&&t.state!=='on_hold'))&&(filter==='전체'||['완료','보류'].includes(filter)||t.category===filter)&&`${t.subject} ${t.sender} ${t.body}`.toLowerCase().includes(search.toLowerCase()));
 if(repository)list.sort((a,b)=>b.savedAt.localeCompare(a.savedAt));
 const patchThread=(t,body,msg)=>run(()=>api('/threads/'+t.id,'PATCH',body),msg);
 async function moveHeldMail(thread) {
   const restore=thread.state==='on_hold';
   const body=restore?{state:'open', category:'회신 필요'}:{state:'on_hold'};
   if(await patchThread(thread,body,restore?'회신 필요로 옮겼습니다.':'보류로 옮겼습니다.')) {
     setSelected(id=>id===thread.id?null:id);
   }
 }
 const addTodo=t=>run(()=>api('/todos','POST',{text:t.subject,threadId:t.id,tag:t.tag,section:'오늘'}),'할 일에 추가했습니다.');
 async function analyzeTodos(){
   const result=await run(()=>api('/todos/analyze','POST'));
   if(!result)return;
   setToast(result.processed ? ('메일 '+result.processed+'건 분석 · 할 일 '+result.added+'개 추가') : '새로 분석할 메일이 없습니다.');
   go('todos');
 }
 return <div className="shell">
  <aside className="sidebar"><a className="brand" href="?view=home" aria-label="MMS 홈" aria-current={page==='home'?'page':undefined} onClick={e=>{if(!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey){e.preventDefault();go('home')}}}><span className="brandmark"><Mail size={23}/></span><span>MMS<small>My Mail Secretary</small></span></a><button disabled={!!data.mailAccounts.length && !data.sendAccount} title={data.mailAccounts.length && !data.sendAccount?'설정에서 발신 계정을 선택해 주세요.':undefined} className="compose-btn" onClick={()=>setCompose({})}><Plus size={18}/>새 초안 작성</button><div className="nav-caption">워크스페이스</div><nav>{nav.map(([id,label,Icon])=><button key={id} aria-label={label} title={label} className={page===id?'nav-item active':'nav-item'} onClick={()=>go(id)}><Icon size={18}/><span>{label}</span>{counts[id]>0&&<small>{counts[id]}</small>}</button>)}</nav><div className="sidebar-bottom"><div className="local-status"><span className="status-dot"/><b>나만의 로컬 워크스페이스</b><p>{data.mailAccounts.length>1?'메일 계정 '+data.mailAccounts.length+'개':data.mailAccounts[0]?.email || '메일 계정 미연결'}</p></div><button className={'nav-item '+(page==='settings'?'active':'')} onClick={()=>go('settings')}><Settings size={18}/>설정 및 연결</button><button type="button" aria-label="계정 이름 변경" onClick={()=>setRename(data.settings.name)} className="profile"><span className="avatar blue">{data.settings.name[0]}</span><div><b>{data.settings.name}</b><small>개인 워크스페이스</small></div><PenLine size={16}/></button></div></aside>
  <div className="workspace"><header className="topbar"><div className="breadcrumb">워크스페이스<ChevronRight size={14}/><strong>{labels[page]||'설정 및 연결'}</strong></div><div className="top-actions"><span className="local-chip"><span className="status-dot"/>로컬 저장</span><span className="avatar tiny">{data.settings.name[0]}</span></div></header>
  <main>{page==='home'?<HomePage go={go}/>:<div className="page-heading"><div><div className="date-line">{new Date().toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'long'})}</div><h1>{page==='today'?`${data.settings.name}님, ${replies ? `회신할 메일이 ${replies}건 있어요.` : '고생하셨어요!'}`:labels[page]||'설정 및 연결'}</h1><p hidden={page==='today'}>{page==='today'?null:repository?'장기보관한 메일을 다시 열어 본문과 첨부파일을 확인하세요.':page==='todos'?'메일에서 시작된 일을 나만의 체크리스트로 관리하세요.':page==='calendar'?'날짜별 할 일, 미팅, 회신 기한을 확인하세요.':page==='waiting'?'보낸 메일에서 요청한 내용과 받은 답장을 함께 확인합니다.':page==='drafts'?'저장한 초안의 받는 사람과 내용을 확인하고 메일을 발송하세요.':page==='notes'?'생각과 업무 맥락을 Markdown으로 기록하세요.':'메일과 AI를 연결하고 나에게 맞는 업무 환경을 설정하세요.'}</p></div>{page==='today'&&<button className="button" disabled={busy||data.sync.running} onClick={()=>data.mailAccounts.some(a=>a.receive && a.connected)?run(()=>api('/mail/sync','POST'),'메일 동기화가 완료되었습니다.'):go('settings')}><RefreshCw size={15} className={data.sync.running?'spin':''}/>{data.sync.running?'동기화 중':data.mailAccounts.some(a=>a.receive && a.connected)?'메일 동기화':'수신 계정 설정'}</button>}</div>}
  {error&&<div role="alert" className="error-banner">{error}<button aria-label="오류 닫기" onClick={()=>setError('')}><X size={16}/></button></div>}
  {page==='today'&&<><section className="briefing"><div className="brief-intro"><div className="brief-icon"><Sparkles size={23}/></div><h2>오늘의 포커스</h2><p>{active.filter(t=>t.priority==='P1').length?<>우선 처리할 메일 <b>{active.filter(t=>t.priority==='P1').length}건</b>이 있어요.<br/>기한이 가까운 일부터 확인해 보세요.</>:<>급한 메일을 모두 처리했어요.<br/>남은 일을 차분히 확인해 보세요.</>}</p><div className="focus-actions"><button onClick={()=>briefingFilter('회신 필요')}>회신할 메일 확인<ArrowUpRight size={16}/></button>
    <button className="analyze-todos" onClick={analyzeTodos} disabled={busy||data.todoAnalysis.running}
      title={(data.settings.model||'설정한 AI 모델')+'로 받은 메일과 보낸 메일에서 할 일을 찾습니다.'}>
      {data.todoAnalysis.running?<RefreshCw size={15} className="spin"/>:<CheckSquare size={15}/>}
      {data.todoAnalysis.running?'분석 중 '+data.todoAnalysis.processed+'/'+data.todoAnalysis.total:'할 일 분석'}
    </button></div></div><button className="brief-stat" onClick={()=>briefingFilter('회신 필요')}><span><Mail size={18}/>회신 필요</span><strong>{replies.toString().padStart(2,'0')}</strong><small>답변을 기다리고 있어요</small></button><button className="brief-stat" onClick={()=>go('waiting')}><span><Clock size={18}/>회신 대기</span><strong>{waiting.length.toString().padStart(2,'0')}</strong><small>상대방의 답을 기다리는 중</small></button></section><div className="mode-note"><ShieldCheck size={14}/>{data.importsPaused && data.connections.mail?'메일함을 초기화했습니다. 메일 동기화를 누르면 다시 가져옵니다.':data.connections.mail?'받은메일함과 보낸메일함을 30초마다 동기화합니다. 할 일은 1시간마다 분석합니다.':'설정에서 메일 계정과 앱 비밀번호를 등록하면 받은메일함을 가져옵니다.'}<button onClick={()=>go('settings')}>연결 설정<ChevronRight size={13}/></button></div></>}
  {['today','repository'].includes(page)&&<div className={'content-grid '+(thread?'has-detail':repository?'repository-list':'')}><section className="mail-panel" id="mail-list"><div className="section-heading"><h2>{page==='today'?'처리할 메일':'장기보관한 메일'}<span>{list.length}</span></h2><div className="subtle">{data.sync.lastAt?`${new Date(data.sync.lastAt).toLocaleTimeString('ko-KR')} 동기화`:'동기화 전'}</div></div><div className="filter-bar"><div className="tabs">{(repository?repositoryTabs:briefingTabs).map(f=><button key={f} className={filter===f?'selected':''} onClick={()=>setFilter(f)}>{f}</button>)}</div><label className="search-box"><Search size={16}/><input aria-label="메일 검색" value={search} onChange={e=>setSearch(e.target.value)} placeholder="제목, 발신자 검색"/></label></div><div className="mail-list">{list.length===0?<Empty icon={Inbox} title={repository && !counts.repository ? "장기보관한 메일이 없습니다" : "해당하는 메일이 없어요"} text={repository ? (counts.repository ? "검색어나 분류를 변경해 보세요." : "오늘의 브리핑에서 보관할 메일의 장기보관을 누르세요.") : data.mailAccount ? (data.sync.running ? "받은메일함을 가져오고 있습니다." : "다른 분류를 선택하거나 메일을 동기화해 보세요.") : "설정 및 연결에서 메일 계정으로 로그인해 주세요."}/>:list.map(t=><article key={t.id} className={'mail-row '+(selected===t.id?'selected':'')}><button className="mail-main" onClick={()=>setSelected(t.id)}><span className={'avatar '+(t.priority==='P1'?'lavender':'')}>{t.sender[0]}</span><div className="mail-copy"><div className="sender-line"><b>{t.sender}</b><span>{data.mailAccounts.filter(a=>a.receive).length>1?t.mailAccount:t.org}</span><small>{t.role}</small><time>{t.time}</time></div><h3>{t.subject}</h3><p>{t.summary}</p><div className="mail-tags"><Badge color={t.priority==='P1'?'orange':''}>{t.priority==='P1'?'우선 처리':t.priority}</Badge><Badge color={'blue'}>{t.category}</Badge><span className="tag">#{t.tag}</span><span className="due"><Clock size={12}/>{t.due||'기한 미정'}{t.estimated&&t.due!=='미정'?' · 추정':''}</span></div></div></button>{page==='today'&&<button className="archive-action" disabled={busy} onClick={()=>saveMail(t)}><Archive size={14}/>장기보관</button>}{repository&&<button className="archive-action" disabled={busy} onClick={()=>removeSavedMail(t)} title="리포지토리에서 삭제"><Trash2 size={14}/>리포지토리에서 삭제</button>}<div className="row-actions"><button title="일정 등록" aria-label={t.subject+' 일정 등록'} onClick={()=>setScheduleMail({thread:t,account:data.mailAccount})}><Clock size={16}/></button><button title="회신 초안 작성" aria-label={`${t.subject} 초안 작성`} disabled={!!data.mailAccounts.length && !data.sendAccount} onClick={()=>setCompose(t)}><PenLine size={16}/></button><button title="완료 처리" aria-label={`${t.subject} 완료`} disabled={busy} onClick={()=>patchThread(t,{state:'done'},'메일을 완료 처리했습니다.')}><Check size={17}/></button>{page==='today'&&<button
    title={t.state==='on_hold'?'회신 필요로 이동':'보류로 이동'}
    aria-label={t.subject+(t.state==='on_hold'?' 회신 필요로 이동':' 보류로 이동')}
    disabled={busy} onClick={()=>moveHeldMail(t)}>
    {t.state==='on_hold'?<ArrowLeft size={17}/>:<ArrowRight size={17}/>}
  </button>}</div></article>)}</div><div className="list-footer"><ShieldCheck size={13}/>메일 원본은 이동하거나 삭제하지 않습니다.{!repository&&<span>{done.length}건 완료</span>}</div></section>
  {thread?<aside className="detail-panel"><div className="section-heading"><h2 ref={detailHeading} tabIndex={-1}>메일 상세</h2><button className="icon-btn" aria-label="상세 닫기" onClick={()=>setSelected(null)}><X size={18}/></button></div><div className="detail-body"><Badge color="blue">{thread.category}</Badge><h2>{thread.subject}</h2>{data.mailAccounts.length>1 && <p className="hint">수신 계정 · {thread.mailAccount}</p>}<MailOriginal key={thread.id} thread={thread} api={api}/><div className="insight"><h3><Sparkles size={16}/>{thread.analysis||'메일 요약'}</h3><p className="prewrap">{thread.summary}</p></div><h3>요청 근거</h3><blockquote>{thread.quote||'명시적인 요청 문장이 없습니다.'}</blockquote><label className="field">분류 수정<select value={thread.category} onChange={e=>patchThread(thread,{category:e.target.value},'분류를 수정했습니다.')}>{['회신 필요','작업 요청','참고','공지·뉴스레터','스팸성'].map(c=><option key={c}>{c}</option>)}</select></label>{thread.history?.length>1&&<details><summary>이전 대화 {thread.history.length}건</summary>{thread.history.map((m,i)=><div className="history" key={i}><b>{m.sender}</b><small>{m.receivedAt}</small><p className="prewrap">{m.body}</p></div>)}</details>}<div className="detail-actions"><button className="button primary" disabled={!!data.mailAccounts.length && !data.sendAccount} onClick={()=>setCompose(thread)}><PenLine size={15}/>회신 초안 작성</button><button className="button" disabled={busy} onClick={()=>addTodo(thread)}><Plus size={15}/>할 일 추가</button><button className="button" disabled={busy} onClick={()=>run(()=>api('/threads/'+thread.id+'/reanalyze','POST'),'다시 분석했습니다.')}><Sparkles size={15}/>AI로 다시 분석</button><select aria-label="나중에 알림" defaultValue="" onChange={e=>{if(e.target.value)patchThread(thread,{snoozeHours:Number(e.target.value)},'알림을 미뤘습니다.');e.target.value='';}}><option value="">나중에 알림</option><option value="1">1시간 후</option><option value="24">내일</option><option value="168">다음 주</option></select></div></div></aside>:!repository&&<aside className="right-rail"><section className="suggest-panel"><div className="section-heading"><h2><Sparkles size={17}/>제안된 할 일</h2><Badge color="blue">{suggestions.length}</Badge></div><p className="section-desc">확인 후 내 할 일에 추가하세요.</p>{suggestions.length?suggestions.map(t=><div className="suggestion" key={t.id}><span className="suggest-bullet"/><h3>{t.text}</h3><p>#{t.tag} <span>메일에서 추출</span></p><div><button className="accept" disabled={busy} onClick={()=>run(()=>api('/todos/'+t.id,'PATCH',{status:'open'}),'할 일을 승인했습니다.')}><Plus size={14}/>할 일에 추가</button><button className="text-btn" disabled={busy} onClick={()=>run(()=>api('/todos/'+t.id,'PATCH',{status:'dismissed'}),'제안을 숨겼습니다.')}>넘기기</button></div></div>):<p className="section-desc">모든 제안을 확인했어요.</p>}</section><section className="waiting-panel"><div className="section-heading"><h2>기다리는 회신</h2><button className="icon-btn" aria-label="회신 대기 열기" onClick={()=>go('waiting')}><ArrowUpRight size={17}/></button></div>{waiting.slice(0,4).map(t=><button className="waiting-item" key={t.id} onClick={()=>openItem('waiting',t.id)}><span className="avatar small"><Clock size={14}/></span><div><b>{t.subject}</b><p>{t.summary}</p></div><ChevronRight size={15}/></button>)}{!waiting.length&&<p className="section-desc">기다리는 회신이 없습니다.</p>}</section><div className="quiet-note"><div className="quiet-illustration"><Mail size={27}/><span><Check size={13}/></span></div><h3>메일은 비서에게,<br/>집중은 중요한 일에.</h3><p>완료한 일은 기록에 남겨둘게요.</p></div></aside>}</div>}
  {page==='waiting'&&<WaitingPage data={data} api={api} run={run} selected={selected} key={data.mailAccount}/>}
  {page==='calendar'&&<CalendarPage key={data.mailAccount} todos={data.todos} waiting={waiting} initialDate={selected} api={api} reload={reload} run={run}/>}
  {page==='todos'&&<Todos data={{...data,todos}} run={run} analyzeTodos={analyzeTodos} setSelected={id=>openItem(archived.some(t=>t.id===id)?'repository':'today',id)}/>}
  {page==='notes'&&<NotesPage notes={data.notes} api={api} run={run} busy={busy}><Empty icon={FileText} title="첫 메모를 남겨 보세요" text="+ 버튼으로 새 메모를 만들 수 있습니다."/></NotesPage>}
  {page==='drafts'&&<Drafts data={data} run={run} setCompose={setCompose}/>}
  {page==='settings'&&<SettingsPage key={data.mailAccount+':'+data.settingsRevision} data={data} run={run} api={api}/>}
  <footer className="page-footer"><span>MMS · My Mail Secretary</span><span><button className="text-btn" onClick={()=>setRename(data.settings.name)}>{data.settings.name} · 계정 이름 변경</button></span></footer></main></div>
  {rename!==null&&<EntryDialog title="계정 이름 변경" label="계정 이름" initial={rename} onClose={()=>setRename(null)} onSubmit={async(name)=>{const saved=await run(()=>api('/settings','PUT',{name}),'계정 이름을 변경했습니다.');if(saved)setRename(null);return !!saved;}}/>}
  {scheduleMail && scheduleMail.account===data.mailAccount && <ScheduleDialog thread={scheduleMail.thread} api={api}
    onClose={()=>setScheduleMail(null)} onSaved={async todo=>{await reload();setScheduleMail(null);openItem('calendar',todo.due);setToast('캘린더에 일정을 등록했습니다.');}}/>}
  {compose&&<Compose thread={compose} close={()=>setCompose(null)} run={run} onCreated={id=>{setCompose(null);openItem('drafts',id)}} connected={data.settings.aiAssignments.writing==='strata'?!!data.settings.strataModel:!!data.connections[data.settings.aiAssignments.writing]}/>}
  {toast&&<div role="status" className="toast"><Check size={17}/>{toast}</div>}
 </div>
}
function Empty({icon:Icon,title,text}){return <div className="empty"><Icon size={30}/><h3>{title}</h3><p>{text}</p></div>}
function Todos({data,run,setSelected,analyzeTodos}){const [entry,setEntry]=useState(''),[section,setSection]=useState('오늘'),[due,setDue]=useState(''),[source,setSource]=useState(false),[md,setMd]=useState('');useEffect(()=>{api('/todos/markdown').then(r=>setMd(r.markdown));},[data.todos]);return <section className="panel"><div className="section-heading"><div><h2>나의 체크리스트</h2><small className="checklist-note">완료된 업무에 대해 체크하면 5초 후 자동으로 사라집니다.</small></div><div className="inline"><button className="button" disabled={data.todoAnalysis.running} onClick={analyzeTodos}>{data.todoAnalysis.running?'분석 중…':'할 일 분석'}</button><button className="button" onClick={()=>setSource(!source)}><FileText size={15}/>{source?'목록 보기':'Markdown 보기'}</button><a className="button" href="/api/export"><Download size={15}/>내보내기</a></div></div><form className="add-form" onSubmit={e=>{e.preventDefault();run(()=>api('/todos','POST',{text:entry,section,...(due?{due}:{})}),'할 일을 추가했습니다.').then(r=>{if(r){setEntry('');setDue('');}});}}><Plus size={18}/><input required placeholder="새 할 일을 입력하세요" value={entry} onChange={e=>setEntry(e.target.value)}/><input className="new-todo-date" type="date" aria-label="새 할 일 일정 날짜" value={due} onChange={e=>setDue(e.target.value)}/><select value={section} onChange={e=>setSection(e.target.value)}>{periods.map(s=><option key={s}>{s}</option>)}</select><button className="button primary">추가</button></form>{source?<pre className="markdown-source">{md}</pre>:<MailTodoList todos={data.todos} analysis={data.todoAnalysis} run={run} api={api} setSelected={setSelected} suggestions={data.todos.filter(t=>t.status==='suggested').map(t=><div key={t.id} className="todo-line"><button className="button" onClick={()=>run(()=>api('/todos/'+t.id,'PATCH',{status:'open'}))}>제안 승인</button>{t.text}</div>)}/>}</section>}
function Compose({thread,close,run,onCreated,connected}) {
 const [prompt,setPrompt]=useState(''),[tone,setTone]=useState('격식 있게'),[busy,setBusy]=useState(false);
 const [language,setLanguage]=useState(''),[composeError,setComposeError]=useState('');
 const discarded=useRef(false),controller=useRef(null);
 function discard() {
   discarded.current=true;
   controller.current?.abort();
   close();
 }
 useEffect(()=>{
   function onKey(event) { if(event.key==='Escape') discard(); }
   document.addEventListener('keydown',onKey);
   return ()=>document.removeEventListener('keydown',onKey);
 },[]);
 async function generate(event) {
   event.preventDefault();
   if (controller.current) return;
   const request=new AbortController();
   controller.current=request;
   setComposeError('');
   setBusy(true);
   const draft=await run(async()=>{
     try { return await api('/drafts/generate','POST',{prompt,tone,language:language || 'ko',threadId:thread.id},request.signal); }
     catch(error) { if (!request.signal.aborted) setComposeError(error.message); }
   });
   controller.current=null;
   setBusy(false);
   if (!draft) return;
   if (discarded.current) await run(()=>api('/drafts/'+draft.id,'DELETE'));
   else onCreated(draft.id);
 }
return <div className="modal-backdrop" onMouseDown={e=>e.target===e.currentTarget&&discard()}><section role="dialog" aria-modal="true" aria-labelledby="compose-title" className="modal"><div className="section-heading"><h2 id="compose-title"><PenLine size={20}/>초안 작성</h2><button className="icon-btn" aria-label="닫기" onClick={discard}><X size={20}/></button></div><p className="section-desc">{thread.subject||'새 메일의 초안을 작성합니다.'}</p><form onSubmit={generate}>
   {thread.id && thread.body && <details className="draft-original"><summary>원본 메일 보기</summary><div className="prewrap">{thread.body}</div></details>}<label className="field">어떤 내용을 전할까요?<textarea autoFocus required placeholder="예: 김 과장에게 견적 일정 연기를 정중하게 요청해 줘" value={prompt} onChange={e=>setPrompt(e.target.value)}/></label><div className="quick-prompts">{['검토 후 내일까지 회신하겠다고 알려줘','일정을 정중하게 다시 확인해 줘','제안을 정중하게 거절해 줘'].map(p=><button type="button" key={p} onClick={()=>setPrompt(p)}>{p}</button>)}</div><label className="field">문체<select value={tone} onChange={e=>setTone(e.target.value)}><option>격식 있게</option><option>간결하게</option><option>친근하게</option></select></label><p className="hint">{connected?'선택한 메일 본문을 연결된 AI 제공자에게 전달합니다.':'AI 미연결 상태입니다. 입력 내용을 담은 예시 템플릿을 만듭니다.'}</p>
   {composeError && <p role="alert" className="hint warning">{composeError}</p>}
   <div className="modal-actions"><button type="button" className="button" onClick={discard}>취소</button>
     <DraftLanguageSelect value={language} onChange={setLanguage} disabled={busy || !connected} placeholder="번역 안 함"/>
     <button disabled={busy} className="button primary"><Sparkles size={16}/>{busy?'작성 중…':'제목·본문 만들기'}</button></div></form></section></div>}
function Drafts({data,run,setCompose}){return <div className="draft-grid"><button className="new-draft" disabled={!!data.mailAccounts.length && !data.sendAccount} onClick={()=>setCompose({})}><Plus size={26}/><b>새 초안 작성</b><span>전하고 싶은 내용을 알려주세요.</span></button>{data.drafts.slice().reverse().map(d=><DraftEditor key={d.id} draft={d} run={run} api={api} account={data.sendAccount} webmailUrl={data.senderWeb} mailplug={data.mailAccounts.find(a=>a.email===data.sendAccount)?.provider==='mailplug'} browserImport={data.mailplugBrowserImport}/>)}</div>}
createRoot(document.getElementById('root')).render(<App/>);
