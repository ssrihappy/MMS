self.addEventListener('notificationclick', event => {
  event.notification.close();
  const id = event.notification.data?.threadId;
  if (typeof id !== 'string' || !id) return;
  const url = new URL('/', self.location.origin);
  url.searchParams.set('view', 'today');
  url.searchParams.set('thread', id);
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    const existing = tabs.find(tab => tab.url === url.href);
    if (existing) return existing.focus();
    return self.clients.openWindow(url.href);
  })());
});
