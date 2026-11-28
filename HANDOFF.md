# כבאות כפה"ש — Volunteer Firefighter Presence App · Handoff

A mobile-first PWA for a kibbutz volunteer fire station. Volunteers flip an **Available / Away** switch; managers see a live roster and can fire an emergency **push alert** to everyone with one tap.

- **Live:** https://firefighter-app-production.up.railway.app/
- **Volunteer app:** `/` (or `/index.html`) · **Manager dashboard:** `/dashboard.html`
- **Stack:** Node.js + Express on Railway · Google Sheets as the database (direct REST calls, no SDK) · vanilla HTML/CSS/JS PWA · Web Push (VAPID) via `web-push`
- **Roster:** 16 volunteers, three roles — `Fire Truck Driver`, `Firefighter`, `Paramedic`
- **Status:** feature-complete v1, deployed and working. Real-world feedback loop in progress.

---

## 1. Features

| Area | What it does |
|---|---|
| Volunteer login | Type a Volunteer ID (`VOL001`…`VOL016`); remembered in `localStorage` for auto-login |
| Presence toggle | Pill switch, Hebrew + English labels, optimistic UI with spinner, snaps back on API failure |
| Last alert card | Shows the most recent recruit message, who sent it, and when (reads `AlertLog`) |
| Settings sheet | ⚙️ gear → bottom sheet with notifications on/off (subscribe / unsubscribe), handles "blocked" state |
| Dashboard KPIs | Live counts of available Drivers / Firefighters / Paramedics, auto-refresh every 30 s |
| Dashboard roster | Named cards + click-to-call (`tel:`) for available **Drivers** and **Firefighters**. **Paramedics are count-only by design** |
| Recruit | 🚨 button → confirm sheet with optional custom message → web push to all subscribers; logs to `AlertLog` |
| Notification actions | Lock-screen buttons ✅ זמין / ❌ לא זמין (see Known limitations) |
| History | Every status change appended to `HistoryLog` for retroactive coverage audits |

**Role rule:** a person with both driver and paramedic qualifications is assigned **Fire Truck Driver** (driver takes priority).

---

## 2. Architecture

```
 Volunteer phone (PWA, sw.js)          Manager phone (dashboard.html)
        │  fetch /api/*                        │  fetch /api/*  (poll 30s)
        ▼                                      ▼
 ┌────────────────────── Express server (Railway) ──────────────────────┐
 │  serves /public · injects VAPID public key into index.html          │
 │  auth.js: service-account JWT (RS256, node crypto) → OAuth token    │
 │  web-push: sends VAPID-signed notifications                          │
 └───────────────┬──────────────────────────────────────┬───────────────┘
                 │ Sheets REST v4                        │ Web Push
                 ▼                                       ▼
   Google Sheet (4 tabs)                  Browser push services (FCM / APNs / Mozilla)
```

### Google Sheet — spreadsheet "Firefighter Presence"

Tab names must match exactly. Share the sheet with the service-account email as **Editor**.

| Tab | Columns (row 1 = headers) |
|---|---|
| `CurrentPresence` | `Volunteer_ID` · `Full_Name` · `Role` · `Phone_Number` · `Current_Status` · `Last_Updated` |
| `HistoryLog` | `Log_ID` · `Volunteer_ID` · `Full_Name` · `Role` · `Status_Changed_To` · `Timestamp` |
| `PushSubscriptions` | `Volunteer_ID` · `Subscription_JSON` · `Device` · `Registered_At` |
| `AlertLog` | `Message` · `Sent_By` · `Timestamp` · `Recipients_Sent` |

- `Role` must be exactly `Fire Truck Driver`, `Firefighter`, or `Paramedic`.
- `Current_Status` is `Available` or `Away`. Timestamps are ISO 8601 UTC.
- **Add a volunteer:** append a row to `CurrentPresence` (next ID, status `Away`). No code change needed.

### API

| Method | Route | Purpose |
|---|---|---|
| GET | `/health` | Liveness + whether `SHEET_ID` / VAPID are set |
| GET | `/api/ping` | Verifies Google auth works |
| GET | `/api/volunteers` | All volunteers |
| GET | `/api/available` | `{ drivers, firefighters, paramedics }` — Available only |
| GET | `/api/volunteer/:id` | One volunteer (case-insensitive ID) |
| POST | `/api/status` | `{ volunteer_id, new_status }` → updates `CurrentPresence` row, appends `HistoryLog` |
| GET | `/api/last-alert` | `{ alert: { message, sent_by, timestamp, sent } \| null }` |
| POST | `/api/subscribe` | `{ volunteer_id, subscription, device }` → saves push subscription (dedupes by endpoint) |
| POST | `/api/unsubscribe` | `{ volunteer_id }` → removes **all** that volunteer's subscriptions |
| POST | `/api/recruit` | `{ message?, sent_by? }` → pushes to every subscriber, logs to `AlertLog`, prunes expired (410) subscriptions |
| POST | `/setup-sheets` | One-time: writes headers for `CurrentPresence` + `HistoryLog` |
| POST | `/seed-real-volunteers` | **Destructive:** clears `CurrentPresence` and loads the 16 real volunteers (all `Away`) |

---

## 3. Setup from scratch

### 3.1 Google Cloud (one-time, manual)
1. Create a project at console.cloud.google.com and enable the **Google Sheets API**.
2. Create a **Service Account**, then Keys → Add key → JSON. Keep the file out of git.
3. Create the Google Sheet with the four tabs above; share it with the service account's `client_email` as Editor.
4. Copy the Sheet ID from the URL: `/spreadsheets/d/<SHEET_ID>/edit`.

### 3.2 VAPID keys (one-time)
```powershell
npx web-push generate-vapid-keys
```

### 3.3 Environment variables

| Variable | Value |
|---|---|
| `SHEET_ID` | Sheet ID from the URL |
| `SERVICE_ACCOUNT_EMAIL` | `client_email` from the service-account JSON |
| `SERVICE_ACCOUNT_PRIVATE_KEY` | `private_key` from the JSON (whole value incl. BEGIN/END lines) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | From the command above |
| `VAPID_EMAIL` | `mailto:you@example.com` |
| `PORT` | `3000` locally. **Do not set on Railway** — it injects its own |

Locally: copy `.env.example` → `.env` and fill it in. On Railway: Project → Variables.

### 3.4 Run locally (Windows / PowerShell)
```powershell
cd firefighter-app
npm install express --no-audit --no-fund
npm install node-fetch@2 --no-audit --no-fund
npm install dotenv --no-audit --no-fund
npm install web-push --no-audit --no-fund
node server.js
```
In a **second** terminal:
```powershell
Invoke-WebRequest -Method POST -Uri http://localhost:3000/setup-sheets -UseBasicParsing
Invoke-WebRequest -Method POST -Uri http://localhost:3000/seed-real-volunteers -UseBasicParsing
```
Then open http://localhost:3000 and http://localhost:3000/dashboard.html. After seeding, hard-refresh the Google Sheet (Ctrl+Shift+R) — it can look unchanged until you do.

