// ─── Service Worker for Firefighter PWA ───────────────────────────────────────
// Handles incoming push notifications and notification click events

const APP_NAME = 'כוננות 🚒';

// ─── Push event ───────────────────────────────────────────────────────────────
self.addEventListener('push', event => {
  let data = {
    title: `🚨 ${APP_NAME}`,
    body: 'יש אירוע! בדוק זמינותך',
    icon: '/icon-192.svg',
    badge: '/icon-192.svg',
    tag: 'recruit-alert',        // replaces previous notification instead of stacking
    renotify: true,              // vibrates even if same tag
    requireInteraction: true,    // stays on screen until dismissed (Android)
    data: { url: '/index.html' },
  };

  // Override defaults with server-sent payload if present
  if (event.data) {
    try {
      const payload = event.data.json();
      data = { ...data, ...payload };
    } catch (_) {
      data.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body:               data.body,
      icon:               data.icon,
      badge:              data.badge,
      tag:                data.tag,
      renotify:           data.renotify,
      requireInteraction: data.requireInteraction,
      data:               data.data,
      vibrate:            [200, 100, 200, 100, 400], // SOS-style vibration
      actions: [
        { action: 'available', title: '✅ זמין' },
        { action: 'away',      title: '❌ לא זמין' },
      ],
    })
  );
});

// ─── Notification click ───────────────────────────────────────────────────────
self.addEventListener('notificationclick', event => {
  event.notification.close();

  const action = event.action;
  const targetUrl = (event.notification.data && event.notification.data.url)
    ? event.notification.data.url
    : '/index.html';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windowClients => {
      // If app is already open, focus it
      for (const client of windowClients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.focus();
          // Send the action to the open app so it can auto-toggle status
          if (action === 'available' || action === 'away') {
            client.postMessage({ type: 'RECRUIT_ACTION', action });
          }
          return;
        }
      }
      // Otherwise open the app
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});

// ─── Activate event ───────────────────────────────────────────────────────────
self.addEventListener('activate', event => {
  event.waitUntil(clients.claim());
});
