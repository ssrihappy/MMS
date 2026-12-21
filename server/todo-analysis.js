import {initializeMailHistory} from './mail-history.js';
import {aiProviders,taskConfig} from '../shared/ai-tasks.js';
import { periods } from '../shared/todos.js';
import { validDate,validTime } from '../shared/schedule.js';
import { analysisKeys,todoConversations,mailForAnalysis } from './todo-conversations.js';
const instruction = `계정 소유자의 수신·발송 대화를 함께 읽고 현재 본인이 해야 할 작업을 추출하세요.
newMessages의 received는 받은 메일, sent는 본인이 보낸 메일입니다. context는 같은 대화의 참고 메일입니다.
본인이 보낸 메일에서 하겠다고 약속한 일도 포함하세요. 상대에게 맡긴 일, 인용된 옛 요청, 이미 답변하거나 완료한 일, 광고는 제외하세요.
가장 최근 합의와 기한을 사용하세요. existingTasks에 이미 있는 일은 다시 만들지 마세요. 새 메일이 기존 AI 할 일의 완료를 명시적으로 입증하면 completedIds에 그 id를 넣으세요. 추측으로 완료 처리하지 마세요.
참조 수신이라도 본인을 지정한 요청은 포함하세요. 요청하지 않은 검토나 회신을 만들어내지 마세요.
받는 사람·참조 목록, 본문에서 호명한 담당자, 기한과 미처리 시 영향으로 본인의 책임과 중요도를 판단하세요.
To라고 무조건 할 일이 아니며 CC·단체 발송·담당자 미확인은 명확한 본인 요청이 있는 경우에만 해당합니다.
단순 공유, 선택적 참여, 홍보처럼 미처리 영향이 낮으면 low, 수행이 필요한 일반 업무는 normal, 긴급하거나 지연 영향이 크면 high입니다.
명시적으로 본인이 맡은 작업만 assignedToMe를 true로 표시하세요. 기한이 없다는 이유만으로 필수 업무를 제외하지 마세요.
한국어로 목적어와 행동이 분명한 체크리스트 문구를 작성하고, 명시된 기한은 문구에 포함하세요.
오늘 날짜와 명시된 기한을 기준으로 period를 오늘, 금주, 이번달, 언젠가 중 하나로 정하세요.
기한이 지났거나 오늘 처리할 긴급 업무는 오늘, 기한이 없고 긴급하지 않다면 언젠가로 정하세요.
본인이 참석할 미팅이나 회의도 작업에 포함하세요. 각 작업에 kind(task 또는 meeting), due(YYYY-MM-DD), time(HH:mm)을 추가하세요.
회의는 개최일과 시작 시간, 다른 할 일은 마감일과 시간을 사용하세요. 상대 날짜는 수신일을 기준으로 계산하고 불명확한 날짜와 시간은 null로 두세요.
메일별로 번호 n과 작업 배열 tasks를 반환하세요. 작업이 없어도 해당 번호와 빈 배열을 포함하세요.
JSON 형식은 {"messages":[{"n":1,"completedIds":[],"tasks":[{"text":"수정 견적서를 구매팀에 회신하기","assignedToMe":true,"importance":"normal","period":"금주"}]},{"n":2,"completedIds":[],"tasks":[]}]} 입니다. JSON만 출력하세요.`;

function tasksFromResponse(output, count) {
  const invalid = () => Error('AI가 메일별 체크리스트 형식으로 응답하지 않았습니다. 할 일 분석을 다시 눌러 주세요.');
  let messages;
  try {
    const json = output.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '');
    messages = JSON.parse(json)?.messages;
  } catch { throw invalid(); }
  if (!Array.isArray(messages) || messages.length !== count) throw invalid();
  const result = new Map();
  for (const entry of messages) {
    const { n, tasks } = entry || {};
    if (!Number.isInteger(n) || n < 1 || n > count || result.has(n) || !Array.isArray(tasks) ||
        tasks.some(t => !t || typeof t.text !== 'string' || !t.text.trim() || t.text.length > 1000 ||
          typeof t.assignedToMe !== 'boolean' || !['high','normal','low'].includes(t.importance))) throw invalid();
    const assigned=new Map();
    for(const t of tasks)if(t.assignedToMe && t.importance!=='low'){
      assigned.set(t.text.trim(), {section:periods.includes(t.period)?t.period:'언젠가',
        kind:t.kind==='meeting'?'meeting':'task',due:validDate(t.due)?t.due:'',time:validTime(t.time)?t.time:''});
    }
    if (entry.completedIds!==undefined && (!Array.isArray(entry.completedIds) || entry.completedIds.some(id=>typeof id!=='string'))) throw invalid();
    result.set(n,{tasks:[...assigned.entries()],completedIds:entry.completedIds || []});
  }
  return result;
}