> Push notifications and "Add to Home Screen" need **HTTPS**, so test those on the Railway URL, not localhost.

### 3.5 Deploy (Railway CLI, no git)
```powershell
npm install -g @railway/cli --no-audit --no-fund
railway login
railway init        # project name: firefighter-app
railway up          # redeploy after every change
railway domain      # shows the public URL
railway logs        # first stop when something is wrong
```
Set the env vars from 3.3 in the Railway dashboard **before** expecting Sheets to work. `.railwayignore` keeps `.env`, `service-account.json`, and `node_modules` out of the upload.

---

## 4. Gotchas (hard-won)

- **`node-fetch` must be v2** (`node-fetch@2`) — v3 is ESM-only and breaks `require` on Node 24.
- **Private-key newlines:** Railway/.env store the key with literal `\n`; `auth.js` restores them with `.replace(/\\n/g, '\n')`. If you ever see `Token exchange failed` or Dashboard "Server error 500", check the env vars first. Railway logs showing `Sheet ID: SHEET_ID...` means the variable holds the literal text `SHEET_ID`, not the ID.
- **`index.html` is served dynamically** by `server.js` so `__VAPID_PUBLIC_KEY__` can be injected at request time. Don't rely on `express.static` alone for `/`.
- **Android install needs real icon files.** `data:` URIs in `manifest.json` silently break "Add to Home Screen" — hence `icon-192.svg` / `icon-512.svg`.
- **One PWA per origin.** Chrome treats `/` and `/dashboard.html` as the same app, so a second manifest does not give a second home-screen icon. Decision taken: **one installed app**, with a "Manager view" link in the volunteer UI.
- **iOS push** works only after the PWA is added to the Home Screen (iOS 16.4+). Android works in-browser.
- **`npm install` can hang** — install packages one at a time with `--no-audit --no-fund`.
- **Port already in use:** `npx kill-port 3000`.
- **PowerShell:** `curl -X` doesn't work (it's `Invoke-WebRequest`); use `-Method POST -UseBasicParsing`. Run the server and the test commands in **separate terminals**.
- After copying a new `server.js`, **restart** the server — an old process keeps serving the old routes.

---

## 5. Known limitations & recommended next steps

Roughly in priority order. The first two matter before wider rollout.

1. **Manager endpoints are unauthenticated.** Anyone who knows the URL can open the dashboard, call `POST /api/recruit` (fires a real alert to everyone), or call `POST /seed-real-volunteers` (**wipes the roster**). Suggested minimum: a shared PIN/secret header on `/api/recruit`; remove or secret-protect `/setup-sheets` and `/seed-real-volunteers` now that setup is done.
2. **Rotate the VAPID keys.** The private key was pasted into a chat during setup. Generate a new pair, update Railway, redeploy; volunteers will need to re-enable alerts in ⚙️ Settings once. Treat the service-account JSON with the same care.
3. **Volunteer login is ID-only** (`VOL###`, guessable). Fine for a trusted group; consider phone-number login or a per-volunteer code.
4. **Who gets the alert:** `/api/recruit` pushes to **all subscribers**, available or not. The dashboard button label shows the *available* count, which can be misleading. Decide whether recruit should target everyone (to ask people to become available) or only `Available` volunteers, and align the label.
5. **`sent_by` is never populated** by the dashboard, so the last-alert card always says `מפקד`. Add a manager name field/login if attribution matters.
6. **Subscription cleanup rewrites the sheet** (`clear` + `append`) in `/api/unsubscribe` and in expired-subscription pruning. Concurrent writes could drop rows. Fine at 16 users; use row deletion via `batchUpdate` if it grows. Unsubscribing also removes *all* devices for that volunteer.
7. **Row-index writes:** `/api/status` reads all rows, finds the index, then writes by row number. If someone inserts/sorts rows in the sheet mid-flight, the wrong row could be updated. Avoid sorting `CurrentPresence` while the app is in use.
8. **Notification action buttons** (✅/❌) only apply the status if the app window is already open; otherwise tapping opens the app without changing status. iOS doesn't support notification actions.
9. **Vestigial file:** `dashboard-manifest.json` (and its `<link>` in `dashboard.html`) is unused since the one-PWA decision. Safe to delete both.
10. **Icons:** SVG icons worked for the final install flow; if Android install problems return, add PNG 192/512 (incl. a maskable variant).
11. Ideas raised but not built: alert history on the dashboard, admin screen to add/edit volunteers, scheduled availability windows, phone-number login.

---

## 6. File tree

```
firefighter-app/
├── server.js              Express API + static hosting + web-push
├── auth.js                Zero-dependency Google service-account JWT → access token
├── package.json
├── Procfile               web: node server.js
├── .railwayignore         excludes .env, service-account.json, node_modules
├── .env.example           (copy to .env locally — never commit .env)
├── HANDOFF.md             this file
└── public/
    ├── index.html         Volunteer PWA (login, toggle, last alert, settings sheet, push subscribe)
    ├── dashboard.html     Manager dashboard (KPIs, roster, recruit button)
    ├── sw.js              Service worker: push display + notification clicks
    ├── manifest.json      PWA manifest (installed app = כוננות)
    ├── dashboard-manifest.json   (unused — see 5.9)
    ├── icon-192.svg
    └── icon-512.svg
```

---

## 7. Full source

Copy each file into the path shown. `public/index.html` must keep the literal token `__VAPID_PUBLIC_KEY__` — the server replaces it on each request.

### `package.json`

```json
{
  "name": "firefighter-app",
  "version": "1.0.0",
  "description": "Volunteer firefighter presence PWA with emergency push alerts",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js"
  },
  "dependencies": {
    "dotenv": "^16.4.5",
    "express": "^4.18.2",
    "node-fetch": "^2.7.0",
    "web-push": "^3.6.7"
  }
}

```

### `.env.example`

```bash
SHEET_ID=
SERVICE_ACCOUNT_EMAIL=
SERVICE_ACCOUNT_PRIVATE_KEY=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_EMAIL=mailto:you@example.com
PORT=3000

```

### `Procfile`

```text
web: node server.js

```

### `.railwayignore`

```text
service-account.json
.env
node_modules

```

### `auth.js`

