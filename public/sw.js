self.addEventListener('push', e => { const d = e.data ? e.data.json() : { title: 'Laundry', body: 'Pesanan baru' };
  e.waitUntil(self.registration.showNotification(d.title, { body: d.body, vibrate: [300, 100, 300], tag: 'order' })); });
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(clients.openWindow('/admin.html')); });