function* batches(threads) {
  let batch = [], length = 0;
  for (const thread of threads) {
    const size = [...thread.sources,...thread.context].reduce((n,m)=>n+Math.min(m.body?.length || 0,10000),0);
    if (batch.length && (batch.length >= 5 || length + size > 24000 || batch.some(g=>g.mailIds===thread.mailIds))) {
      yield batch;
      batch = []; length = 0;
    }
    batch.push(thread); length += size;
  }
  if (batch.length) yield batch;
}

export function recordTodoAnalysis(workspace, thread, model) {
  for (const id of analysisKeys(thread)) {
    if (thread.fingerprint || !workspace.get('todo-analysis', id)) workspace.put('todo-analysis', { id, model, fingerprint:thread.fingerprint });
  }
}

export function createTodoAnalysis({ workspace, account, ai, emit, settings: currentSettings, prepare, roles, now=Date.now }) {
  const hour=3600000;
  const history=account && initializeMailHistory(workspace,now());
  const savedClock=workspace.get('meta','todo-clock');
  const clock=savedClock || {id:'todo-clock',nextAt:now()+hour};
  if (account && !savedClock) workspace.put('meta',clock);
  const state = { running:false, processed:0, total:0, added:0, error:null, warning:null, nextAt:clock.nextAt, lastAt:clock.lastAt };
  if (account && !workspace.get('meta', 'todo-identities-v1')) {
    workspace.transaction(() => {
      const ids = new Set([...workspace.ids('todo-analysis'), ...workspace.list('todos').map(t => t.threadId)]);
      for (const thread of workspace.list('threads')) {
        if (ids.has(thread.id)) recordTodoAnalysis(workspace, thread);
      }
      workspace.put('meta', {id:'todo-identities-v1'});
    });
  }

  function tick() {
    if (!account || state.running) return;
    if (now()<state.nextAt) {
      if (!state.needsAI) return;
      const config=taskConfig(currentSettings(),'other');
      if (!config.model || !ai.available(config)) return;
    }
    return analyze(currentSettings()).catch(()=>{});
  }

  async function analyze(settings) {
    settings=taskConfig(settings,'other');
    if (state.running) throw Object.assign(Error('할 일 분석이 이미 진행 중입니다.'), {status: 409});
    if (!account) throw Error('설정에서 메일 계정으로 로그인해 주세요.');
    Object.assign(state,{running:true,error:null,warning:null,needsAI:false,total:0,processed:0,added:0});
    emit();
    try {
      if (prepare) state.warning=await prepare(settings);
      const start=now(), active=roles?.() ?? {receive:true,send:true};
      const since={receive:clock.receiveThrough ?? history.reviewSince,send:clock.sendThrough ?? history.reviewSince};
      const pending=todoConversations(workspace,account,active,since,start);
      const legacy=workspace.list('todos').filter(t=>t.status==='open' && t.source==='ai' && !t.kind &&
        !t.scheduleEdited && active.receive && t.threadId && Date.parse(workspace.get('threads',t.threadId)?.receivedAt)>=since.receive);

      const model = settings[settings.provider + 'Model'];
      state.total=pending.reduce((n,g)=>n+g.sources.length,legacy.length);
      emit();
      if (state.total && (!model || !ai.available(settings))) {
        state.needsAI=true;
        const provider=aiProviders[settings.provider];
        throw Error(model ? provider+' 연결을 확인해 주세요. 연결되면 할 일 분석을 다시 시작합니다.' :
          '설정 및 연결에서 할 일 분석에 사용할 '+provider+' 모델을 선택해 주세요.');
      }
      for (const batch of batches(pending)) {
        const todos=workspace.list('todos');
        const messages=batch.map((g,i)=>{
          const limit=Math.min(10000,Math.floor(24000/(g.sources.length+g.context.length)));
          return {n:i+1,subject:g.latest.subject,newMessages:g.sources.map(m=>mailForAnalysis(m,limit)),
            context:g.context.map(m=>mailForAnalysis(m,limit)),existingTasks:todos.filter(t=>g.mailIds.has(t.sentId?'sent:'+t.sentId:t.threadId))
              .map(({id,text,status})=>({id,text,status}))};
        });
        const output = await ai.text(settings, instruction, { today:new Date().toLocaleDateString('sv-SE'), recipient: { name: settings.name, email: account }, messages });
        const results = tasksFromResponse(output, batch.length);
        let added = 0;
        workspace.transaction(() => {
          for (const [i, group] of batch.entries()) {
            const thread=group.latest;
            const related=workspace.list('todos').filter(t=>group.mailIds.has(t.sentId?'sent:'+t.sentId:t.threadId));
            const result=results.get(i+1);
            for (const t of related) if (t.source==='ai' && t.status==='open' && result.completedIds.includes(t.id))
              workspace.put('todos',{...t,status:'done',completedAt:new Date(now()).toISOString()});
            const suppressed=group.sources.every(m=>{
              const marker=workspace.get('todo-analysis',m.id);
              return !m.sentId && (workspace.get('threads',m.id)?.state==='done' || marker && !marker.fingerprint);
            });
            for (const [order, [text,schedule]] of result.tasks.entries()) {
              if (suppressed || related.some(t=>t.text===text)) continue;
              workspace.put('todos', { text, order, ...(thread.sentId?{sentId:thread.sentId}:{threadId:thread.id}), receivedAt: thread.receivedAt,
                status: 'open', ...schedule, source: 'ai', model });
              added++;
            }
            for (const mail of group.sources) recordTodoAnalysis(workspace,mail,model);
          }
        });
        state.added += added; state.processed += batch.reduce((n,g)=>n+g.sources.length,0);
        emit();
      }
      for (let start=0;start<legacy.length;start+=5) {
        const batch=legacy.slice(start,start+5);
        const tasks=batch.map((t,i)=>{
          const mail=workspace.get('threads',t.threadId);
          return {n:i+1,text:t.text,receivedAt:mail.receivedAt,subject:mail.subject,body:mail.body.slice(0,5000)};
        });
        const output=await ai.text(settings,
          '각 기존 할 일의 미팅 개최일 또는 할 일 마감일을 원문에서 찾으세요. 상대 날짜의 기준은 수신일입니다. 날짜나 시간이 불명확하면 null입니다. JSON {"schedules":[{"n":1,"kind":"task 또는 meeting","due":"YYYY-MM-DD 또는 null","time":"HH:mm 또는 null"}]}만 반환하세요.',{tasks});
        const rows=JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'')).schedules;
        if (!Array.isArray(rows) || rows.length!==batch.length) throw Error('기존 할 일의 일정 분석을 다시 시도해 주세요.');
        workspace.transaction(()=>batch.forEach((t,i)=>{
          const row=rows.find(r=>r?.n===i+1);
          if (!row || !['task','meeting'].includes(row.kind) || row.due!=null && !validDate(row.due) ||
              row.time!=null && !validTime(row.time)) throw Error('할 일 일정 형식을 확인할 수 없습니다.');
          const current=workspace.get('todos',t.id);
          if (current?.status==='open' && !current.kind && !current.scheduleEdited) workspace.put('todos',{
            ...current,kind:row.kind,due:validDate(current.due)?current.due:row.due || '',time:current.time || row.time || ''
          });
        }));
        state.processed+=batch.length;emit();
      }
      if (active.receive) clock.receiveThrough=start;
      if (active.send) clock.sendThrough=start;
      return { processed: state.processed, added: state.added };
    } catch (error) {
      state.error = error.message;
      throw error;
    } finally {
      if (!state.error) clock.lastAt=now();
      clock.nextAt=now()+hour;
      workspace.put('meta',clock);
      Object.assign(state,{running:false,nextAt:clock.nextAt,lastAt:clock.lastAt});
      emit();
    }
  }
  return { state, analyze, tick };
}