```js
const crypto = require('crypto');
const fetch = require('node-fetch');

let cachedToken = null;
let tokenExpiresAt = 0;

function base64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(JSON.stringify(input));
  return buf.toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);

  // Return cached token if still valid (with 60s buffer)
  if (cachedToken && now < tokenExpiresAt - 60) {
    return cachedToken;
  }

  const email = process.env.SERVICE_ACCOUNT_EMAIL;
  const rawKey = process.env.SERVICE_ACCOUNT_PRIVATE_KEY;

  if (!email || !rawKey) {
    throw new Error('SERVICE_ACCOUNT_EMAIL or SERVICE_ACCOUNT_PRIVATE_KEY not set in .env');
  }

  // Env vars often store newlines as literal "\n" (Railway, .env) — restore them
  const privateKey = rawKey.replace(/\\n/g, '\n');

  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  };

  const signingInput = `${base64url(header)}.${base64url(claim)}`;
  const signature = crypto.createSign('RSA-SHA256').update(signingInput).sign(privateKey);
  const jwt = `${signingInput}.${base64url(signature)}`;

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  const data = await response.json();
  if (!response.ok) throw new Error(`Token exchange failed: ${JSON.stringify(data)}`);

  cachedToken = data.access_token;
  tokenExpiresAt = now + (data.expires_in || 3600);
  return cachedToken;
}

module.exports = { getAccessToken };

```

### `server.js`

```js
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

```

### `public/sw.js`

```js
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

```

### `public/manifest.json`

```json
{
  "name": "Firefighters — כוננות",
  "short_name": "כוננות",
  "description": "Volunteer firefighter presence reporting",
  "start_url": "/index.html",
  "display": "standalone",
  "orientation": "portrait",
  "theme_color": "#e63946",
  "background_color": "#1a1a2e",
  "icons": [
    {
      "src": "/icon-192.svg",
      "sizes": "192x192",
      "type": "image/svg+xml",
      "purpose": "any"
    },
    {
      "src": "/icon-512.svg",
      "sizes": "512x512",
      "type": "image/svg+xml",
      "purpose": "maskable"
    }
  ]
}

```

### `public/dashboard-manifest.json`

```json
{
  "name": "Firefighters — מפקד",
  "short_name": "מפקד",
  "description": "Live firefighter roster for managers",
  "start_url": "/dashboard.html",
  "display": "standalone",
  "orientation": "portrait",
  "theme_color": "#1a1a2e",
  "background_color": "#1a1a2e",
  "icons": [
    {
      "src": "/icon-192.svg",
      "sizes": "192x192",
      "type": "image/svg+xml",
      "purpose": "any"
    },
    {
      "src": "/icon-512.svg",
      "sizes": "512x512",
      "type": "image/svg+xml",
      "purpose": "maskable"
    }
  ]
}

```

### `public/icon-192.svg`

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">
  <rect width="192" height="192" rx="40" fill="#e63946"/>
  <text y="145" x="20" font-size="140">🔥</text>
</svg>

```

### `public/icon-512.svg`

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="100" fill="#e63946"/>
  <text y="390" x="50" font-size="380">🔥</text>
</svg>

```

### `public/index.html`

