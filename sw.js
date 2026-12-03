// 存股小本：收推播、點了打開
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch { d = { title: '存股小本', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || '存股小本', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', tag: 'sb-' + Date.now() }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => {
    for (const c of l) if ('focus' in c) { c.navigate('/'); return c.focus(); }
    return self.clients.openWindow('/');
  }));
});
