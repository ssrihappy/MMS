import React, { useEffect, useState } from 'react';

export default function UpdatePanel({ api }) {
  const [info, setInfo] = useState(null);
  const [release, setRelease] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/updates').then(setInfo).catch(error => setMessage(error.message));
  }, [api]);

  async function check() {
    setBusy(true);
    setRelease(null);
    setMessage('GitHub에서 정식 릴리스를 확인하고 있습니다.');
    try {
      const current = await api('/updates');
      setInfo(current);
      const latest = await api('/updates/check', 'POST');
      setRelease(latest);
      setMessage(latest.available ? '새 버전 ' + latest.version + '을 설치할 수 있습니다.' : '현재 버전이 최신입니다.');
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }

  async function apply() {
    setBusy(true);
    setMessage('업데이트 파일을 내려받아 검증하고 있습니다.');
    try {
      const target = await api('/updates/apply', 'POST', { version: release.version });
      setMessage('MMS를 다시 시작하고 있습니다.');
      for (let i = 0; i < 60; i++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        let status;
        try { status = await api('/updates', 'GET', null, AbortSignal.timeout(2000)); } catch { continue; }
        if (!status.active) continue;
        if (status.current === target.version) {
          const url = new URL(window.location.href);
          url.searchParams.set('v', target.version);
          window.location.replace(url.href);
          return;
        }
        if (status.notice) throw Error(status.notice);
      }
      throw Error('재시작 결과를 확인할 수 없습니다. 잠시 뒤 최신 업데이트 확인을 눌러 주세요.');
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }

  return <section className="panel settings-panel" aria-labelledby="update-heading">
    <h2 id="update-heading">프로그램 업데이트</h2>
    <p>{info && <>현재 버전 {info.current} · <a href={info.repository + '/releases'} target="_blank" rel="noreferrer">GitHub 릴리스</a> · </>}
      <a href="/MMS-Guide-ko.pdf" download>MMS 사용설명서 (PDF)</a></p>
    <div className="inline">
      <button className="button" disabled={busy} onClick={check}>최신 업데이트 확인</button>
      {release?.available && info?.managed && <button className="button primary" disabled={busy} onClick={apply}>{release.version} 업데이트 후 재시작</button>}
    </div>
    <p role="status" className="hint">{message || info?.notice}</p>
    {release?.available && info && !info.managed && <p className="hint">설정에서 업데이트하려면 MMS 시작 또는 mms start로 실행하세요.</p>}
  </section>;
}
