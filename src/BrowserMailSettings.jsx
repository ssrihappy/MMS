import React, {useEffect, useState} from 'react';
import {notificationStatus, setNotifications} from './mail-notifications.js';

const descriptions = {
  on: '이 브라우저에서 MMS 탭을 열어 두면 새 메일이 도착할 때 알림을 받습니다.',
  off: '이 브라우저의 새 메일 알림이 꺼져 있습니다.',
  default: 'MMS 탭을 열어 두면 다른 탭에서 작업하는 동안에도 새 메일 알림을 받을 수 있습니다.',
  denied: '알림이 차단되어 있습니다. Chrome 주소창의 사이트 설정에서 알림을 허용해 주세요.',
  unsupported: 'HTTPS 또는 localhost 주소를 데스크톱 Chrome에서 열어 주세요.'
};

export default function BrowserMailSettings() {
  const [status, setStatus] = useState(notificationStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const refresh = () => setStatus(notificationStatus());
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  async function toggle() {
    setBusy(true);
    setError('');
    try { await setNotifications(status !== 'on'); }
    catch { setError('알림 설정을 저장하지 못했습니다. 사이트 권한을 확인하고 다시 시도해 주세요.'); }
    finally { setStatus(notificationStatus()); setBusy(false); }
  }
  return <section className="panel settings-panel">
    <h2>새 메일 알림</h2>
    <p className="hint" role="status">{descriptions[status]}</p>
    {status !== 'unsupported' && status !== 'denied' && <button className="button" disabled={busy} onClick={toggle}>
      {status === 'on' ? '알림 끄기' : '알림 켜기'}
    </button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
