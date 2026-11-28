# כבאות כפה"ש — Volunteer Firefighter Presence App · Handoff

A mobile-first PWA for a kibbutz volunteer fire station. Volunteers flip an **Available / Away** switch; managers see a live roster and can fire an emergency **push alert** to everyone with one tap.

- **Live:** https://firefighter-app-production.up.railway.app/
- **Volunteer app:** `/` (or `/index.html`) · **Manager dashboard:** `/dashboard.html`
- **Stack:** Node.js + Express on Railway · Google Sheets as the database (direct REST calls, no SDK) · vanilla HTML/CSS/JS PWA · Web Push (VAPID) via `web-push`
- **Roster:** 16 volunteers, three roles — `Fire Truck Driver`, `Firefighter`, `Paramedic`
- **Status:** feature-complete v1, deployed and working. Real-world feedback loop in progress.

---

## 1. Features

UI is Hebrew-only, right-to-left, light theme (redesigned Nov 2026).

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
| Friday drill ("רענון ופתיחת צירים") | Volunteer card: toggle "sign me up for the coming Friday". Signed-up volunteers get a push on Friday morning (default 07:30 Israel) with ✅ מגיע / ❌ לא מגיע buttons; answer is saved to their row. Shows time since their last drill. One-off per Friday — re-toggle each week |
| Drill crew & goal | Signed-up volunteers see who else is coming and their role. The dashboard has a goal/instructions box for the coming drill — shown on the volunteer card and in the Friday push |
| Available roster | Each available driver / firefighter shows time since their last refresher |
| Drill on dashboard | Signed-up / going counts, days since the last team drill, and every volunteer's days since last drill (orange when > 21 days) |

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
| `CurrentPresence` G–I | `Friday_Signup` (drill date `YYYY-MM-DD`) · `Friday_Response` (`Going` / `Not going`) · `Last_Training` (date) |
| `TrainingLog` | `Date` · `Volunteer_ID` · `Full_Name` · `Response` · `Timestamp` — every drill answer; last answer per drill wins |
| `TrainingSessions` | `Date` · `Push_Sent_At` · `Recipients_Sent` — one row per drill reminder (prevents double-sending after a restart) |
| `DrillPlans` | `Date` · `Goal` · `Updated_At` — goal/instructions per drill; latest row for a date wins |

The server creates the two training tabs and the G–I headers on startup if they're missing. It never touches existing data.

- `Role` must be exactly `Fire Truck Driver`, `Firefighter`, or `Paramedic`.
- `Current_Status` is `Available` or `Away`. Timestamps are ISO 8601 UTC.
- **Add a volunteer:** append a row to `CurrentPresence` (next ID, status `Away`). No code change needed.

### API

| Method | Route | Purpose |
|---|---|---|
| GET | `/health` | Liveness + whether `SHEET_ID` / VAPID are set |
| GET | `/api/volunteers` | All volunteers |
| GET | `/api/available` | `{ drivers, firefighters, paramedics }` — Available only |
| GET | `/api/volunteer/:id` | One volunteer (case-insensitive ID) |
| POST | `/api/status` | `{ volunteer_id, new_status }` → updates `CurrentPresence` row, appends `HistoryLog` |
| GET | `/api/last-alert` | `{ alert: { message, sent_by, timestamp, sent } \| null }` |
| POST | `/api/subscribe` | `{ volunteer_id, subscription, device }` → saves push subscription (dedupes by endpoint) |
| POST | `/api/unsubscribe` | `{ volunteer_id, endpoint? }` → removes that device (or all the volunteer's devices if no endpoint) |
| POST | `/api/recruit` | `{ message?, sent_by? }` → pushes to every subscriber (open to everyone by design; 15-min TTL, high urgency), logs to `AlertLog`, removes expired (404/410) subscriptions |
| POST | `/api/training/signup` | `{ volunteer_id, signed_up }` → sign up / cancel for the coming drill |
| POST | `/api/training/respond` | `{ volunteer_id, response: 'Going' \| 'Not going' }` → drill day only; logs to `TrainingLog`, updates `Friday_Response` + `Last_Training` |
| GET | `/api/training/summary` | Drill date, goal, counts, days since last team drill, per-volunteer sign-up/response/days since last drill |
| POST | `/api/training/goal` | `{ goal }` → sets the goal for the coming drill (open, like recruit; max 300 chars) |

`/setup-sheets`, `/seed-real-volunteers` and `/api/ping` were removed. Add volunteers by adding rows in the sheet.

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
| `DRILL_PUSH_TIME` | Optional, default `07:30` — Israel time of the Friday reminder |
| `DRILL_CUTOFF` | Optional, default `13:00` — after this on Friday, sign-ups roll to next week and answers close |
| `DRILL_WEEKDAY` | Optional, default `5` (Friday; 0 = Sunday). Handy for testing on another day |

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
Then open http://localhost:3000 and http://localhost:3000/dashboard.html.

> Push notifications and "Add to Home Screen" need **HTTPS**, so test those on the Railway URL, not localhost.

### 3.5 Deploy

Railway deploys automatically on every push to `main` of `gardido-ctrl/firefighter-app`. The CLI flow below still works for one-off uploads.

#### Railway CLI (manual)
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

1. **Recruit and the dashboard are open by design** — anyone with the URL can send an alert or see names. The destructive setup/seed routes are gone.
2. **Rotate the VAPID keys.** The private key was pasted into a chat during setup. Generate a new pair, update Railway, redeploy; volunteers will need to re-enable alerts in ⚙️ Settings once. Treat the service-account JSON with the same care.
3. **Volunteer login is ID-only** (`VOL###`, guessable). Fine for a trusted group; consider phone-number login or a per-volunteer code.
4. **Who gets the alert:** `/api/recruit` pushes to **all subscribers**, available or not, while the button label shows the *available* count.
5. **`sent_by` is never populated** by the dashboard, so the last-alert card always says `מפקד`.
6. **Row-index writes:** status / drill updates read all rows, find the index, then write by row number. Avoid sorting or inserting rows in `CurrentPresence` while the app is in use.
7. **Notification buttons** now save directly from the service worker (each push carries the device's `volunteer_id`), so they work with the app closed on Android/desktop. iOS has no notification buttons — tapping opens the app, where the drill card has the buttons.
8. **Signing out** removes that device's push subscription (so a shared phone stops getting the previous volunteer's alerts). Volunteers re-enable alerts in ⚙️ after signing back in.
9. **Drill reminder runs inside the web process** (checked every minute). If Railway "App Sleeping" is ever turned on, the reminder won't fire — keep the service always-on.
10. **Vestigial file:** `dashboard-manifest.json` is unused since the one-PWA decision.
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

## 7. Source

The code lives in the git repo — this file no longer carries a copy.
