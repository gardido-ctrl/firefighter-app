require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const fetch = require('node-fetch');
const crypto = require('crypto');
const webpush = require('web-push');
const { getAccessToken } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// ─── VAPID setup ──────────────────────────────────────────────────────────────
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    process.env.VAPID_EMAIL || 'mailto:admin@firefighter.app',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
  console.log('🔔 VAPID push notifications enabled');
} else {
  console.warn('⚠️  VAPID keys not set — push notifications disabled');
}

// ─── Serve index.html with VAPID public key injected ─────────────────────────
app.get(['/', '/index.html'], (req, res) => {
  try {
    let html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
    html = html.replace('__VAPID_PUBLIC_KEY__', process.env.VAPID_PUBLIC_KEY || '');
    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (err) {
    res.status(500).send('Could not load index.html');
  }
});

app.use(express.static(path.join(__dirname, 'public')));

// ─── Sheets helpers ───────────────────────────────────────────────────────────
function getSheetId() {
  const id = process.env.SHEET_ID;
  if (!id) throw new Error('SHEET_ID not set in .env');
  return id;
}

function sheetsUrl(range) {
  return `https://sheets.googleapis.com/v4/spreadsheets/${getSheetId()}/values/${encodeURIComponent(range)}`;
}

async function sheetsRead(range) {
  const token = await getAccessToken();
  const res = await fetch(sheetsUrl(range), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Sheets read failed: ${JSON.stringify(data)}`);
  return data.values || [];
}

async function sheetsWrite(range, values) {
  const token = await getAccessToken();
  const res = await fetch(`${sheetsUrl(range)}?valueInputOption=RAW`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ range, values }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Sheets write failed: ${JSON.stringify(data)}`);
  return data;
}

async function sheetsAppend(range, values) {
  const token = await getAccessToken();
  const res = await fetch(
    `${sheetsUrl(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ range, values }),
    }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(`Sheets append failed: ${JSON.stringify(data)}`);
  return data;
}

async function sheetsClear(range) {
  const token = await getAccessToken();
  const id = getSheetId();
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(range)}:clear`,
    { method: 'POST', headers: { Authorization: `Bearer ${token}` } }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(`Sheets clear failed: ${JSON.stringify(data)}`);
  return data;
}

// ─── Row parsers ──────────────────────────────────────────────────────────────
function rowToVolunteer(row) {
  return {
    volunteer_id:   row[0] || '',
    full_name:      row[1] || '',
    role:           row[2] || '',
    phone_number:   row[3] || '',
    current_status: row[4] || '',
    last_updated:   row[5] || '',
  };
}

async function getAllVolunteers() {
  const rows = await sheetsRead('CurrentPresence!A2:F');
  return rows.map(rowToVolunteer).filter(v => v.volunteer_id !== '');
}

function rowToSubscription(row) {
  return {
    volunteer_id:      row[0] || '',
    subscription_json: row[1] || '',
    device:            row[2] || '',
    registered_at:     row[3] || '',
  };
}

async function getAllSubscriptions() {
  const rows = await sheetsRead('PushSubscriptions!A2:D');
  return rows.map(rowToSubscription).filter(s => s.volunteer_id !== '' && s.subscription_json !== '');
}

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get('/health', (req, res) => {
  res.json({ status: 'ok', sheet_id_set: !!process.env.SHEET_ID, vapid_set: !!process.env.VAPID_PUBLIC_KEY });
});

app.get('/api/ping', async (req, res) => {
  try {
    const token = await getAccessToken();
    res.json({ ok: true, token_preview: token.slice(0, 20) + '...' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/volunteers', async (req, res) => {
  try { res.json(await getAllVolunteers()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/available', async (req, res) => {
  try {
    const volunteers = await getAllVolunteers();
    const available = volunteers.filter(v => v.current_status === 'Available');
    res.json({
      drivers:      available.filter(v => v.role === 'Fire Truck Driver'),
      firefighters: available.filter(v => v.role === 'Firefighter'),
      paramedics:   available.filter(v => v.role === 'Paramedic'),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/volunteer/:id', async (req, res) => {
  try {
    const volunteers = await getAllVolunteers();
    const volunteer = volunteers.find(v => v.volunteer_id.toLowerCase() === req.params.id.toLowerCase());
    if (!volunteer) return res.status(404).json({ error: `Volunteer '${req.params.id}' not found` });
    res.json(volunteer);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/status', async (req, res) => {
  try {
    const { volunteer_id, new_status } = req.body;
    if (!volunteer_id || !new_status) return res.status(400).json({ error: 'volunteer_id and new_status are required' });
    if (!['Available', 'Away'].includes(new_status)) return res.status(400).json({ error: "new_status must be 'Available' or 'Away'" });

    const volunteers = await getAllVolunteers();
    const idx = volunteers.findIndex(v => v.volunteer_id.toLowerCase() === volunteer_id.toLowerCase());
    if (idx === -1) return res.status(404).json({ error: `Volunteer '${volunteer_id}' not found` });

    const volunteer = volunteers[idx];
    const sheetRow = idx + 2;
    const now = new Date().toISOString();

    await sheetsWrite(`CurrentPresence!E${sheetRow}:F${sheetRow}`, [[new_status, now]]);
    await sheetsAppend('HistoryLog!A:F', [[
      crypto.randomUUID(), volunteer.volunteer_id, volunteer.full_name,
      volunteer.role, new_status, now,
    ]]);

    res.json({ success: true, volunteer: { ...volunteer, current_status: new_status, last_updated: now } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/last-alert — returns the most recent recruit alert
app.get('/api/last-alert', async (req, res) => {
  try {
    const rows = await sheetsRead('AlertLog!A2:D');
    if (!rows || rows.length === 0) return res.json({ alert: null });
    const last = rows[rows.length - 1];
    res.json({
      alert: {
        message:   last[0] || '',
        sent_by:   last[1] || 'מפקד',
        timestamp: last[2] || '',
        sent:      last[3] || '0',
      },
    });
  } catch (err) {
    // If AlertLog tab doesn't exist yet, return null gracefully
    res.json({ alert: null });
  }
});

// POST /api/subscribe
app.post('/api/subscribe', async (req, res) => {
  try {
    const { volunteer_id, subscription, device } = req.body;
    if (!volunteer_id || !subscription) return res.status(400).json({ error: 'volunteer_id and subscription are required' });

    const existing = await getAllSubscriptions();
    const alreadyExists = existing.some(
      s => s.volunteer_id === volunteer_id && s.subscription_json.includes(subscription.endpoint)
    );
    if (alreadyExists) return res.json({ ok: true, message: 'Already subscribed' });

    await sheetsAppend('PushSubscriptions!A:D', [[
      volunteer_id, JSON.stringify(subscription), device || 'unknown', new Date().toISOString(),
    ]]);
    console.log(`🔔 New push subscription: ${volunteer_id}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/unsubscribe — remove all subscriptions for a volunteer
app.post('/api/unsubscribe', async (req, res) => {
  try {
    const { volunteer_id } = req.body;
    if (!volunteer_id) return res.status(400).json({ error: 'volunteer_id is required' });

    const all = await getAllSubscriptions();
    const remaining = all.filter(s => s.volunteer_id !== volunteer_id);

    await sheetsClear('PushSubscriptions!A2:D1000');
    if (remaining.length > 0) {
      await sheetsAppend('PushSubscriptions!A:D', remaining.map(s => [
        s.volunteer_id, s.subscription_json, s.device, s.registered_at,
      ]));
    }
    console.log(`🔕 Unsubscribed: ${volunteer_id}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/recruit
app.post('/api/recruit', async (req, res) => {
  try {
    if (!process.env.VAPID_PUBLIC_KEY) return res.status(500).json({ error: 'VAPID keys not configured' });

    const { message, sent_by } = req.body;
    const alertMessage = message || 'יש אירוע! בדוק זמינותך';
    const payload = JSON.stringify({
      title: '🚨 כוננות — חירום',
      body: alertMessage,
      icon: '/icon-192.svg',
      badge: '/icon-192.svg',
      tag: 'recruit-alert',
      renotify: true,
      requireInteraction: true,
      data: { url: '/index.html' },
    });

    const subscriptions = await getAllSubscriptions();
    if (subscriptions.length === 0) return res.json({ ok: true, sent: 0, failed: 0, message: 'No subscribers yet' });

    let sent = 0;
    let failed = 0;
    const expiredEndpoints = [];

    await Promise.all(subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(JSON.parse(sub.subscription_json), payload);
        sent++;
      } catch (err) {
        failed++;
        if (err.statusCode === 410) expiredEndpoints.push(sub.subscription_json);
        console.warn(`Push failed for ${sub.volunteer_id}:`, err.message);
      }
    }));

    // Log the alert to AlertLog sheet
    const now = new Date().toISOString();
    await sheetsAppend('AlertLog!A:D', [[
      alertMessage,
      sent_by || 'מפקד',
      now,
      String(sent),
    ]]);

    // Clean expired subscriptions
    if (expiredEndpoints.length > 0) {
      const all = await getAllSubscriptions();
      const active = all.filter(s => !expiredEndpoints.includes(s.subscription_json));
      await sheetsClear('PushSubscriptions!A2:D1000');
      if (active.length > 0) {
        await sheetsAppend('PushSubscriptions!A:D', active.map(s => [
          s.volunteer_id, s.subscription_json, s.device, s.registered_at,
        ]));
      }
    }

    console.log(`🚨 Recruit alert sent: ${sent} success, ${failed} failed`);
    res.json({ ok: true, sent, failed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /setup-sheets
app.post('/setup-sheets', async (req, res) => {
  try {
    await sheetsWrite('CurrentPresence!A1:F1', [['Volunteer_ID','Full_Name','Role','Phone_Number','Current_Status','Last_Updated']]);
    await sheetsWrite('HistoryLog!A1:F1', [['Log_ID','Volunteer_ID','Full_Name','Role','Status_Changed_To','Timestamp']]);
    res.json({ ok: true, message: 'Sheet headers initialised.' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /seed-real-volunteers
app.post('/seed-real-volunteers', async (req, res) => {
  try {
    await sheetsClear('CurrentPresence!A2:F1000');
    const now = new Date().toISOString();
    await sheetsAppend('CurrentPresence!A2', [
      ['VOL001','אורי שנורמן',   'Fire Truck Driver','052-3202589','Away',now],
      ['VOL002','מיקי וייס',     'Fire Truck Driver','052-8345957','Away',now],
      ['VOL003','גלעד תלם',      'Fire Truck Driver','054-3378173','Away',now],
      ['VOL004','ברוך דודי',     'Fire Truck Driver','054-6800190','Away',now],
      ['VOL005','עידו גרדי',     'Firefighter',      '052-6345896','Away',now],
      ['VOL006','עידן גוטיארז',  'Paramedic',        '054-7731810','Away',now],
      ['VOL007','עירא יפעה',     'Firefighter',      '052-8345737','Away',now],
      ['VOL008','ינון יבור',     'Firefighter',      '052-8345965','Away',now],
      ['VOL009','שי שובל',       'Firefighter',      '054-7884231','Away',now],
      ['VOL010','עפר שובל',      'Paramedic',        '052-8345834','Away',now],
      ['VOL011','שגיא דינר',     'Firefighter',      '054-4848045','Away',now],
      ['VOL012','זיו יוחנן',     'Firefighter',      '052-6894584','Away',now],
      ['VOL013','דרור יפעה',     'Firefighter',      '050-6927649','Away',now],
      ['VOL014','רז משה',        'Firefighter',      '052-7715442','Away',now],
      ['VOL015','לואיס בריאנטוס','Firefighter',      '054-5201725','Away',now],
      ['VOL016','רון גרוס',      'Firefighter',      '052-9246586','Away',now],
    ]);
    res.json({ ok: true, message: '16 real volunteers loaded.' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  const sheetId = process.env.SHEET_ID;
  console.log(`🚒 Firefighter app running on port ${PORT}`);
  console.log(`📋 Sheet ID: ${sheetId ? sheetId.slice(0, 8) + '...' : 'NOT SET'}`);
});
