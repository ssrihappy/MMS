import {initializeMailHistory} from './mail-history.js';
import {taskConfig} from '../shared/ai-tasks.js';

export async function classifyInbox(workspace,ai,settings) {
  const config=taskConfig(settings,'classification');
  if (!config.model || !ai.available(config)) return;
  const start=Date.now(), checkpoint=workspace.get('meta','classification-clock');
  const since=checkpoint?.through ?? initializeMailHistory(workspace,start).reviewSince;
  const pending=workspace.analysisMail('threads',since).filter(t=>t.classificationPending).slice(0,settings.maxSyncMessages);
  for (let start=0;start<pending.length;start+=6) {
    const batch=pending.slice(start,start+6);
    const messages=batch.map((t,n)=>({n,subject:t.subject,from:t.email,role:t.role,body:t.body.slice(0,3500)}));
    const output=await ai.text(config,'각 수신 메일의 본문과 수신자 역할을 보고 내 답변 또는 조치가 필요하면 "회신 필요", 정보 공유·안내·광고는 "참고"로 분류하세요. 모든 번호를 한 번씩 포함한 JSON {"messages":[{"n":0,"category":"참고"}]}만 반환하세요.',{messages});
    const rows=JSON.parse(output.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi,'')).messages;
    if (!Array.isArray(rows) || rows.length!==batch.length || new Set(rows.map(r=>r?.n)).size!==batch.length ||
        rows.some(r=>!Number.isInteger(r?.n) || !batch[r.n] || !['회신 필요','참고'].includes(r.category))) throw Error('메일 분류 결과를 확인할 수 없습니다.');
    workspace.transaction(()=>{
      for (const {n,category} of rows) {
        const thread=workspace.get('threads',batch[n].id);
        if (thread?.classificationPending) workspace.put('threads',{...thread,category,classificationPending:false,classificationModel:config.model});
      }
    });
  }
  if (pending.length<settings.maxSyncMessages) workspace.put('meta',{id:'classification-clock',through:start});
}
