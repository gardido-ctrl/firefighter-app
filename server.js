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

const SHEETS_API = process.env.SHEETS_API_BASE || 'https://sheets.googleapis.com';

function sheetsUrl(range) {
  return `${SHEETS_API}/v4/spreadsheets/${getSheetId()}/values/${encodeURIComponent(range)}`;
}

async function sheetsMeta() {
  const token = await getAccessToken();
  const res = await fetch(`${SHEETS_API}/v4/spreadsheets/${getSheetId()}?fields=sheets.properties(sheetId,title)`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Sheets metadata failed: ${JSON.stringify(data)}`);
  return (data.sheets || []).map(s => s.properties);
}

async function sheetsBatchUpdate(requests) {
  const token = await getAccessToken();
  const res = await fetch(`${SHEETS_API}/v4/spreadsheets/${getSheetId()}:batchUpdate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Sheets batchUpdate failed: ${JSON.stringify(data)}`);
  return data;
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


// ─── Schema (adds the Friday-drill columns/tabs once, never touches data) ─────
const PRESENCE_HEADERS = ['Volunteer_ID','Full_Name','Role','Phone_Number','Current_Status','Last_Updated',
                          'Friday_Signup','Friday_Response','Last_Training'];
const TABS = {
  TrainingLog:      ['Date','Volunteer_ID','Full_Name','Response','Timestamp'],
  TrainingSessions: ['Date','Push_Sent_At','Recipients_Sent'],
  DrillPlans:       ['Date','Goal','Updated_At'],
};

async function ensureSchema() {
  const existing = new Set((await sheetsMeta()).map(p => p.title));
  const missing = Object.keys(TABS).filter(t => !existing.has(t));
  if (missing.length) {
    await sheetsBatchUpdate(missing.map(title => ({ addSheet: { properties: { title } } })));
    console.log(`📄 Created tabs: ${missing.join(', ')}`);
  }
  const presenceHeader = (await sheetsRead('CurrentPresence!G1:I1'))[0] || [];
  if (presenceHeader.length < 3) await sheetsWrite('CurrentPresence!G1:I1', [PRESENCE_HEADERS.slice(6)]);
  for (const [tab, headers] of Object.entries(TABS)) {
    const end = String.fromCharCode(64 + headers.length);
    const row = (await sheetsRead(`${tab}!A1:${end}1`))[0] || [];
    if (row.length === 0) await sheetsWrite(`${tab}!A1:${end}1`, [headers]);
  }
}

// ─── Israel-time helpers ──────────────────────────────────────────────────────
const TZ = 'Asia/Jerusalem';
const DRILL_WEEKDAY   = Number(process.env.DRILL_WEEKDAY ?? 5);          // 5 = Friday
const DRILL_PUSH_TIME = process.env.DRILL_PUSH_TIME || '07:30';          // Israel time
const DRILL_CUTOFF    = process.env.DRILL_CUTOFF || '13:00';             // after this, "coming" = next week

function ilNow(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(d).map(p => [p.type, p.value]));
  const weekday = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hm: `${parts.hour}:${parts.minute}`, weekday };
}

function addDays(isoDate, n) {
  const t = Date.UTC(+isoDate.slice(0, 4), +isoDate.slice(5, 7) - 1, +isoDate.slice(8, 10)) + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

// The drill a volunteer can sign up for / respond to right now
function comingDrillDate(now = ilNow()) {
  if (now.weekday === DRILL_WEEKDAY && now.hm < DRILL_CUTOFF) return now.date;
  const diff = ((DRILL_WEEKDAY - now.weekday + 7) % 7) || 7;
  return addDays(now.date, diff);
}

function isDrillDayNow(now = ilNow()) {
  return now.weekday === DRILL_WEEKDAY && now.hm < DRILL_CUTOFF;
}

// ─── Row parsers ──────────────────────────────────────────────────────────────
function rowToVolunteer(row) {
  return {
    volunteer_id:    row[0] || '',
    full_name:       row[1] || '',
    role:            row[2] || '',
    phone_number:    row[3] || '',
    current_status:  row[4] || '',
    last_updated:    row[5] || '',
    friday_signup:   row[6] || '',
    friday_response: row[7] || '',
    last_training:   row[8] || '',
  };
}

async function getAllVolunteers() {
  const rows = await sheetsRead('CurrentPresence!A2:I');
  return rows.map(rowToVolunteer).filter(v => v.volunteer_id !== '');
}

async function findVolunteerRow(volunteerId) {
  const volunteers = await getAllVolunteers();
  const idx = volunteers.findIndex(v => v.volunteer_id.toLowerCase() === String(volunteerId).toLowerCase());
  if (idx === -1) return null;
  return { volunteer: volunteers[idx], sheetRow: idx + 2 };
}

// Adds what the client needs to render the Friday card
function withDrill(v) {
  const now = ilNow();
  const coming = comingDrillDate(now);
  return {
    ...v,
    drill: {
      date: coming,
      is_today: isDrillDayNow(now) && coming === now.date,
      signed_up: v.friday_signup === coming,
      response: v.friday_signup === coming ? v.friday_response : '',
      last_training: v.last_training,
      days_since_training: v.last_training ? daysBetween(v.last_training, now.date) : null,
      push_time: DRILL_PUSH_TIME,
    },
  };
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

function endpointOf(sub) {
  try { return JSON.parse(sub.subscription_json).endpoint || ''; } catch (_) { return ''; }
}

// Deletes matching subscription rows in place (no clear-and-rewrite, so nothing else is lost)
async function deleteSubscriptions(shouldDelete) {
  const rows = await sheetsRead('PushSubscriptions!A2:D');
  const indexes = rows
    .map((row, i) => ({ sub: rowToSubscription(row), i }))
    .filter(({ sub }) => sub.volunteer_id !== '' && shouldDelete(sub))
    .map(({ i }) => i + 1)                       // 0-based sheet row index (row 1 = header = index 0)
    .sort((a, b) => b - a);                      // bottom-up so indexes stay valid
  if (indexes.length === 0) return 0;
  const sheet = (await sheetsMeta()).find(p => p.title === 'PushSubscriptions');
  await sheetsBatchUpdate(indexes.map(i => ({
    deleteDimension: { range: { sheetId: sheet.sheetId, dimension: 'ROWS', startIndex: i, endIndex: i + 1 } },
  })));
  return indexes.length;
}

// Sends one push per subscription. payloadFor(sub) lets each device get its own volunteer_id.
// TTL: an alert that can't be delivered within the window is dropped rather than arriving hours late.
async function sendPushes(subscriptions, payloadFor, { ttl, urgency = 'high' }) {
  let sent = 0, failed = 0;
  const expired = new Set();
  await Promise.all(subscriptions.map(async sub => {
    try {
      await webpush.sendNotification(JSON.parse(sub.subscription_json), JSON.stringify(payloadFor(sub)), { TTL: ttl, urgency });
      sent++;
    } catch (err) {
      failed++;
      if (err.statusCode === 404 || err.statusCode === 410) expired.add(endpointOf(sub));
      console.warn(`Push failed for ${sub.volunteer_id}:`, err.message);
    }
  }));
  if (expired.size) {
    try { await deleteSubscriptions(s => expired.has(endpointOf(s))); }
    catch (err) { console.warn('Expired-subscription cleanup failed:', err.message); }
  }
  return { sent, failed };
}

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get('/health', (req, res) => {
  res.json({ status: 'ok', sheet_id_set: !!process.env.SHEET_ID, vapid_set: !!process.env.VAPID_PUBLIC_KEY });
});

app.get('/api/volunteers', async (req, res) => {
  try { res.json(await getAllVolunteers()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/available', async (req, res) => {
  try {
    const volunteers = await getAllVolunteers();
    const today = ilNow().date;
    const available = volunteers
      .filter(v => v.current_status === 'Available')
      .map(v => ({ ...v, days_since_training: v.last_training ? daysBetween(v.last_training, today) : null }));
    res.json({
      drivers:      available.filter(v => v.role === 'Fire Truck Driver'),
      firefighters: available.filter(v => v.role === 'Firefighter'),
      paramedics:   available.filter(v => v.role === 'Paramedic'),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/volunteer/:id', async (req, res) => {
  try {
    const found = await findVolunteerRow(req.params.id);
    if (!found) return res.status(404).json({ error: `Volunteer '${req.params.id}' not found` });
    res.json(withDrill(found.volunteer));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/status', async (req, res) => {
  try {
    const { volunteer_id, new_status } = req.body;
    if (!volunteer_id || !new_status) return res.status(400).json({ error: 'volunteer_id and new_status are required' });
    if (!['Available', 'Away'].includes(new_status)) return res.status(400).json({ error: "new_status must be 'Available' or 'Away'" });

    const found = await findVolunteerRow(volunteer_id);
    if (!found) return res.status(404).json({ error: `Volunteer '${volunteer_id}' not found` });
    const { volunteer, sheetRow } = found;
    const now = new Date().toISOString();

    await sheetsWrite(`CurrentPresence!E${sheetRow}:F${sheetRow}`, [[new_status, now]]);
    await sheetsAppend('HistoryLog!A:F', [[
      crypto.randomUUID(), volunteer.volunteer_id, volunteer.full_name,
      volunteer.role, new_status, now,
    ]]);

    res.json({ success: true, volunteer: withDrill({ ...volunteer, current_status: new_status, last_updated: now }) });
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
    console.warn('last-alert failed:', err.message);
    res.json({ alert: null });
  }
});

// POST /api/subscribe
app.post('/api/subscribe', async (req, res) => {
  try {
    const { volunteer_id, subscription, device } = req.body;
    if (!volunteer_id || !subscription || !subscription.endpoint) {
      return res.status(400).json({ error: 'volunteer_id and subscription are required' });
    }

    const existing = await getAllSubscriptions();
    if (existing.some(s => s.volunteer_id === volunteer_id && endpointOf(s) === subscription.endpoint)) {
      return res.json({ ok: true, message: 'Already subscribed' });
    }
    // Same device previously registered to someone else (shared phone) → move it to this volunteer
    if (existing.some(s => endpointOf(s) === subscription.endpoint)) {
      await deleteSubscriptions(s => endpointOf(s) === subscription.endpoint);
    }

    await sheetsAppend('PushSubscriptions!A:D', [[
      volunteer_id, JSON.stringify(subscription), device || 'unknown', new Date().toISOString(),
    ]]);
    console.log(`🔔 New push subscription: ${volunteer_id}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/unsubscribe — { volunteer_id, endpoint? }
// With endpoint: removes only this device. Without: removes all of the volunteer's devices.
app.post('/api/unsubscribe', async (req, res) => {
  try {
    const { volunteer_id, endpoint } = req.body;
    if (!volunteer_id) return res.status(400).json({ error: 'volunteer_id is required' });
    const removed = await deleteSubscriptions(s =>
      s.volunteer_id === volunteer_id && (!endpoint || endpointOf(s) === endpoint));
    console.log(`🔕 Unsubscribed: ${volunteer_id} (${removed} device${removed === 1 ? '' : 's'})`);
    res.json({ ok: true, removed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/recruit — open to everyone by design
app.post('/api/recruit', async (req, res) => {
  try {
    if (!process.env.VAPID_PUBLIC_KEY) return res.status(500).json({ error: 'VAPID keys not configured' });

    const { message, sent_by } = req.body;
    const alertMessage = String(message || 'יש אירוע! בדוק זמינותך').slice(0, 200);

    const subscriptions = await getAllSubscriptions();
    if (subscriptions.length === 0) return res.json({ ok: true, sent: 0, failed: 0, message: 'No subscribers yet' });

    const { sent, failed } = await sendPushes(subscriptions, sub => ({
      type: 'recruit',
      title: '🚨 כוננות — חירום',
      body: alertMessage,
      icon: '/icon-192.svg',
      badge: '/icon-192.svg',
      tag: 'recruit-alert',
      renotify: true,
      requireInteraction: true,
      data: { url: '/index.html', volunteer_id: sub.volunteer_id },
    }), { ttl: 15 * 60 });

    await sheetsAppend('AlertLog!A:D', [[alertMessage, sent_by || 'מפקד', new Date().toISOString(), String(sent)]]);

    console.log(`🚨 Recruit alert sent: ${sent} success, ${failed} failed`);
    res.json({ ok: true, sent, failed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Friday drill ─────────────────────────────────────────────────────────────

// POST /api/training/signup — { volunteer_id, signed_up: true|false } for the coming drill
app.post('/api/training/signup', async (req, res) => {
  try {
    const { volunteer_id, signed_up } = req.body;
    if (!volunteer_id || typeof signed_up !== 'boolean') {
      return res.status(400).json({ error: 'volunteer_id and signed_up (boolean) are required' });
    }
    const found = await findVolunteerRow(volunteer_id);
    if (!found) return res.status(404).json({ error: `Volunteer '${volunteer_id}' not found` });
    const { volunteer, sheetRow } = found;
    const coming = comingDrillDate();

    const signup = signed_up ? coming : '';
    const response = signed_up && volunteer.friday_signup === coming ? volunteer.friday_response : '';
    await sheetsWrite(`CurrentPresence!G${sheetRow}:H${sheetRow}`, [[signup, response]]);

    res.json({ ok: true, volunteer: withDrill({ ...volunteer, friday_signup: signup, friday_response: response }) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Last drill each volunteer actually attended, from the log (last answer per drill wins)
function attendanceFromLog(rows) {
  const final = new Map();                                  // `${date}|${id}` → response
  for (const r of rows) if (r[0] && r[1]) final.set(`${r[0]}|${r[1].toLowerCase()}`, r[3]);
  const lastByVolunteer = new Map();
  let lastTeam = '';
  for (const [key, response] of final) {
    if (response !== 'Going') continue;
    const [date, id] = key.split('|');
    if (!lastByVolunteer.has(id) || lastByVolunteer.get(id) < date) lastByVolunteer.set(id, date);
    if (date > lastTeam) lastTeam = date;
  }
  return { lastByVolunteer, lastTeam };
}

// Goal / instructions for a drill (DrillPlans tab, append-only: the latest row for a date wins)
async function getDrillGoal(date) {
  const rows = await sheetsRead('DrillPlans!A2:C').catch(() => []);
  let goal = '';
  for (const r of rows) if (r[0] === date) goal = r[1] || '';
  return goal;
}

// POST /api/training/goal — { goal } for the coming drill (dashboard; open like recruit)
app.post('/api/training/goal', async (req, res) => {
  try {
    const goal = String(req.body.goal ?? '').trim().slice(0, 300);
    const date = comingDrillDate();
    await sheetsAppend('DrillPlans!A:C', [[date, goal, new Date().toISOString()]]);
    res.json({ ok: true, drill_date: date, goal });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/training/respond — { volunteer_id, response: 'Going' | 'Not going' }  (drill day only)
app.post('/api/training/respond', async (req, res) => {
  try {
    const { volunteer_id, response } = req.body;
    if (!volunteer_id || !['Going', 'Not going'].includes(response)) {
      return res.status(400).json({ error: "volunteer_id and response ('Going' or 'Not going') are required" });
    }
    const now = ilNow();
    if (!isDrillDayNow(now)) return res.status(409).json({ error: 'אפשר לענות רק ביום הרענון' });

    const found = await findVolunteerRow(volunteer_id);
    if (!found) return res.status(404).json({ error: `Volunteer '${volunteer_id}' not found` });
    const { volunteer, sheetRow } = found;

    await sheetsAppend('TrainingLog!A:E', [[now.date, volunteer.volunteer_id, volunteer.full_name, response, new Date().toISOString()]]);
    const log = await sheetsRead('TrainingLog!A2:E');
    const lastTraining = attendanceFromLog(log).lastByVolunteer.get(volunteer.volunteer_id.toLowerCase()) || '';

    // Answering counts as signing up for today, even if they hadn't toggled it
    await sheetsWrite(`CurrentPresence!G${sheetRow}:I${sheetRow}`, [[now.date, response, lastTraining]]);

    res.json({ ok: true, volunteer: withDrill({ ...volunteer, friday_signup: now.date, friday_response: response, last_training: lastTraining }) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/training/summary — for the manager dashboard
app.get('/api/training/summary', async (req, res) => {
  try {
    const now = ilNow();
    const coming = comingDrillDate(now);
    const [volunteers, log, goal] = await Promise.all([
      getAllVolunteers(), sheetsRead('TrainingLog!A2:E').catch(() => []), getDrillGoal(coming),
    ]);
    const { lastByVolunteer, lastTeam } = attendanceFromLog(log);

    const roster = volunteers.map(v => {
      const last = lastByVolunteer.get(v.volunteer_id.toLowerCase()) || v.last_training || '';
      return {
        volunteer_id: v.volunteer_id,
        full_name: v.full_name,
        role: v.role,
        signed_up: v.friday_signup === coming,
        response: v.friday_signup === coming ? v.friday_response : '',
        last_training: last,
        days_since_training: last ? daysBetween(last, now.date) : null,
      };
    }).sort((a, b) => (b.days_since_training ?? 1e9) - (a.days_since_training ?? 1e9));

    res.json({
      drill_date: coming,
      is_today: isDrillDayNow(now) && coming === now.date,
      push_time: DRILL_PUSH_TIME,
      goal,
      last_team_training: lastTeam,
      days_since_team_training: lastTeam ? daysBetween(lastTeam, now.date) : null,
      signed_up: roster.filter(r => r.signed_up).length,
      going: roster.filter(r => r.response === 'Going').length,
      roster,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Friday-morning reminder: checks every minute; the TrainingSessions tab records that a
// drill's push went out, so a restart never sends it twice.
let drillPushInFlight = false;
let drillPushDoneFor = '';

async function maybeSendDrillPush() {
  if (drillPushInFlight || !process.env.VAPID_PUBLIC_KEY || !process.env.SHEET_ID) return;
  const now = ilNow();
  if (!isDrillDayNow(now) || now.hm < DRILL_PUSH_TIME || drillPushDoneFor === now.date) return;

  drillPushInFlight = true;
  try {
    const sessions = await sheetsRead('TrainingSessions!A2:C');
    if (sessions.some(r => r[0] === now.date && r[1])) { drillPushDoneFor = now.date; return; }

    const signedUp = new Set((await getAllVolunteers())
      .filter(v => v.friday_signup === now.date && !v.friday_response)
      .map(v => v.volunteer_id));
    const subs = (await getAllSubscriptions()).filter(s => signedUp.has(s.volunteer_id));
    const goal = await getDrillGoal(now.date);

    const { sent, failed } = subs.length ? await sendPushes(subs, sub => ({
      type: 'drill',
      title: '🛠️ רענון ופתיחת צירים — היום',
      body: goal ? `🎯 ${goal}\nמגיע?` : 'נרשמת לרענון ופתיחת צירים הבוקר. מגיע?',
      icon: '/icon-192.svg',
      badge: '/icon-192.svg',
      tag: `drill-${now.date}`,
      requireInteraction: true,
      actions: [
        { action: 'drill_going',     title: '✅ מגיע' },
        { action: 'drill_not_going', title: '❌ לא מגיע' },
      ],
      data: { url: '/index.html?drill=1', volunteer_id: sub.volunteer_id },
    }), { ttl: 4 * 3600, urgency: 'normal' }) : { sent: 0, failed: 0 };

    await sheetsAppend('TrainingSessions!A:C', [[now.date, new Date().toISOString(), String(sent)]]);
    drillPushDoneFor = now.date;
    console.log(`🛠️ Drill reminder ${now.date}: ${sent} sent, ${failed} failed (${signedUp.size} signed up)`);
  } catch (err) {
    console.warn('Drill reminder failed (will retry next minute):', err.message);
  } finally {
    drillPushInFlight = false;
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, async () => {
  const sheetId = process.env.SHEET_ID;
  console.log(`🚒 Firefighter app running on port ${PORT}`);
  console.log(`📋 Sheet ID: ${sheetId ? sheetId.slice(0, 8) + '...' : 'NOT SET'}`);
  console.log(`🛠️ Drill: weekday ${DRILL_WEEKDAY}, reminder ${DRILL_PUSH_TIME} ${TZ}, coming drill ${comingDrillDate()}`);
  if (sheetId) {
    try { await ensureSchema(); } catch (err) { console.warn('Schema check failed:', err.message); }
  }
  setInterval(maybeSendDrillPush, 60 * 1000);
  maybeSendDrillPush();
});

