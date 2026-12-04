import React,{useEffect,useState} from 'react';
import {RefreshCw,Sparkles} from 'lucide-react';
import {aiProviders,aiTasks,effortLabels,modelChoices,taskAssignments} from '../shared/ai-tasks.js';

export default function AIModelsPanel({data,api,run}) {
  const {settings,modelCatalogs}=data, assignments=taskAssignments(settings);
  const [busy,setBusy]=useState(''),[expanded,setExpanded]=useState('');
  const [url,setUrl]=useState(settings.strataBaseUrl),[token,setToken]=useState('');
  const [authorization,setAuthorization]=useState(null),[callbackUrl,setCallbackUrl]=useState('');
  const [expired,setExpired]=useState(null),[nativeAuth,setNativeAuth]=useState(null);
  const [approval,setApproval]=useState(''),[terminal,setTerminal]=useState(null);
  const pendingUntil=data.oauth.pendingUntil;
  useEffect(()=>{
    setCallbackUrl('');
    if (!pendingUntil) { setAuthorization(null); return; }
    const timer=setTimeout(()=>{
      setExpired(pendingUntil); setCallbackUrl(''); setAuthorization(null);
    },Math.max(0,Date.parse(pendingUntil)-Date.now()));
    return ()=>clearTimeout(timer);
  },[pendingUntil]);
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
    setAuthorization(null);setCallbackUrl('');
    const result=await act('openai',()=>api('/connections/openai/oauth/start','POST'));
    if (!result) popup?.close();
    else {
      setAuthorization(result);
      if (popup && !popup.closed) popup.location.replace(result.url);
    }
  }
  function completeOpenAI(event) {
    event.preventDefault();
    const value=callbackUrl.trim();
    setCallbackUrl('');
    return act('openai',()=>api('/connections/openai/oauth/complete','POST',{callbackUrl:value}),'ChatGPT에 연결했습니다.');
  }
  async function loginNative(provider) {
    const desktop=data.nativeAI?.[provider]?.desktopLogin;
    const popup=desktop ? null : window.open('about:blank','mms-native-'+provider);
    if (popup) popup.opener=null;
    setNativeAuth(null);setApproval('');setTerminal(null);
    const result=await act(provider,()=>api('/connections/'+provider+'/native-login','POST'));
    if (result?.mode==='web') {
      setNativeAuth({...result,provider});
      if (popup && !popup.closed) popup.location.replace(result.url);
    } else popup?.close();
  }
  function completeNative(event,provider) {
    event.preventDefault();
    const value=approval.trim();setApproval('');
    return act(provider,async()=>{
      await api('/connections/'+provider+'/native-login/complete','POST',{id:nativeAuth.id,value});
      setNativeAuth(null);
      return api('/ai/models?provider='+provider);
    },'계정을 연결했습니다.');
  }
  function management(provider) {
    if (provider==='openai') return <>
      {data.oauth.email && <span>{data.oauth.email}</span>}
      <button className="button" disabled={!!busy} onClick={loginOpenAI}>ChatGPT 로그인</button>
      {(data.oauth.connected || pendingUntil && expired!==pendingUntil) && <button className="text-btn" disabled={!!busy} onClick={()=>act(provider,()=>api('/connections/openai','DELETE'))}>연결 해제</button>}
      {pendingUntil && expired!==pendingUntil && <form className="remote-login" onSubmit={completeOpenAI}>
        {authorization?.expiresAt===pendingUntil && <a href={authorization.url} target="_blank" rel="noreferrer">ChatGPT 승인 페이지 열기</a>}
        <p>승인 후 127.0.0.1 주소가 열리면 주소 앞부분을 {window.location.origin}으로 바꾸고 /auth/callback부터 끝까지 그대로 두세요. 전체 주소를 아래에 붙여넣어도 됩니다.</p>
        <label className="field">승인 후 콜백 URL<input type="password" autoComplete="off" spellCheck={false} value={callbackUrl}
          onChange={e=>setCallbackUrl(e.target.value)} placeholder="http://127.0.0.1:…/auth/callback?…"/></label>
        <button className="button" disabled={!!busy || !callbackUrl.trim()}>서버에서 로그인 완료</button>
      </form>}
      {pendingUntil && expired===pendingUntil && <span role="status">로그인 요청이 만료되었습니다. ChatGPT 로그인을 다시 시작하세요.</span>}
      {data.oauth.error && <span role="alert">{data.oauth.error}</span>}
    </>;
    if (provider!=='strata') return <>
      <button className="button" disabled={!!busy} onClick={()=>loginNative(provider)}>{aiProviders[provider]} 로그인</button>
      <button className="text-btn" disabled={!!busy} onClick={async()=>{
        const guide=await act(provider,()=>api('/connections/'+provider+'/native-login','POST',{mode:'terminal'}));
        if(guide){setNativeAuth(null);setTerminal({...guide,provider});}
      }}>서버 터미널로 로그인</button>
      {terminal?.provider===provider && <div className="remote-login">
        <label className="field">실행 계정용 명령<input readOnly value={terminal.command}/></label>
        {terminal.adminCommand && <label className="field">관리자용 명령<input readOnly value={terminal.adminCommand}/></label>}
        <button className="button" disabled={!!busy} onClick={()=>load(provider)}>로그인 확인</button>
      </div>}
      {!data.nativeAI?.[provider]?.installed && <a className="text-btn" href={provider==='claude'?'https://code.claude.com/docs/en/setup':'https://antigravity.google/docs/install?tab=cli'} target="_blank" rel="noreferrer">공식 CLI 설치 안내</a>}
      {nativeAuth?.provider===provider && <form className="remote-login" onSubmit={e=>completeNative(e,provider)}>
        <a href={nativeAuth.url} target="_blank" rel="noreferrer">승인 페이지 다시 열기</a>
        <p>{provider==='claude' ? <>승인 후 localhost 또는 127.0.0.1 주소가 열리면 주소 앞부분(포트 포함)을 {window.location.origin}으로 바꾸세요. /callback부터 끝까지 그대로 두면 됩니다. 원래 주소나 승인 코드를 아래에 붙여넣어도 됩니다.</> :
          'Google에서 승인한 뒤 표시되는 코드나 승인 완료 페이지의 전체 주소를 아래에 붙여넣으세요.'}</p>
        <label className="field">승인 코드 또는 전체 주소<input type="password" autoComplete="off" spellCheck={false} value={approval} onChange={e=>setApproval(e.target.value)}/></label>
        <button className="button" disabled={!!busy || !approval.trim()}>로그인 완료</button>
      </form>}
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