```html
<!DOCTYPE html>
<html lang="he">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <meta name="theme-color" content="#e63946">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="apple-mobile-web-app-title" content="כוננות">
  <link rel="manifest" href="/manifest.json">
  <link rel="apple-touch-icon" href="/icon-192.svg">
  <title>כוננות — Firefighter Status</title>
  <style>
    * { margin:0; padding:0; box-sizing:border-box; -webkit-tap-highlight-color:transparent; }

    html, body {
      height: 100%;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #1a1a2e;
      color: #fff;
      overflow: hidden;
    }

    /* ── Login ───────────────────────────────────── */
    #login-screen {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      padding: 32px 24px;
      gap: 24px;
    }

    .app-icon { font-size: 64px; line-height: 1; }
    .app-title { font-size: 22px; font-weight: 700; text-align: center; }
    .app-subtitle { font-size: 14px; color: rgba(255,255,255,0.5); text-align: center; }

    .login-card {
      background: rgba(255,255,255,0.07);
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 20px;
      padding: 28px 24px;
      width: 100%;
      max-width: 360px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .login-label { font-size: 13px; color: rgba(255,255,255,0.6); font-weight: 500; }

    .login-input {
      width: 100%;
      padding: 16px 18px;
      border-radius: 14px;
      border: 1.5px solid rgba(255,255,255,0.15);
      background: rgba(255,255,255,0.08);
      color: #fff;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: 1px;
      outline: none;
      -webkit-appearance: none;
    }

    .login-input::placeholder { color: rgba(255,255,255,0.25); font-weight: 400; letter-spacing: 0; }
    .login-input:focus { border-color: rgba(255,255,255,0.45); }

    .login-btn {
      width: 100%;
      padding: 17px;
      border-radius: 14px;
      border: none;
      background: #e63946;
      color: #fff;
      font-size: 17px;
      font-weight: 700;
      cursor: pointer;
      transition: opacity 0.15s, transform 0.1s;
    }

    .login-btn:active { opacity: 0.85; transform: scale(0.98); }
    .login-btn:disabled { opacity: 0.5; }
    .login-error { font-size: 13px; color: #ff6b6b; text-align: center; min-height: 18px; }

    .manager-link {
      font-size: 13px;
      color: rgba(255,255,255,0.3);
      text-decoration: none;
      padding: 4px;
    }

    /* ── Main screen ─────────────────────────────── */
    #main-screen {
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      height: 100%;
      padding: 52px 24px 40px;
    }

    /* Top bar: name + gear icon */
    .top-bar {
      width: 100%;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      position: relative;
    }

    .volunteer-info {
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }

    .volunteer-name { font-size: 28px; font-weight: 700; direction: rtl; }
    .volunteer-role { font-size: 15px; color: rgba(255,255,255,0.5); font-weight: 500; }

    .gear-btn {
      position: absolute;
      right: 0;
      top: 0;
      background: rgba(255,255,255,0.08);
      border: 1px solid rgba(255,255,255,0.12);
      color: rgba(255,255,255,0.6);
      font-size: 18px;
      width: 38px; height: 38px;
      border-radius: 50%;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background 0.2s;
    }

    .gear-btn:active { background: rgba(255,255,255,0.16); }

    /* ── Toggle area ─────────────────────────────── */
    .toggle-area {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 28px;
      flex: 1;
      justify-content: center;
      width: 100%;
    }

    .status-text {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      min-height: 72px;
      justify-content: center;
    }

    .status-label {
      font-size: 36px;
      font-weight: 900;
      transition: color 0.4s;
      line-height: 1;
    }

    .status-label.available { color: #2ecc71; }
    .status-label.away      { color: #e63946; }

    .status-sublabel { font-size: 16px; color: rgba(255,255,255,0.4); line-height: 1; }

    .switch-wrap { display: flex; align-items: center; gap: 20px; }

    .switch-side-label {
      font-size: 14px; font-weight: 700;
      color: rgba(255,255,255,0.25);
      transition: color 0.3s;
      width: 64px; text-align: center;
    }

    .switch-side-label.active { color: #fff; }

    .switch {
      position: relative;
      width: 110px; height: 60px;
      cursor: pointer; flex-shrink: 0;
    }

    .switch input { opacity: 0; width: 0; height: 0; position: absolute; }

    .switch-track {
      position: absolute; inset: 0;
      border-radius: 60px;
      background: #e63946;
      transition: background 0.4s;
      box-shadow: 0 4px 24px rgba(0,0,0,0.35);
    }

    .switch input:checked + .switch-track { background: #2ecc71; }

    .switch-thumb {
      position: absolute;
      top: 6px; left: 6px;
      width: 48px; height: 48px;
      border-radius: 50%;
      background: #fff;
      transition: transform 0.4s cubic-bezier(0.34,1.56,0.64,1);
      box-shadow: 0 2px 8px rgba(0,0,0,0.3);
      display: flex; align-items: center; justify-content: center;
      font-size: 22px;
      pointer-events: none;
    }

    .switch input:checked ~ .switch-thumb { transform: translateX(50px); }
    .switch.loading { pointer-events: none; opacity: 0.6; }

    .switch.loading .switch-thumb::after {
      content: '';
      position: absolute; inset: 4px;
      border-radius: 50%;
      border: 3px solid rgba(0,0,0,0.15);
      border-top-color: #333;
      animation: spin 0.7s linear infinite;
    }

    @keyframes spin { to { transform: rotate(360deg); } }

    /* ── Last alert card ─────────────────────────── */
    #last-alert-card {
      display: none;
      background: rgba(230,57,70,0.1);
      border: 1px solid rgba(230,57,70,0.25);
      border-radius: 14px;
      padding: 12px 16px;
      width: 100%;
      max-width: 340px;
      flex-direction: column;
      gap: 4px;
    }

    .alert-card-title {
      font-size: 11px;
      font-weight: 700;
      color: rgba(230,57,70,0.8);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .alert-card-message {
      font-size: 14px;
      font-weight: 600;
      color: #fff;
      direction: rtl;
    }

    .alert-card-meta {
      font-size: 11px;
      color: rgba(255,255,255,0.35);
    }

    .last-updated { font-size: 12px; color: rgba(255,255,255,0.3); text-align: center; }
    .toggle-error { font-size: 13px; color: #ff6b6b; text-align: center; min-height: 18px; }

    /* ── Bottom bar ──────────────────────────────── */
    .bottom-bar {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      width: 100%;
    }

    .logout-btn {
      background: none;
      border: 1px solid rgba(255,255,255,0.15);
      color: rgba(255,255,255,0.4);
      font-size: 13px;
      padding: 10px 28px;
      border-radius: 20px;
      cursor: pointer;
    }

    .logout-btn:active { opacity: 0.6; }

    .dashboard-link {
      font-size: 12px;
      color: rgba(255,255,255,0.2);
      text-decoration: none;
      padding: 4px 12px;
      display: flex; align-items: center; gap: 5px;
    }

    /* ── Settings bottom sheet ───────────────────── */
    .sheet-overlay {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.6);
      z-index: 100;
      align-items: flex-end;
      justify-content: center;
    }

    .sheet-overlay.visible { display: flex; }

    .settings-sheet {
      background: #16213e;
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 24px 24px 0 0;
      padding: 12px 24px 40px;
      width: 100%;
      max-width: 480px;
      display: flex;
      flex-direction: column;
      gap: 0;
      animation: slideUp 0.25s ease-out;
    }

    @keyframes slideUp {
      from { transform: translateY(40px); opacity: 0; }
      to   { transform: translateY(0);    opacity: 1; }
    }

    .sheet-handle {
      width: 36px; height: 4px;
      background: rgba(255,255,255,0.2);
      border-radius: 2px;
      margin: 0 auto 20px;
    }

    .sheet-title {
      font-size: 18px;
      font-weight: 800;
      margin-bottom: 24px;
      text-align: center;
    }

    .setting-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 18px 0;
      border-bottom: 1px solid rgba(255,255,255,0.07);
      gap: 16px;
    }

    .setting-row:last-of-type { border-bottom: none; }

    .setting-info { display: flex; flex-direction: column; gap: 3px; }
    .setting-label { font-size: 16px; font-weight: 600; }
    .setting-sub { font-size: 12px; color: rgba(255,255,255,0.4); }

    /* Mini toggle for settings */
    .mini-switch {
      position: relative;
      width: 52px; height: 30px;
      cursor: pointer; flex-shrink: 0;
    }

    .mini-switch input { opacity: 0; width: 0; height: 0; position: absolute; }

    .mini-track {
      position: absolute; inset: 0;
      border-radius: 30px;
      background: rgba(255,255,255,0.15);
      transition: background 0.3s;
    }

    .mini-switch input:checked + .mini-track { background: #2ecc71; }

    .mini-thumb {
      position: absolute;
      top: 3px; left: 3px;
      width: 24px; height: 24px;
      border-radius: 50%;
      background: #fff;
      transition: transform 0.3s cubic-bezier(0.34,1.4,0.64,1);
      box-shadow: 0 1px 4px rgba(0,0,0,0.3);
      pointer-events: none;
    }

    .mini-switch input:checked ~ .mini-thumb { transform: translateX(22px); }

    .notif-status-text {
      font-size: 12px;
      color: rgba(255,255,255,0.35);
      text-align: center;
      padding-top: 8px;
    }

    .notif-denied-msg {
      display: none;
      font-size: 12px;
      color: #ff6b6b;
      text-align: center;
      padding-top: 8px;
      line-height: 1.4;
    }

    @supports (padding-bottom: env(safe-area-inset-bottom)) {
      #main-screen, #login-screen {
        padding-bottom: max(40px, env(safe-area-inset-bottom));
      }
      .settings-sheet {
        padding-bottom: max(40px, env(safe-area-inset-bottom));
      }
    }
  </style>
</head>
<body>

  <!-- Login -->
  <div id="login-screen">
    <div class="app-icon">🚒</div>
    <div style="display:flex;flex-direction:column;gap:6px;text-align:center">
      <div class="app-title">Firefighter Status</div>
      <div class="app-subtitle">כוננות כיבוי אש</div>
    </div>
    <div class="login-card">
      <div class="login-label">Volunteer ID (e.g. VOL005)</div>
      <input id="login-input" class="login-input" type="text" placeholder="VOL001"
        autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false">
      <div id="login-error" class="login-error"></div>
      <button id="login-btn" class="login-btn">Sign In — כניסה</button>
    </div>
    <a href="/dashboard.html" class="manager-link">📋 Manager Dashboard — מפקד</a>
  </div>

  <!-- Main -->
  <div id="main-screen">

    <!-- Top bar -->
    <div class="top-bar">
      <div class="volunteer-info">
        <div id="vol-name" class="volunteer-name"></div>
        <div id="vol-role" class="volunteer-role"></div>
      </div>
      <button class="gear-btn" id="gear-btn" title="Settings">⚙️</button>
    </div>

    <!-- Toggle + last alert + timestamp -->
    <div class="toggle-area">
      <div class="status-text">
        <div class="status-label away" id="status-label">לא זמין</div>
        <div class="status-sublabel" id="status-sublabel">Not Available</div>
      </div>

      <div class="switch-wrap">
        <div class="switch-side-label active" id="label-away">Away</div>
        <label class="switch" id="switch-label">
          <input type="checkbox" id="toggle-input">
          <div class="switch-track"></div>
          <div class="switch-thumb" id="switch-thumb">🔴</div>
        </label>
        <div class="switch-side-label" id="label-available">Available</div>
      </div>

      <!-- Last alert card -->
      <div id="last-alert-card">
        <div class="alert-card-title">🚨 Last Alert</div>
        <div class="alert-card-message" id="alert-message"></div>
        <div class="alert-card-meta" id="alert-meta"></div>
      </div>

      <div id="last-updated" class="last-updated"></div>
      <div id="toggle-error" class="toggle-error"></div>
    </div>

    <!-- Bottom bar -->
    <div class="bottom-bar">
      <button id="logout-btn" class="logout-btn">Sign out — יציאה</button>
      <a href="/dashboard.html" class="dashboard-link">📋 Manager view</a>
    </div>
  </div>

  <!-- Settings bottom sheet -->
  <div class="sheet-overlay" id="settings-overlay">
    <div class="settings-sheet">
      <div class="sheet-handle"></div>
      <div class="sheet-title">⚙️ Settings — הגדרות</div>

      <div class="setting-row">
        <div class="setting-info">
          <div class="setting-label">🔔 Emergency Alerts</div>
          <div class="setting-sub">קבל התראות חירום על המסך</div>
        </div>
        <label class="mini-switch">
          <input type="checkbox" id="notif-toggle">
          <div class="mini-track"></div>
          <div class="mini-thumb"></div>
        </label>
      </div>

      <div class="notif-status-text" id="notif-status-text"></div>
      <div class="notif-denied-msg" id="notif-denied-msg">
        Notifications are blocked in your browser.<br>
        To enable: go to your browser settings → Site permissions → Notifications → allow this site.
      </div>
    </div>
  </div>

  <script>
    let volunteer = null;
    let isUpdating = false;
    let swRegistration = null;

    const VAPID_PUBLIC_KEY = '__VAPID_PUBLIC_KEY__';

    const loginScreen     = document.getElementById('login-screen');
    const mainScreen      = document.getElementById('main-screen');
    const loginInput      = document.getElementById('login-input');
    const loginBtn        = document.getElementById('login-btn');
    const loginError      = document.getElementById('login-error');
    const volName         = document.getElementById('vol-name');
    const volRole         = document.getElementById('vol-role');
    const toggleInput     = document.getElementById('toggle-input');
    const switchLabel     = document.getElementById('switch-label');
    const switchThumb     = document.getElementById('switch-thumb');
    const statusLabel     = document.getElementById('status-label');
    const statusSublabel  = document.getElementById('status-sublabel');
    const labelAway       = document.getElementById('label-away');
    const labelAvailable  = document.getElementById('label-available');
    const lastUpdated     = document.getElementById('last-updated');
    const toggleError     = document.getElementById('toggle-error');
    const logoutBtn       = document.getElementById('logout-btn');
    const gearBtn         = document.getElementById('gear-btn');
    const settingsOverlay = document.getElementById('settings-overlay');
    const notifToggle     = document.getElementById('notif-toggle');
    const notifStatusText = document.getElementById('notif-status-text');
    const notifDeniedMsg  = document.getElementById('notif-denied-msg');
    const lastAlertCard   = document.getElementById('last-alert-card');
    const alertMessage    = document.getElementById('alert-message');
    const alertMeta       = document.getElementById('alert-meta');

    const ROLE_HE = {
      'Fire Truck Driver': 'נהג כבאית',
      'Firefighter': 'כבאי',
      'Paramedic': 'מגיש עזרה ראשונה',
    };

    function urlBase64ToUint8Array(base64String) {
      const padding = '='.repeat((4 - base64String.length % 4) % 4);
      const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
      return Uint8Array.from([...atob(base64)].map(c => c.charCodeAt(0)));
    }

    function formatTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      return `עודכן: ${d.toLocaleDateString('he-IL')} ${d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
    }

    function formatAlertTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      return `${d.toLocaleDateString('he-IL')} ${d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
    }

    // ── Last alert ────────────────────────────────────────────────────────────
    async function loadLastAlert() {
      try {
        const res = await fetch('/api/last-alert');
        if (!res.ok) return;
        const { alert } = await res.json();
        if (!alert) return;
        alertMessage.textContent = alert.message;
        alertMeta.textContent = `${alert.sent_by} · ${formatAlertTime(alert.timestamp)}`;
        lastAlertCard.style.display = 'flex';
      } catch (_) {}
    }

    // ── Service worker ────────────────────────────────────────────────────────
    async function registerServiceWorker() {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
      try {
        swRegistration = await navigator.serviceWorker.register('/sw.js');
        navigator.serviceWorker.addEventListener('message', async event => {
          if (event.data?.type === 'RECRUIT_ACTION' && volunteer) {
            await updateStatus(event.data.action === 'available' ? 'Available' : 'Away');
          }
        });
      } catch (err) {
        console.warn('SW registration failed:', err);
      }
    }

    // ── Notification settings ─────────────────────────────────────────────────
    async function syncNotifToggle() {
      if (!('Notification' in window) || !swRegistration) {
        notifToggle.disabled = true;
        notifStatusText.textContent = 'Push notifications not supported on this device.';
        return;
      }

      const permission = Notification.permission;

      if (permission === 'denied') {
        notifToggle.checked = false;
        notifToggle.disabled = true;
        notifDeniedMsg.style.display = 'block';
        notifStatusText.textContent = '';
        return;
      }

      notifDeniedMsg.style.display = 'none';
      const existing = await swRegistration.pushManager.getSubscription();
      notifToggle.checked = !!existing && permission === 'granted';
      notifToggle.disabled = false;
      notifStatusText.textContent = notifToggle.checked
        ? '✅ You will receive emergency alerts'
        : 'Enable to receive emergency push alerts';
    }

    notifToggle.addEventListener('change', async () => {
      if (notifToggle.checked) {
        // Subscribe
        try {
          const permission = await Notification.requestPermission();
          if (permission !== 'granted') {
            notifToggle.checked = false;
            await syncNotifToggle();
            return;
          }
          const subscription = await swRegistration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
          });
          const device = navigator.userAgent.slice(0, 80);
          await fetch('/api/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ volunteer_id: volunteer.volunteer_id, subscription: subscription.toJSON(), device }),
          });
          notifStatusText.textContent = '✅ You will receive emergency alerts';
        } catch (err) {
          notifToggle.checked = false;
          notifStatusText.textContent = 'Failed to enable notifications.';
        }
      } else {
        // Unsubscribe
        try {
          const existing = await swRegistration.pushManager.getSubscription();
          if (existing) await existing.unsubscribe();
          await fetch('/api/unsubscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ volunteer_id: volunteer.volunteer_id }),
          });
          notifStatusText.textContent = 'Notifications disabled.';
        } catch (err) {
          notifStatusText.textContent = 'Failed to disable notifications.';
        }
      }
    });

    // Open / close settings sheet
    gearBtn.addEventListener('click', async () => {
      settingsOverlay.classList.add('visible');
      await syncNotifToggle();
    });

    settingsOverlay.addEventListener('click', e => {
      if (e.target === settingsOverlay) settingsOverlay.classList.remove('visible');
    });

    // ── Toggle switch ─────────────────────────────────────────────────────────
    function renderSwitch(status) {
      const isAvailable = status === 'Available';
      toggleInput.checked        = isAvailable;
      switchThumb.textContent    = isAvailable ? '🟢' : '🔴';
      statusLabel.textContent    = isAvailable ? 'זמין' : 'לא זמין';
      statusSublabel.textContent = isAvailable ? 'Available' : 'Not Available';
      statusLabel.className      = 'status-label ' + (isAvailable ? 'available' : 'away');
      labelAway.className        = 'switch-side-label' + (isAvailable ? '' : ' active');
      labelAvailable.className   = 'switch-side-label' + (isAvailable ? ' active' : '');
    }

    async function updateStatus(newStatus) {
      if (!volunteer || isUpdating) return;
      isUpdating = true;
      toggleError.textContent = '';
      switchLabel.classList.add('loading');
      try {
        const res = await fetch('/api/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ volunteer_id: volunteer.volunteer_id, new_status: newStatus }),
        });
        if (!res.ok) throw new Error('עדכון נכשל. נסה שוב.');
        const data = await res.json();
        volunteer = data.volunteer;
        renderSwitch(volunteer.current_status);
        lastUpdated.textContent = formatTime(volunteer.last_updated);
      } catch (err) {
        renderSwitch(volunteer.current_status);
        toggleError.textContent = err.message;
      } finally {
        switchLabel.classList.remove('loading');
        isUpdating = false;
      }
    }

    toggleInput.addEventListener('change', async () => {
      if (!volunteer || isUpdating) { toggleInput.checked = !toggleInput.checked; return; }
      await updateStatus(toggleInput.checked ? 'Available' : 'Away');
    });

    // ── Login / logout ────────────────────────────────────────────────────────
    function showMain(vol) {
      volunteer = vol;
      volName.textContent = vol.full_name;
      volRole.textContent = ROLE_HE[vol.role] || vol.role;
      renderSwitch(vol.current_status);
      lastUpdated.textContent = formatTime(vol.last_updated);
      loginScreen.style.display = 'none';
      mainScreen.style.display  = 'flex';
      localStorage.setItem('volunteer_id', vol.volunteer_id);
      loadLastAlert();
    }

    function showLogin() {
      volunteer = null;
      localStorage.removeItem('volunteer_id');
      mainScreen.style.display  = 'none';
      loginScreen.style.display = 'flex';
      loginInput.value = '';
      loginError.textContent = '';
      lastAlertCard.style.display = 'none';
    }

    async function doLogin(id) {
      loginError.textContent = '';
      loginBtn.disabled = true;
      loginBtn.textContent = 'מתחבר…';
      try {
        const res = await fetch(`/api/volunteer/${encodeURIComponent(id.trim())}`);
        if (res.status === 404) throw new Error('מספר מזהה לא נמצא. בדוק שוב.');
        if (!res.ok) throw new Error('שגיאת שרת. נסה שוב.');
        showMain(await res.json());
      } catch (err) {
        loginError.textContent = err.message;
      } finally {
        loginBtn.disabled = false;
        loginBtn.textContent = 'Sign In — כניסה';
      }
    }

    loginBtn.addEventListener('click', () => {
      const val = loginInput.value.trim();
      if (!val) { loginError.textContent = 'נא להזין מספר מזהה.'; return; }
      doLogin(val);
    });

    loginInput.addEventListener('keydown', e => { if (e.key === 'Enter') loginBtn.click(); });
    logoutBtn.addEventListener('click', showLogin);

    // ── Boot ──────────────────────────────────────────────────────────────────
    registerServiceWorker();

    (async () => {
      const saved = localStorage.getItem('volunteer_id');
      if (saved) {
        try {
          const res = await fetch(`/api/volunteer/${encodeURIComponent(saved)}`);
          if (res.ok) { showMain(await res.json()); return; }
        } catch (_) {}
        localStorage.removeItem('volunteer_id');
      }
    })();
  </script>
</body>
</html>

```

