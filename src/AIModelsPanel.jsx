import React,{useState} from 'react';
import {RefreshCw,Sparkles} from 'lucide-react';
import {aiProviders,aiTasks,effortLabels,modelChoices,taskAssignments} from '../shared/ai-tasks.js';

export default function AIModelsPanel({data,api,run}) {
  const {settings,modelCatalogs}=data, assignments=taskAssignments(settings);
  const [busy,setBusy]=useState(''),[expanded,setExpanded]=useState('');
  const [url,setUrl]=useState(settings.strataBaseUrl),[token,setToken]=useState('');
  async function act(id,fn,message) {
    if (busy) return;
    setBusy(id);
    try {return await run(fn,message);} finally {setBusy('');}
  }
  const save=(id,patch)=>act(id,()=>api('/settings','PUT',patch),'모델 설정을 저장했습니다.');
  function choose(provider,choice,level) {
    const effort=level ?? (choice.variants?(choice.variants.medium?'medium':choice.efforts[0]):'auto');
    return save(provider,{[provider+'Model']:choice.variants?.[effort] || choice.id,aiEfforts:{[provider]:effort}});
  }
  function load(provider) {
    return act(provider,async()=>{
      if (provider==='strata' && url!==settings.strataBaseUrl) await api('/settings','PUT',{strataBaseUrl:url});
      const {models}=await api('/ai/models?provider='+provider);
      if (!settings[provider+'Model']) await api('/settings','PUT',{[provider+'Model']:models[0].id,aiEfforts:{[provider]:'auto'}});
      return models;
    },'모델 목록을 불러왔습니다.');
  }
  async function loginOpenAI() {
    const popup=window.open('about:blank','mms-chatgpt-oauth');
    if (popup) popup.opener=null;
    const result=await act('openai',()=>api('/connections/openai/oauth/start','POST'));
    if (!result) popup?.close();
    else if (popup) popup.location.replace(result.url);
    else window.location.assign(result.url);
  }
  function management(provider) {
    if (provider==='openai') return <>
      {data.oauth.email && <span>{data.oauth.email}</span>}
      <button className="button" disabled={!!busy} onClick={loginOpenAI}>ChatGPT 로그인</button>
      {(data.oauth.connected || data.oauth.status==='pending') && <button className="text-btn" disabled={!!busy} onClick={()=>act(provider,()=>api('/connections/openai','DELETE'))}>연결 해제</button>}
      {data.oauth.error && <span role="alert">{data.oauth.error}</span>}
    </>;
    if (provider!=='strata') return <>
      <button className="button" disabled={!!busy} onClick={()=>act(provider,()=>api('/connections/'+provider+'/native-login','POST'))}>{aiProviders[provider]} 로그인</button>
      {!data.nativeAI?.[provider]?.installed && <a className="text-btn" href={provider==='claude'?'https://code.claude.com/docs/en/setup':'https://antigravity.google/docs/getting-started'} target="_blank" rel="noreferrer">설치 안내</a>}
    </>;
    return <>
      <label className="field">서버 주소<input type="url" value={url} onChange={e=>setUrl(e.target.value)}/></label>
      <label className="field">인증값<input type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} placeholder={data.localAI.hasToken?'인증값 저장됨':'선택 사항'}/></label>
      <button className="button" disabled={!!busy} onClick={()=>act(provider,async()=>{
        await api('/settings','PUT',{strataBaseUrl:url});
        if (token.trim()) {await api('/connections/strata/token','PUT',{token});setToken('');}
        return true;
      },'서버 설정을 저장했습니다.')}>서버 설정 저장</button>
      {data.localAI.hasToken && <button className="text-btn" disabled={!!busy} onClick={()=>act(provider,()=>api('/connections/strata/token','PUT',{token:''}))}>인증값 제거</button>}
      {data.localAI.error && <span role="alert">{data.localAI.error}</span>}
    </>;
  }
  return <section className="panel connection-panel mail-accounts ai-models-panel">
    <div className="connection-title"><span className="connection-symbol"><Sparkles size={21}/></span><div><h2>AI 모델 설정</h2>
      <p>업무마다 사용할 모델을 체크하세요. 한 모델로 모두 처리하려면 해당 행에서 일괄 적용을 누르세요.</p></div></div>
    <div className="connection-body"><div className="accounts-table"><table aria-label="업무별 AI 모델">
      <thead><tr><th>AI 서비스</th><th>모델</th><th>추론 강도</th>{Object.values(aiTasks).map(label=><th key={label}>{label}</th>)}<th>일괄 모델 설정</th><th>관리</th></tr></thead>
      <tbody>{Object.entries(aiProviders).map(([p,name])=>{
        const id=settings[p+'Model'],choices=modelChoices(p,modelCatalogs[p],id);
        const choice=choices.find(m=>m.id===id || Object.values(m.variants || {}).includes(id));
        const effort=choice?.variants?Object.keys(choice.variants).find(e=>choice.variants[e]===id):(settings.aiEfforts?.[p] || 'auto');
        const levels=choice?.efforts || ['auto'];
        const all=!!id && Object.keys(aiTasks).every(task=>assignments[task]===p);
        return <React.Fragment key={p}><tr>
          <td><h3>{name}</h3><small>{data.connections[p]?'연결됨':p==='strata'?'연결 확인 필요':'미연결'}</small></td>
          <td><select aria-label={name+' 모델'} disabled={!!busy || !choices.length} value={choice?.id || ''} onChange={e=>choose(p,choices.find(m=>m.id===e.target.value))}>
            {!choice && <option value="">모델 불러오기</option>}{choices.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></td>
          <td title={levels.length===1 && levels[0]==='auto'?'제공자가 별도 추론 강도를 제공하지 않으면 모델 기본값을 사용합니다.':undefined}><select aria-label={name+' 추론 강도'} disabled={!!busy || levels.length<=1} value={effort} onChange={e=>choose(p,choice,e.target.value)}>
            {levels.map(level=><option key={level} value={level}>{effortLabels[level]}</option>)}</select></td>
          {Object.entries(aiTasks).map(([task,label])=><td key={task}><input type="checkbox" aria-label={name+' '+label} checked={!!id && assignments[task]===p}
            disabled={!!busy || !id} onChange={()=>assignments[task]!==p && save(p,{aiAssignments:{[task]:p}})}/></td>)}
          <td><button className="button" disabled={!!busy || !id || all} aria-label={name+' 일괄 적용'}
            onClick={()=>save(p,{aiAssignments:Object.fromEntries(Object.keys(aiTasks).map(task=>[task,p]))})}>{all?'전체 적용 중':'일괄 적용'}</button></td>
          <td><div className="model-actions"><button className="button" disabled={!!busy} aria-label={name+' 모델 불러오기'} onClick={()=>load(p)}><RefreshCw size={13}/>모델 불러오기</button>
            <button className="text-btn" aria-expanded={expanded===p} aria-label={name+' 연결 설정'} onClick={()=>setExpanded(expanded===p?'':p)}>연결 설정</button></div></td>
        </tr>{expanded===p && <tr><td colSpan={8}><div className="model-management">{management(p)}
          <button className="button" disabled={!!busy || !id} onClick={()=>act(p,()=>api('/ai/test','POST',{provider:p}),'AI 응답을 확인했습니다.')}>응답 테스트</button>
        </div></td></tr>}</React.Fragment>;
      })}</tbody></table></div></div>
  </section>;
}
