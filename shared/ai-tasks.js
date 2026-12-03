export const aiTasks={classification:'메일 분류',writing:'메일 작성 및 번역',other:'그외 기타작업'};
export const aiProviders={openai:'OpenAI',claude:'Claude',gemini:'Gemini',strata:'Local AI'};
export const effortLabels={auto:'모델 기본값',none:'없음',minimal:'최소',low:'낮음',medium:'보통',high:'높음',xhigh:'매우 높음',max:'최대',ultra:'최상'};

export function taskAssignments(settings) {
  return Object.fromEntries(Object.keys(aiTasks).map(task=>[task,settings.aiAssignments?.[task] ?? settings.provider]));
}

export function taskConfig(settings,task) {
  const provider=taskAssignments(settings)[task];
  return {...settings,provider,model:settings[provider+'Model'],effort:settings.aiEfforts?.[provider] || 'auto'};
}

// Antigravity publishes each reasoning level of a model under its own runnable ID.
export function modelChoices(provider,models,savedId) {
  const all=models.slice();
  if (savedId && !all.some(m=>m.id===savedId)) all.push({id:savedId,name:savedId});
  const groups=new Map();
  for (const m of all) {
    const variant=provider==='gemini' && /^(.*)-(low|medium|high|xhigh|max)$/.exec(m.id);
    if (variant) {
      const [,id,level]=variant;
      const group=groups.get(id) || {id,name:m.name.replace(/(?:\s*\((?:low|medium|high|xhigh|max)\)|-(?:low|medium|high|xhigh|max))$/i,''),variants:{},efforts:[]};
      group.variants ??= {auto:id};
      group.variants[level]=m.id;
      group.efforts=Object.keys(effortLabels).filter(key=>group.variants[key]);
      groups.set(id,group);
    } else if (groups.get(m.id)?.variants) {
      const group=groups.get(m.id);
      group.variants.auto=m.id;
      group.name=m.name;
      group.efforts=['auto',...group.efforts.filter(e=>e!=='auto')];
    } else {
      const levels=m.efforts ?? (provider==='claude' || provider==='gemini'?['low','medium','high','xhigh','max']:[]);
      groups.set(m.id,{id:m.id,name:m.name,efforts:['auto',...levels.filter(key=>key!=='auto' && Object.hasOwn(effortLabels,key))]});
    }
  }
  return [...groups.values()];
}