### `public/dashboard.html`

```html
<!DOCTYPE html>
<html lang="he">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <meta name="theme-color" content="#1a1a2e">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="apple-mobile-web-app-title" content="מפקד">
  <link rel="manifest" href="/dashboard-manifest.json">
  <link rel="apple-touch-icon" href="/icon-192.svg">
  <title>Firefighters — Dashboard</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; -webkit-tap-highlight-color: transparent; }

    html, body {
      min-height: 100%;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #1a1a2e;
      color: #fff;
    }

    /* ── Header ───────────────────────────────────── */
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 20px 20px 12px;
      position: sticky;
      top: 0;
      background: #1a1a2e;
      z-index: 10;
    }

    .header-title { display: flex; align-items: center; gap: 10px; }
    .header-title span { font-size: 20px; font-weight: 800; }

    .refresh-btn {
      background: rgba(255,255,255,0.08);
      border: 1px solid rgba(255,255,255,0.12);
      color: #fff;
      font-size: 20px;
      width: 42px; height: 42px;
      border-radius: 50%;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: opacity 0.2s;
      flex-shrink: 0;
    }

    .refresh-btn:active { opacity: 0.6; }
    .refresh-btn.spinning { animation: spin 0.6s linear; }
    @keyframes spin { to { transform: rotate(360deg); } }

    /* ── KPI Cards ────────────────────────────────── */
    .kpi-row {
      display: grid;
      grid-template-columns: 1fr 1fr 1fr;
      gap: 10px;
      padding: 0 20px 20px;
    }

    .kpi-card {
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 16px;
      padding: 16px 10px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      text-align: center;
    }

    .kpi-icon { font-size: 22px; line-height: 1; }
    .kpi-number { font-size: 42px; font-weight: 900; line-height: 1; letter-spacing: -1px; }
    .kpi-label { font-size: 10px; font-weight: 600; color: rgba(255,255,255,0.45); letter-spacing: 0.3px; text-transform: uppercase; }

    .kpi-card.firefighters .kpi-number { color: #e63946; }
    .kpi-card.firefighters { border-color: rgba(230,57,70,0.25); }
    .kpi-card.drivers .kpi-number { color: #4dabf7; }
    .kpi-card.drivers { border-color: rgba(77,171,247,0.25); }
    .kpi-card.paramedics .kpi-number { color: #69db7c; }
    .kpi-card.paramedics { border-color: rgba(105,219,124,0.25); }

    /* ── Recruit button ───────────────────────────── */
    .recruit-wrap {
      padding: 0 20px 24px;
    }

    .recruit-btn {
      width: 100%;
      padding: 18px;
      border-radius: 16px;
      border: none;
      background: linear-gradient(135deg, #e63946, #c0392b);
      color: #fff;
      font-size: 18px;
      font-weight: 800;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      box-shadow: 0 4px 24px rgba(230,57,70,0.4);
      transition: opacity 0.15s, transform 0.1s;
      letter-spacing: 0.3px;
    }

    .recruit-btn:active { opacity: 0.85; transform: scale(0.98); }
    .recruit-btn:disabled { opacity: 0.5; cursor: not-allowed; transform: none; }

    /* Confirmation dialog */
    .confirm-overlay {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.7);
      z-index: 100;
      align-items: flex-end;
      justify-content: center;
      padding: 20px;
    }

    .confirm-overlay.visible { display: flex; }

    .confirm-sheet {
      background: #16213e;
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 24px;
      padding: 28px 24px;
      width: 100%;
      max-width: 420px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      animation: slideUp 0.25s ease-out;
    }

    @keyframes slideUp {
      from { transform: translateY(40px); opacity: 0; }
      to   { transform: translateY(0);    opacity: 1; }
    }

    .confirm-title { font-size: 20px; font-weight: 800; text-align: center; }
    .confirm-body  { font-size: 14px; color: rgba(255,255,255,0.6); text-align: center; line-height: 1.5; }

    .confirm-input {
      width: 100%;
      padding: 14px 16px;
      border-radius: 12px;
      border: 1.5px solid rgba(255,255,255,0.15);
      background: rgba(255,255,255,0.08);
      color: #fff;
      font-size: 15px;
      outline: none;
      -webkit-appearance: none;
    }

    .confirm-input::placeholder { color: rgba(255,255,255,0.3); }
    .confirm-input:focus { border-color: rgba(255,255,255,0.4); }

    .confirm-actions { display: flex; gap: 12px; }

    .confirm-cancel {
      flex: 1;
      padding: 15px;
      border-radius: 12px;
      border: 1px solid rgba(255,255,255,0.15);
      background: none;
      color: rgba(255,255,255,0.6);
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }

    .confirm-send {
      flex: 2;
      padding: 15px;
      border-radius: 12px;
      border: none;
      background: #e63946;
      color: #fff;
      font-size: 15px;
      font-weight: 800;
      cursor: pointer;
      transition: opacity 0.15s;
    }

    .confirm-send:active { opacity: 0.85; }
    .confirm-send:disabled { opacity: 0.5; cursor: not-allowed; }

    /* Result toast */
    .toast {
      display: none;
      position: fixed;
      bottom: 32px;
      left: 50%;
      transform: translateX(-50%);
      background: #16213e;
      border: 1px solid rgba(255,255,255,0.15);
      border-radius: 14px;
      padding: 14px 20px;
      font-size: 14px;
      font-weight: 600;
      white-space: nowrap;
      z-index: 200;
      box-shadow: 0 4px 24px rgba(0,0,0,0.4);
      animation: fadeIn 0.2s ease-out;
    }

    @keyframes fadeIn { from { opacity: 0; transform: translateX(-50%) translateY(8px); } to { opacity: 1; transform: translateX(-50%) translateY(0); } }

    .toast.success { border-color: rgba(46,204,113,0.4); color: #2ecc71; }
    .toast.error   { border-color: rgba(230,57,70,0.4);  color: #ff6b6b; }

    /* ── Roster sections ──────────────────────────── */
    .section { padding: 0 20px 24px; }

    .section-title {
      font-size: 13px;
      font-weight: 700;
      color: rgba(255,255,255,0.4);
      letter-spacing: 0.8px;
      text-transform: uppercase;
      margin-bottom: 12px;
    }

    .empty-msg { color: rgba(255,255,255,0.25); font-size: 15px; padding: 16px 0; text-align: center; }

    .vol-card {
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: 16px;
      padding: 16px 18px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 10px;
    }

    .vol-info { display: flex; flex-direction: column; gap: 3px; min-width: 0; }

    .vol-name {
      font-size: 17px;
      font-weight: 700;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      direction: rtl;
      text-align: right;
    }

    .vol-status {
      font-size: 12px;
      color: #2ecc71;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 5px;
    }

    .vol-status::before {
      content: '';
      display: inline-block;
      width: 7px; height: 7px;
      border-radius: 50%;
      background: #2ecc71;
      flex-shrink: 0;
    }

    .call-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      background: #2ecc71;
      color: #fff;
      text-decoration: none;
      font-size: 15px;
      font-weight: 700;
      padding: 12px 18px;
      border-radius: 12px;
      white-space: nowrap;
      flex-shrink: 0;
      transition: opacity 0.15s, transform 0.1s;
    }

    .call-btn:active { opacity: 0.8; transform: scale(0.96); }

    /* ── Footer ───────────────────────────────────── */
    .footer {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 8px 20px 36px;
      font-size: 12px;
      color: rgba(255,255,255,0.25);
    }

    .pulse-dot {
      width: 7px; height: 7px;
      border-radius: 50%;
      background: #2ecc71;
      opacity: 0;
      transition: opacity 0.3s;
    }

    .pulse-dot.active { opacity: 1; animation: pulse 1s ease-in-out infinite; }
    @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.2; } }

    .error-banner {
      display: none;
      margin: 0 20px 16px;
      padding: 12px 16px;
      background: rgba(230,57,70,0.15);
      border: 1px solid rgba(230,57,70,0.3);
      border-radius: 12px;
      font-size: 13px;
      color: #ff6b6b;
      text-align: center;
    }
  </style>
</head>
<body>

  <div class="header">
    <div class="header-title"><span>🚒</span><span>Live Roster</span></div>
    <button class="refresh-btn" id="refresh-btn">↻</button>
  </div>

  <div class="kpi-row">
    <div class="kpi-card drivers">
      <div class="kpi-icon">🚒</div>
      <div class="kpi-number" id="kpi-drivers">—</div>
      <div class="kpi-label">Drivers</div>
    </div>
    <div class="kpi-card firefighters">
      <div class="kpi-icon">🔥</div>
      <div class="kpi-number" id="kpi-fighters">—</div>
      <div class="kpi-label">Fighters</div>
    </div>
    <div class="kpi-card paramedics">
      <div class="kpi-icon">🩺</div>
      <div class="kpi-number" id="kpi-paramedics">—</div>
      <div class="kpi-label">Paramedics</div>
    </div>
  </div>

  <!-- Recruit button -->
  <div class="recruit-wrap">
    <button class="recruit-btn" id="recruit-btn">
      🚨 <span>Recruit All — גייס כוחות</span>
    </button>
  </div>

  <!-- Confirmation sheet -->
  <div class="confirm-overlay" id="confirm-overlay">
    <div class="confirm-sheet">
      <div class="confirm-title">🚨 Send Emergency Alert</div>
      <div class="confirm-body" id="confirm-body">
        This will send a push notification to all subscribed volunteers.
      </div>
      <input
        id="confirm-msg"
        class="confirm-input"
        type="text"
        placeholder="Custom message (optional)"
        maxlength="120"
      >
      <div class="confirm-actions">
        <button class="confirm-cancel" id="confirm-cancel">Cancel</button>
        <button class="confirm-send" id="confirm-send">🚨 Send Alert</button>
      </div>
    </div>
  </div>

  <!-- Toast -->
  <div class="toast" id="toast"></div>

  <div class="error-banner" id="error-banner"></div>

  <div class="section">
    <div class="section-title">Available Drivers</div>
    <div id="drivers-list"></div>
  </div>

  <div class="section">
    <div class="section-title">Available Firefighters</div>
    <div id="fighters-list"></div>
  </div>

  <div class="footer">
    <div class="pulse-dot" id="pulse-dot"></div>
    <span id="last-updated">Loading…</span>
  </div>

  <script>
    const kpiDrivers    = document.getElementById('kpi-drivers');
    const kpiFighters   = document.getElementById('kpi-fighters');
    const kpiParamedics = document.getElementById('kpi-paramedics');
    const driversList   = document.getElementById('drivers-list');
    const fightersList  = document.getElementById('fighters-list');
    const lastUpdated   = document.getElementById('last-updated');
    const pulseDot      = document.getElementById('pulse-dot');
    const refreshBtn    = document.getElementById('refresh-btn');
    const errorBanner   = document.getElementById('error-banner');
    const recruitBtn    = document.getElementById('recruit-btn');
    const confirmOverlay= document.getElementById('confirm-overlay');
    const confirmBody   = document.getElementById('confirm-body');
    const confirmMsg    = document.getElementById('confirm-msg');
    const confirmCancel = document.getElementById('confirm-cancel');
    const confirmSend   = document.getElementById('confirm-send');
    const toast         = document.getElementById('toast');

    let toastTimer = null;

    function showToast(msg, type = 'success') {
      toast.textContent = msg;
      toast.className = `toast ${type}`;
      toast.style.display = 'block';
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toast.style.display = 'none'; }, 4000);
    }

    function volCard(vol) {
      const phone = vol.phone_number || '';
      return `
        <div class="vol-card">
          <div class="vol-info">
            <div class="vol-name">${vol.full_name}</div>
            <div class="vol-status">Available</div>
          </div>
          ${phone ? `<a class="call-btn" href="tel:${phone.replace(/\D/g,'')}">📞 Call</a>` : ''}
        </div>`;
    }

    function renderList(container, volunteers, emptyMsg) {
      container.innerHTML = volunteers.length
        ? volunteers.map(volCard).join('')
        : `<div class="empty-msg">${emptyMsg}</div>`;
    }

    async function fetchAndRender() {
      pulseDot.classList.add('active');
      errorBanner.style.display = 'none';
      try {
        const res = await fetch('/api/available');
        if (!res.ok) throw new Error(`Server error ${res.status}`);
        const { drivers, firefighters, paramedics } = await res.json();

        kpiDrivers.textContent    = drivers.length;
        kpiFighters.textContent   = firefighters.length;
        kpiParamedics.textContent = paramedics.length;

        renderList(driversList,  drivers,      'No drivers available');
        renderList(fightersList, firefighters, 'No firefighters available');

        // Update recruit button with live count
        const total = drivers.length + firefighters.length + paramedics.length;
        recruitBtn.querySelector('span').textContent =
          `Recruit All (${total}) — גייס כוחות`;
        confirmBody.textContent =
          `This will send a push alert to all ${total} subscribed volunteers.`;

        const now = new Date();
        lastUpdated.textContent = `Last updated: ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
      } catch (err) {
        errorBanner.textContent = `Could not load data: ${err.message}`;
        errorBanner.style.display = 'block';
        lastUpdated.textContent = 'Update failed';
      } finally {
        pulseDot.classList.remove('active');
      }
    }

    // Recruit flow
    recruitBtn.addEventListener('click', () => {
      confirmMsg.value = '';
      confirmOverlay.classList.add('visible');
      confirmMsg.focus();
    });

    confirmCancel.addEventListener('click', () => {
      confirmOverlay.classList.remove('visible');
    });

    confirmOverlay.addEventListener('click', e => {
      if (e.target === confirmOverlay) confirmOverlay.classList.remove('visible');
    });

    confirmSend.addEventListener('click', async () => {
      confirmSend.disabled = true;
      confirmSend.textContent = 'Sending…';
      try {
        const res = await fetch('/api/recruit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: confirmMsg.value.trim() || undefined }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to send');
        confirmOverlay.classList.remove('visible');
        showToast(`✅ Alert sent to ${data.sent} volunteer${data.sent !== 1 ? 's' : ''}`, 'success');
      } catch (err) {
        showToast(`❌ ${err.message}`, 'error');
      } finally {
        confirmSend.disabled = false;
        confirmSend.textContent = '🚨 Send Alert';
      }
    });

    refreshBtn.addEventListener('click', () => {
      refreshBtn.classList.add('spinning');
      refreshBtn.addEventListener('animationend', () => refreshBtn.classList.remove('spinning'), { once: true });
      fetchAndRender();
    });

    fetchAndRender();
    setInterval(fetchAndRender, 30000);
  </script>
</body>
</html>

```

