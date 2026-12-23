# Apps Script setup

Paste `Code.gs` and `Es256.gs` into the Apps Script project bound to the Family Income spreadsheet (two script files, same project). Replace `appsscript.json` if the editor shows the manifest (View > Show manifest file), or add the new scope in Project Settings.

The GitHub repo is public. Do not paste the ntfy topic, sync key, Gemini key, VAPID private key, or the web app URL into the repo.

## Scopes that need a new consent

`appsscript.json` now includes:

- `https://www.googleapis.com/auth/spreadsheets` (already used)
- `https://www.googleapis.com/auth/script.external_request` (already used)
- `https://www.googleapis.com/auth/script.scriptapp` (already used)
- `https://www.googleapis.com/auth/drive.file` (left in the manifest; the backup does not call the Drive API). Do not add `https://www.googleapis.com/auth/drive`.

Backups use only the spreadsheets scope. The Drive API is disabled on the hidden default Cloud project, so Drive REST returns 403. `SpreadsheetApp.create` makes a spreadsheet named **Family Income Backups** in My Drive. Each run adds one tab named `YYYY-MM-DDTHHmmss`. The JSON is split into 40,000-character cells down column A. The newest 60 tabs are kept. To restore, join column A of a tab from top to bottom and `JSON.parse` it. The spreadsheet id is stored in Script Property `BACKUP_SPREADSHEET_ID`.

Web Push does not add a scope. Signing is done inside the script.

## Script properties

Set these under Project Settings > Script properties. Leave any you already have (SYNC_KEY, GEMINI_API_KEY, NTFY_TOPIC). `installReminderTriggers` does **not** overwrite NTFY_TOPIC.

| Property | Required for | Notes |
| --- | --- | --- |
| `SYNC_KEY` | Sync, voice, push subscribe | Already created by `setup()`. |
| `GEMINI_API_KEY` | Voice audio | Already set if voice works. |
| `NTFY_TOPIC` | ntfy reminders | Your existing topic. Never commit it. |
| `NTFY_FALLBACK` | optional | Leave unset (ntfy still sends). Set to `off` only after a real web-push notification arrives on the phone, so reminders are not doubled. |
| `VAPID_PUBLIC_KEY` | Web push | From `node scripts/generate-vapid-keys.js`. |
| `VAPID_PRIVATE_KEY` | Web push | Same command. Never commit it. |
| `VAPID_SUBJECT` | Web push | `mailto:you@example.com` (a real contact address). |
| `BACKUP_SPREADSHEET_ID` | Backup | Written by the script the first time it creates the Family Income Backups spreadsheet. Do not invent one. |

Generate VAPID keys on your computer (not in the repo):

```bash
node scripts/generate-vapid-keys.js
```

## Functions to run in the editor after pasting

1. `installReminderTriggers` — recreates the reminder triggers and the daily backup trigger. Safe to run again.
   - `reminderNightly` 21:30
   - `reminderFollowup` 23:00
   - `reminderMorning` 11:00
   - `reminderWeekly` Monday 08:00 (last Mon–Sun totals)
   - `reminderNamitWeekly` Thursday 09:00 (Namit's Weekly Income, if that Thursday is still empty)
   - `reminderMonthly30th` daily 09:00 (sends only on the 30th, or the last day of February, when a monthly payday is missing)
   - `backupStateDaily` 03:00
   If the live project already has Namit or 30th triggers at other hours, leave those triggers and do not rerun `installReminderTriggers` unless you want the hours above. Pasting this `Code.gs` keeps the function names so those live triggers still have a function to run.
   - Time zone: America/Vancouver. Clock triggers fire within about ±15 minutes.
2. `testNtfy` — one ntfy test push.
3. `es256SelfTest` — after `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are set. Logs whether `es256PublicUncompressed_(VAPID_PRIVATE_KEY)` equals `VAPID_PUBLIC_KEY`. Sends nothing. A mismatch means those two properties are not a pair.
4. `testWebPush` — one payload-less web push to every phone that has tapped Enable. Run this after a phone subscribes.
5. `testVoiceParse` — optional typed-text check. Saves nothing.

Deploy a new web app version (Deploy > Manage deployments > pencil > New version) so `pushConfig`, `pushSubscribe`, and the voice `ops` field are live. Keep the same URL. Access stays “Anyone”.

## Android Chrome notifications

1. On the phone, open the site in Chrome.
2. Chrome menu > **Install app** (or **Add to Home screen**).
3. Open **Family Income from the home-screen icon**, not from a browser tab.
4. Tap the cloud icon > **Enable on this phone** > **Allow**. After that first Allow, opening the installed app registers the phone again if the PushSubs sheet lost the row. The app does not ask for permission unless you tap Enable.
5. Run `testWebPush` in the Apps Script editor. The phone should show “Reminder — open the app to log income.” The body is generic because the push has no encrypted payload. The log should show `attempted` of at least 1.
6. When that notification shows up, set `NTFY_FALLBACK` to `off` if you do not want the ntfy copy as well.

If reminders stop, open the installed app once. The cloud panel should say the phone is registered. A header chip “Phone not registered” means the browser has permission but the server has no row yet.

iPhone: add to the Home Screen and use iOS 16.4 or newer, then enable from the installed icon.

## What the pushes contain

Weekly (Monday), Thursday Namit, the 30th monthly payday, and the daily “nothing logged” reminders try Web Push first when a phone is subscribed, and still send ntfy until `NTFY_FALLBACK` is `off`. Web Push uses Urgency `high`. Web Push text is generic. ntfy still carries the full weekly totals and the specific reminder sentence. Each reminder log includes the web push `attempted` / `ok` / `remaining` counts. A subscription row is removed only when the push service returns 404 or 410. If nothing is delivered, the script schedules one retry about 12 minutes later and checks the same rules again.
