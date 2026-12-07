const preferenceKey = 'mms.mailNotifications';
const shownKey = 'mms.mailNotifications.shown';

export function notificationStatus() {
  if (!window.isSecureContext || !('Notification' in window) || !navigator.serviceWorker || !navigator.locks) return 'unsupported';
  if (Notification.permission !== 'granted') return Notification.permission;
  return localStorage.getItem(preferenceKey) === 'off' ? 'off' : 'on';
}

async function worker() {
  await navigator.serviceWorker.register('/mail-notifications.js');
  return navigator.serviceWorker.ready;
}

export async function setNotifications(enabled) {
  if (!enabled) {
    localStorage.setItem(preferenceKey, 'off');
    return;
  }
  if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') return;
  await worker();
  localStorage.setItem(preferenceKey, 'on');
}

export async function observeInbox(cursors, {mailAccounts, threads}) {
  const current = new Map(mailAccounts.filter(a => a.receive).map(a => [a.email, 0]));
  const arrivals = [];
  for (const thread of threads) {
    const {mailAccount, arrivalSequence} = thread;
    if (!arrivalSequence || !current.has(mailAccount)) continue;
    current.set(mailAccount, Math.max(current.get(mailAccount), arrivalSequence));
    if (cursors.has(mailAccount) && arrivalSequence > cursors.get(mailAccount)) arrivals.push(thread);
  }
  for (const account of cursors.keys()) if (!current.has(account)) cursors.delete(account);
  for (const [account, latest] of current) cursors.set(account, Math.max(latest, cursors.get(account) || 0));
  if (!arrivals.length || notificationStatus() !== 'on') return;

  const registration = await worker();
  await navigator.locks.request(shownKey, async () => {
    if (notificationStatus() !== 'on') return;
    const shown = new Set(JSON.parse(localStorage.getItem(shownKey) || '[]'));
    for (const {id} of arrivals) {
      if (shown.has(id)) continue;
      await registration.showNotification('MMS · 새 메일', {
        body: '새 메일이 도착했습니다. 눌러서 확인하세요.',
        tag: 'mms-mail-' + id, data: {threadId: id}
      });
      shown.add(id);
      localStorage.setItem(shownKey, JSON.stringify([...shown].slice(-512)));
    }
  });
}
