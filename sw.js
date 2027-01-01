// 알림만 맡는다. 화면이나 자료를 저장하지 않는다.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification('다이렉트 매칭', {
    body: d.body || '새 소식이 있습니다.', tag: d.tag || 'dm', renotify: true, vibrate: [200, 100, 200],
    icon: '/icon-192.png?v=2', badge: '/icon-192.png?v=2',
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const w = list.find(c => new URL(c.url).pathname.endsWith('/call.html'));
    return w ? w.focus() : self.clients.openWindow('/call.html');
  }));
});
