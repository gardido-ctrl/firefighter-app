// ─── Service Worker for Firefighter PWA ───────────────────────────────────────
// Shows push notifications and handles their buttons. Each push carries the
// volunteer_id of the device it was sent to, so a button tap can update the
// sheet directly, even when the app is closed.

const APP_NAME = 'כוננות 🚒';

const RECRUIT_ACTIONS = [
  { action: 'available', title: '✅ זמין' },
  { action: 'away',      title: '❌ לא זמין' },
];

// ─── Push event ───────────────────────────────────────────────────────────────
self.addEventListener('push', event => {
  let data = {
    type: 'recruit',
    title: `🚨 ${APP_NAME}`,
    body: 'יש אירוע! בדוק זמינותך',
    icon: '/icon-192.svg',
    badge: '/icon-192.svg',
    tag: 'recruit-alert',        // replaces previous notification instead of stacking
    renotify: true,              // vibrates even if same tag
    requireInteraction: true,    // stays on screen until dismissed (Android)
    data: { url: '/index.html' },
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch (_) {
      data.body = event.data.text();
    }
  }

  const isDrill = data.type === 'drill';

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body:               data.body,
      icon:               data.icon,
      badge:              data.badge,
      tag:                data.tag,
      renotify:           data.renotify,
      requireInteraction: data.requireInteraction,
      data:               { ...data.data, type: data.type },
      vibrate:            isDrill ? [200, 100, 200] : [200, 100, 200, 100, 400], // SOS-style for emergencies
      actions:            data.actions || RECRUIT_ACTIONS,
    })
  );
});

// ─── Button → API call ────────────────────────────────────────────────────────
async function applyAction(action, volunteerId) {
  if (!volunteerId) return false;
  let url, body;
  if (action === 'available' || action === 'away') {
    url = '/api/status';
    body = { volunteer_id: volunteerId, new_status: action === 'available' ? 'Available' : 'Away' };
  } else if (action === 'drill_going' || action === 'drill_not_going') {
    url = '/api/training/respond';
    body = { volunteer_id: volunteerId, response: action === 'drill_going' ? 'Going' : 'Not going' };
  } else {
    return false;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

// ─── Notification click ───────────────────────────────────────────────────────
self.addEventListener('notificationclick', event => {
  event.notification.close();

  const action = event.action;
  const data = event.notification.data || {};
  const targetUrl = data.url || '/index.html';

  event.waitUntil((async () => {
    const applied = action ? await applyAction(action, data.volunteer_id) : false;

    const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windowClients.find(c => c.url.includes(self.location.origin) && 'focus' in c);

    if (open) {
      // Tell the open app to refresh (or, if the API call failed, to apply the action itself)
      open.postMessage({ type: 'NOTIFICATION_ACTION', action, applied });
      return open.focus();
    }
    // A button that already updated the sheet doesn't need to open the app
    if (applied) return;
    if (clients.openWindow) return clients.openWindow(targetUrl);
  })());
});

// ─── Lifecycle ────────────────────────────────────────────────────────────────
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => {
  event.waitUntil(clients.claim());
});
