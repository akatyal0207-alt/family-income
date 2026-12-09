# Apps Script setup

Paste `Code.gs` and `Es256.gs` into the Apps Script project bound to the Family Income spreadsheet (two script files, same project). Replace `appsscript.json` if the editor shows the manifest (View > Show manifest file), or add the new scope in Project Settings.

The GitHub repo is public. Do not paste the ntfy topic, sync key, Gemini key, VAPID private key, or the web app URL into the repo.

## Scopes that need a new consent

`appsscript.json` now includes:

- `https://www.googleapis.com/auth/spreadsheets` (already used)
- `https://www.googleapis.com/auth/script.external_request` (already used)
- `https://www.googleapis.com/auth/script.scriptapp` (already used)
- `https://www.googleapis.com/auth/drive.file` (daily backup). This is the narrow scope already in the manifest. Do not add `https://www.googleapis.com/auth/drive`.

Backups call the Drive REST API with `ScriptApp.getOAuthToken()`, not `DriveApp`. `drive.file` can create a folder and can list, upload, and trash only the files this script created in that folder. No broader Drive consent.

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
| `DRIVE_BACKUP_FOLDER_ID` | Backup | Written by the script the first time it creates `Family Income Backups`. Do not invent one. |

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
   - `backupStateDaily` 03:00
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
4. Tap the cloud icon > **Enable on this phone** > **Allow**.
5. Run `testWebPush` in the Apps Script editor. The phone should show “Reminder — open the app to log income.” The body is generic because the push has no encrypted payload.
6. When that notification shows up, set `NTFY_FALLBACK` to `off` if you do not want the ntfy copy as well.

iPhone: add to the Home Screen and use iOS 16.4 or newer, then enable from the installed icon.

## What the pushes contain

Weekly (Monday) and the daily “nothing logged” reminders try Web Push first when a phone is subscribed, and still send ntfy until `NTFY_FALLBACK` is `off`. Web Push text is generic. ntfy still carries the full weekly totals and the specific reminder sentence.
