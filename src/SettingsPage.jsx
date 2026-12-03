import AIModelsPanel from './AIModelsPanel.jsx';
import MailAccountsPanel from './MailAccountsPanel.jsx';
import { renderSignature } from '../shared/signature.js';
import { weatherCities } from '../shared/briefing.js';
import React, { useState } from 'react';
import { Check, Trash2 } from 'lucide-react';

export default function SettingsPage({ data, run, api }) {
  const [settings, setSettings] = useState(data.settings);
  const [webhook, setWebhook] = useState('');
  const [pending, setPending] = useState(null);
  const set = (key, value) => setSettings(s => ({ ...s, [key]: value }));
  async function action(key, fn, message) {
    if (pending) return;
    setPending(key);
    try { return await run(fn, message); } finally { setPending(null); }
  }
  function reset(scope,title,description) {
    if (window.confirm(title+'를 실행할까요?\n\n'+description+'\n삭제한 데이터는 복구할 수 없습니다.')) {
      return action(scope,()=>api('/reset/'+scope,'POST',{confirm:scope}),title+'를 완료했습니다.');
    }
  }
  return <div className="connection-settings">
    <MailAccountsPanel data={data} api={api} run={run}/>
    {data.aiVaultLocked && <p className="warning">저장한 자격증명을 열 수 없습니다. 메일과 AI 계정을 등록할 때 사용한 Windows 계정에서 실행해 주세요.</p>}
    <section className="panel settings-panel" aria-labelledby="discord-webhook-heading">
      <h2 id="discord-webhook-heading">Discord 웹훅</h2>
      <p className="hint">{data.connections.discord
        ? '웹훅이 등록되어 있습니다. 주소를 변경하려면 새 웹훅 URL을 입력하세요.'
        : '테스트 메시지를 받을 Discord 채널의 웹훅 URL을 등록하세요.'}</p>
      <form onSubmit={async e=>{
        e.preventDefault();
        const saved=await action('discord-save',()=>api('/connections/discord','POST',{key:webhook.trim()}),'Discord 웹훅을 저장했습니다.');
        if(saved) setWebhook('');
      }}>
        <label className="field">웹훅 URL<input type="password" autoComplete="off" spellCheck={false} required
          value={webhook} disabled={!!pending} onChange={e=>setWebhook(e.target.value)}
          placeholder={data.connections.discord?'등록된 주소 ••••••••':'https://discord.com/api/webhooks/…'}/></label>
        <div className="inline">
          <button className="button primary" disabled={!!pending || !webhook.trim()}>{data.connections.discord?'주소 변경':'웹훅 등록'}</button>
          {data.connections.discord && <>
            <button type="button" className="button" disabled={!!pending}
              onClick={()=>action('discord-test',()=>api('/notify/discord/test','POST'),'Discord에 테스트 메시지를 보냈습니다.')}>테스트 전송</button>
            <button type="button" className="text-btn" disabled={!!pending}
              onClick={async()=>{if(await action('discord-remove',()=>api('/connections/discord','DELETE'),'Discord 웹훅 연결을 해제했습니다.')) setWebhook('');}}>연결 해제</button>
          </>}
        </div>
      </form>
    </section>
    <section className="panel settings-panel">
      <h2>메일 초안 고정 문구</h2>
      <label className="field">고정 문구<textarea aria-label="고정 문구" rows={4} maxLength={5000} value={settings.signature}
        onChange={e=>set('signature',e.target.value)}/></label>
      <p className="hint">{'{계정이름}'}은 현재 계정 이름으로 표시됩니다. 비워서 저장하면 고정 문구를 끌 수 있습니다.</p>
      {settings.signature?.trim() && <div className="signature-preview"><small>미리보기</small><p className="prewrap">{renderSignature(settings.signature,data.settings.name)}</p></div>}
      <button className="button" disabled={!!pending || settings.signature===data.settings.signature}
        onClick={()=>action('signature',()=>api('/settings','PUT',{signature:settings.signature}),'고정 문구를 저장했습니다.')}><Check size={15}/>고정 문구 저장</button>
    </section>
    <AIModelsPanel data={data} run={run} api={api}/>
    <div className="settings-grid">
      <section className="panel settings-panel">
        <h2>오늘의 브리핑</h2>
        <label className="field">브리핑 날씨 지역<select value={settings.weatherCity || ''} onChange={e=>set('weatherCity',e.target.value)}>
          <option value="">날씨 사용 안 함</option>{Object.keys(weatherCities).map(city=><option key={city}>{city}</option>)}
        </select></label>
        <button disabled={!!pending} className="button primary" onClick={()=>action('save',()=>api('/settings','PUT',{weatherCity:settings.weatherCity || ''}),'설정을 저장했습니다.')}><Check size={15}/>설정 저장</button>
      </section>
      <section className="panel settings-panel">
        <div><h2>최근 AI 분석 기록</h2>{data.audit.length ? data.audit.slice(-5).reverse().map(a => <p key={a.id}>{a.task} · {a.provider} / {a.model}<small>{new Date(a.at).toLocaleString('ko-KR')}</small></p>) : <p className="subtle">아직 AI 분석을 요청하지 않았습니다.</p>}</div>
      </section>
    </div>
    <section className="panel settings-panel reset-settings">
      <h2>로컬 데이터 관리</h2>
      {[
        ['mail','메일함 초기화','모든 계정의 받은 메일, 보낸 메일, 장기보관 원문과 첨부를 삭제합니다. 할 일, 등록된 일정, 메모와 작성한 초안은 보관합니다.'],
        ['work','모든 저장 정보 초기화','메일함과 함께 모든 일정, 할 일, 초안, 메모와 변경 기록을 삭제합니다. 연결 계정과 설정은 유지합니다.'],
        ['accounts','계정정보 초기화','MMS에 저장된 메일 계정, 앱 비밀번호, 웹메일 로그인, AI 연결 정보, 프로필과 설정을 삭제합니다. 같은 메일 계정을 다시 연결하면 저장된 업무를 열 수 있습니다.']
      ].map(([scope,title,description])=><div className="reset-option" key={scope}>
        <div><h3>{title}</h3><p>{description}</p></div>
        <button className="button" disabled={!!pending} onClick={()=>reset(scope,title,description)} aria-label={title}><Trash2 size={14}/>초기화</button>
      </div>)}
      <p className="hint">메일함을 지우면 자동 수집을 멈춥니다. 오늘의 브리핑에서 메일 동기화를 누르거나 계정을 다시 연결하면 수집을 재개합니다.</p>
    </section>
  </div>;
}
