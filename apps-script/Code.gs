/**
 * Family Income — cross-device sync backend (Google Apps Script web app).
 *
 * Stores the app's whole state JSON in this spreadsheet:
 *   - "State" sheet: current revision, updatedAt, entry count, and the JSON split
 *     into ≤45,000-char chunks (a cell holds max 50,000 chars).
 *   - "History" sheet: rolling copies of the last HISTORY_MAX snapshots, so nothing
 *     can be lost. Use restoreRevision(rev) from the editor to roll back.
 *
 * Auth: every data call must carry SYNC_KEY (Script Properties). Run setup() once.
 *
 * API (POST bodies are text/plain JSON to avoid CORS preflight):
 *   GET  ?action=ping                                  -> { ok, app, time }
 *   POST { action:'get', key }                         -> { ok, rev, updatedAt, state }
 *   POST { action:'put', key, baseRev, state, device } -> { ok, rev, updatedAt }
 *        or { ok:false, error:'conflict', rev }        (client re-pulls, merges, retries)
 *   POST { action:'history', key }                     -> { ok, revisions:[{rev, updatedAt, device, entries}] }
 *   POST { action:'voiceParse', key, audio?, mimeType?, text?, today, defaultDate? }
 *        -> { ok, transcript, entries:[{member,stream,hours,amount,date}], ops, intent, notes, dropped, model }
 *        entries is still only NEW logs (same as before). ops holds edit/delete instructions
 *        ({op:'update'|'delete', member, stream, hours, amount, date}) and intent is
 *        log|update|delete|question|mixed. Older apps ignore ops and intent.
 *        or { ok:false, error:'no_api_key' | 'empty_input' | 'bad_audio' | 'gemini_error' | ... }
 *        Needs Script Property GEMINI_API_KEY (Project Settings > Script properties). It never
 *        leaves this script. Nothing is saved to the sheet by voiceParse; it only parses.
 * The client merges before put; the server only accepts a put made on top of the
 * latest revision, and refuses to replace a non-empty state with an empty one.
 */

var STATE_SHEET = 'State';
var HISTORY_SHEET = 'History';
var CHUNK_SIZE = 45000;
var HISTORY_MAX = 30;
var CHUNK_PREFIX = 'c:'; // keeps Sheets from ever reading a chunk as a number/formula
var STATE_FIRST_CHUNK_ROW = 6;

function setup() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('SYNC_KEY');
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('SYNC_KEY', key);
  }
  getStateSheet_();
  getHistorySheet_();
  Logger.log('SYNC_KEY: ' + key);
  return key;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'ping') {
    return json_({ ok: true, app: 'family-income-sync', time: new Date().toISOString() });
  }
  if (p.action === 'get') {
    return json_(handle_({ action: 'get', key: p.key }));
  }
  return json_({ ok: false, error: 'unknown action' });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad json' });
  }
  return json_(handle_(body));
}

function handle_(body) {
  var expected = PropertiesService.getScriptProperties().getProperty('SYNC_KEY');
  if (!expected) return { ok: false, error: 'not set up (run setup)' };
  if (!body || typeof body.key !== 'string' || body.key !== expected) return { ok: false, error: 'unauthorized' };

  if (body.action === 'get') {
    var cur = readState_();
    return { ok: true, rev: cur.rev, updatedAt: cur.updatedAt, state: cur.state };
  }

  if (body.action === 'put') {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) return { ok: false, error: 'busy' };
    try {
      var meta = readMeta_();
      if (Number(body.baseRev) !== meta.rev) return { ok: false, error: 'conflict', rev: meta.rev };
      var state = body.state;
      if (!state || typeof state !== 'object' || typeof state.entries !== 'object' || state.entries === null) {
        return { ok: false, error: 'invalid state' };
      }
      var count = Object.keys(state.entries).length;
      if (count === 0 && meta.entryCount > 0) {
        return { ok: false, error: 'refusing to replace non-empty data with empty data', rev: meta.rev };
      }
      // Older apps omit keys they don't know about. Keep those so a phone that
      // hasn't updated yet cannot wipe vehicles or goals on the next sync.
      var previous = readState_().state;
      preserveOmittedKeys_(state, previous, ['vehicles', 'vehiclesUpdatedAt', 'goals', 'goalsUpdatedAt', 'bclRateMigrationV']);
      var text = JSON.stringify(state);
      var rev = meta.rev + 1;
      var now = new Date().toISOString();
      var device = String(body.device || '').slice(0, 60);
      writeState_(text, rev, now, count, device);
      appendHistory_(text, rev, now, count, device);
      return { ok: true, rev: rev, updatedAt: now };
    } finally {
      lock.releaseLock();
    }
  }

  if (body.action === 'history') {
    var sh = getHistorySheet_();
    var last = sh.getLastRow();
    var out = [];
    if (last >= 2) {
      var rows = sh.getRange(2, 1, last - 1, 4).getValues();
      for (var i = 0; i < rows.length; i++) {
        out.push({ rev: Number(rows[i][0]), updatedAt: String(rows[i][1]), device: String(rows[i][2]), entries: Number(rows[i][3]) });
      }
    }
    return { ok: true, revisions: out };
  }

  if (body.action === 'voiceParse') {
    return voiceParse_(body);
  }

  if (body.action === 'pushConfig') return pushConfig_();
  if (body.action === 'pushSubscribe') return pushSubscribe_(body);
  if (body.action === 'pushUnsubscribe') return pushUnsubscribe_(body);
  if (body.action === 'pushStatus') return pushStatus_(body);

  return { ok: false, error: 'unknown action' };
}

// ---------------- storage helpers ----------------
function getSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getStateSheet_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(STATE_SHEET);
  if (!sh) {
    sh = ss.insertSheet(STATE_SHEET);
    sh.getRange(1, 1, 5, 2).setValues([
      ['rev', 0], ['updatedAt', ''], ['entryCount', 0], ['chunks', 0], ['device', '']
    ]);
  }
  return sh;
}

function getHistorySheet_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(HISTORY_SHEET);
  if (!sh) {
    sh = ss.insertSheet(HISTORY_SHEET);
    sh.getRange(1, 1, 1, 6).setValues([['rev', 'updatedAt', 'device', 'entryCount', 'chunks', 'data (chunked across columns F…)']]);
  }
  return sh;
}

function readMeta_() {
  var sh = getStateSheet_();
  var v = sh.getRange(1, 2, 5, 1).getValues();
  return {
    rev: Number(v[0][0]) || 0,
    updatedAt: String(v[1][0] || ''),
    entryCount: Number(v[2][0]) || 0,
    chunks: Number(v[3][0]) || 0
  };
}

function readState_() {
  var meta = readMeta_();
  var state = null;
  if (meta.chunks > 0) {
    var sh = getStateSheet_();
    var vals = sh.getRange(STATE_FIRST_CHUNK_ROW, 1, meta.chunks, 1).getValues();
    var text = '';
    for (var i = 0; i < vals.length; i++) text += stripChunk_(vals[i][0]);
    try { state = JSON.parse(text); } catch (err) { state = null; }
  }
  return { rev: meta.rev, updatedAt: meta.updatedAt, state: state };
}

function splitChunks_(text) {
  var chunks = [];
  for (var i = 0; i < text.length; i += CHUNK_SIZE) chunks.push(CHUNK_PREFIX + text.substring(i, i + CHUNK_SIZE));
  if (chunks.length === 0) chunks.push(CHUNK_PREFIX);
  return chunks;
}

function stripChunk_(v) {
  var s = String(v === null || v === undefined ? '' : v);
  return s.indexOf(CHUNK_PREFIX) === 0 ? s.substring(CHUNK_PREFIX.length) : s;
}

function writeState_(text, rev, now, count, device) {
  var sh = getStateSheet_();
  var chunks = splitChunks_(text);
  var oldLast = sh.getLastRow();
  if (oldLast >= STATE_FIRST_CHUNK_ROW) {
    sh.getRange(STATE_FIRST_CHUNK_ROW, 1, oldLast - STATE_FIRST_CHUNK_ROW + 1, 1).clearContent();
  }
  var range = sh.getRange(STATE_FIRST_CHUNK_ROW, 1, chunks.length, 1);
  range.setNumberFormat('@');
  range.setValues(chunks.map(function (c) { return [c]; }));
  sh.getRange(1, 2, 5, 1).setValues([[rev], [now], [count], [chunks.length], [device]]);
}

function appendHistory_(text, rev, now, count, device) {
  var sh = getHistorySheet_();
  var chunks = splitChunks_(text);
  var row = [rev, now, device, count, chunks.length].concat(chunks);
  var target = sh.getLastRow() + 1;
  var range = sh.getRange(target, 1, 1, row.length);
  range.setNumberFormat('@');
  range.setValues([row]);
  var dataRows = sh.getLastRow() - 1;
  if (dataRows > HISTORY_MAX) sh.deleteRows(2, dataRows - HISTORY_MAX);
}

/** Editor helper: copy an old snapshot back as the newest revision. */
function restoreRevision(rev) {
  var sh = getHistorySheet_();
  var last = sh.getLastRow();
  if (last < 2) throw new Error('No history yet');
  var width = sh.getLastColumn();
  var rows = sh.getRange(2, 1, last - 1, width).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (Number(rows[i][0]) === Number(rev)) {
      var n = Number(rows[i][4]) || 0;
      var text = '';
      for (var c = 0; c < n; c++) text += stripChunk_(rows[i][5 + c]);
      var state = JSON.parse(text);
      var lock = LockService.getScriptLock();
      lock.waitLock(25000);
      try {
        var meta = readMeta_();
        var newRev = meta.rev + 1;
        var now = new Date().toISOString();
        var count = Object.keys(state.entries || {}).length;
        writeState_(text, newRev, now, count, 'restore of rev ' + rev);
        appendHistory_(text, newRev, now, count, 'restore of rev ' + rev);
        Logger.log('Restored rev ' + rev + ' as rev ' + newRev);
        return newRev;
      } finally {
        lock.releaseLock();
      }
    }
  }
  throw new Error('Revision ' + rev + ' not found in History');
}

function preserveOmittedKeys_(incoming, previous, keys) {
  if (!incoming || !previous || typeof previous !== 'object') return incoming;
  keys.forEach(function (k) {
    if (!Object.prototype.hasOwnProperty.call(incoming, k) && Object.prototype.hasOwnProperty.call(previous, k)) {
      incoming[k] = previous[k];
    }
  });
  return incoming;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}


// =====================================================================
// Voice / text -> structured income entries (Gemini)
// =====================================================================
// Script Property: GEMINI_API_KEY  (Apps Script editor > Project Settings > Script properties)
// Models are tried in order; if one fails (unknown/retired model, quota, 5xx) the next is used.
// Change these two constants if Google retires a model name.
var GEMINI_MODEL_PRIMARY = 'gemini-3.5-flash-lite';
var GEMINI_MODEL_FALLBACK = 'gemini-3.8-flash';
var GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
var VOICE_MAX_AUDIO_B64 = 9000000;   // ~6.7 MB of audio; 30 s of voice is ~0.3 MB
var VOICE_MAX_TEXT = 2000;
var VOICE_DEFAULT_RATES = { Aditya: 25, Neha: 24.5 };
var VOICE_DEFAULT_RATE_OTHER = 25;

function voiceDefaultRatesLabel_() {
  return 'Aditya $' + VOICE_DEFAULT_RATES.Aditya.toFixed(2) + '/hr, Neha $' + VOICE_DEFAULT_RATES.Neha.toFixed(2) + '/hr, anyone else $' + VOICE_DEFAULT_RATE_OTHER.toFixed(2) + '/hr';
}
var VOICE_ALLOWED_MIME = ['audio/webm', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/flac'];

var BCL_SHIFT = 'BC Liquor \u2022 Daily Shift Hours';
var BCL_BIWEEKLY = 'BC Liquor \u2022 Bi-Weekly Pay';
// Must match FAMILY_MEMBERS in index.html exactly.
var VOICE_MEMBERS = [
  { name: 'Aditya', streams: [BCL_SHIFT, BCL_BIWEEKLY, 'Uber', 'Lyft', 'Instacart', 'LED Lights Sales', 'Envision'] },
  { name: 'Neha', streams: [BCL_SHIFT, BCL_BIWEEKLY, 'Monthly Salary'] },
  { name: 'Namit', streams: ['Weekly Income'] },
  { name: 'Shanaya', streams: ['Child Care Benefit'] },
  { name: 'S.K. Surendra Katyal', streams: ['Monthly Income'] }
];

function voiceMemberNames_() {
  return VOICE_MEMBERS.map(function (m) { return m.name; });
}

function voiceMember_(name) {
  for (var i = 0; i < VOICE_MEMBERS.length; i++) if (VOICE_MEMBERS[i].name === name) return VOICE_MEMBERS[i];
  return null;
}

function voiceIsoOk_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  var dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function voiceWeekday_(iso) {
  var names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return names[new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))).getUTCDay()];
}

/** System instruction: the rules Gemini must follow. Pure function (unit-tested). */
function voiceBuildSystemPrompt_(today, defaultDate) {
  var lines = [];
  lines.push('You are the data-entry parser for a family income tracker. The user speaks (or types) in English, Hindi, or Hinglish (Hindi/English mixed, sometimes Indian-accented). Hindi may be in Devanagari or Roman letters.');
  lines.push('Step 1: transcribe exactly what was said into "transcript" (use Roman letters / Hinglish for Hindi words; keep numbers as digits). If the input is typed text, copy it into "transcript".');
  lines.push('Step 2: extract every income entry the user wants to LOG into "entries". Only extract entries the user clearly stated. If they only ask a question (e.g. "is mahine kitna bana?") or say nothing usable, return entries as an empty array.');
  lines.push('Step 3 — edits, deletes, and questions (never save anything yourself; you only describe the request):');
  lines.push('- DELETE / REMOVE ("delete Neha\'s BC Liquor yesterday", "hata do", "remove Aditya Uber yesterday"): set intent to "delete". Add one op per entry with op "delete", hours null, amount null. Do not also put them in entries. If they say "BC Liquor" without saying shift vs paycheque, output TWO delete ops: one for "' + BCL_SHIFT + '" and one for "' + BCL_BIWEEKLY + '".');
  lines.push('- CHANGE / SET ("change Aditya Uber to 80", "badal do", "set Neha BC Liquor to 5 hours"): set intent to "update". Add ops with op "update" and the new hours or amount. Do not also put them in entries. "to 80" on Uber, Lyft, or any non-hourly stream is dollars. A number plus hours/ghante on BC Liquor is hours, with amount null.');
  lines.push('- QUESTION ("how much did Aditya make this week?", "is mahine Uber se kitna bana?"): set intent to "question". entries and ops must both be empty. The app computes the answer from saved data. Do not invent entries.');
  lines.push('- Otherwise set intent to "log" and ops to an empty array. New income stays in entries exactly as before.');
  lines.push('');
  lines.push('Family members and the ONLY valid streams for each (copy stream names exactly, character for character):');
  VOICE_MEMBERS.forEach(function (m) {
    lines.push('- ' + m.name + ': ' + m.streams.map(function (s) { return '"' + s + '"'; }).join(', '));
  });
  lines.push('Name hints: Adi / Ady / Aditya = Aditya. Neha = Neha. Namit = Namit. Shanaya = Shanaya. Papa / Papaji / Surendra / S.K. / SK = "S.K. Surendra Katyal". If no member is named but the stream belongs to only one member (Uber, Lyft, Instacart, LED Lights Sales, Envision = Aditya; Monthly Salary = Neha; Weekly Income = Namit; Child Care Benefit = Shanaya; Monthly Income = S.K. Surendra Katyal), use that member. If the member is ambiguous (e.g. BC Liquor with no name), skip that entry and explain in "notes".');
  lines.push('If two or more people share the same entry ("Aditya aur Neha dono ke 7 hours BC Liquor"), output one entry per person.');
  lines.push('');
  lines.push('Streams:');
  lines.push('- "' + BCL_SHIFT + '" is HOURLY. Set "hours" to the hours worked (0 is valid and means a shift of zero hours; 0 to 24 only) and set "amount" to null: the app multiplies hours by that member\'s own hourly rate (' + voiceDefaultRatesLabel_() + '). "BC Liquor", "BCL", "liquor store", "bc likar" with hours or a shift = this stream. "saade saat" = 7.5, "dedh" = 1.5, "dhai" = 2.5, "paune" = minus 0.25.');
  lines.push('- "' + BCL_BIWEEKLY + '" is a dollar paycheque: use it only when the user says pay, paycheque/paycheck, bi-weekly or salary for BC Liquor, with a dollar "amount" and "hours" null. If the user gives BC Liquor a dollar amount without saying pay/paycheque/bi-weekly and without hours, do not guess: skip it and say so in "notes".');
  lines.push('- All other streams are plain dollar amounts: set "amount" and set "hours" to null. Never invent hours for them.');
  lines.push('- "Lift", "Lyf" = Lyft. "Ubar", "Oober", "Uber Eats" = Uber. "Insta cart" = Instacart. "Invision", "En vision" = Envision. "LED", "lights" = LED Lights Sales. For Neha, "salary"/"tankhwah" = Monthly Salary.');
  lines.push('');
  lines.push('Amounts are in dollars (CAD). Spoken decimals: "seventy two sixty eight", "72 68", "72 point 68" and "बहत्तर अड़सठ" all mean 72.68 when it is clearly a money amount with cents; "eighty three fifty nine" = 83.59. Write amounts as plain numbers with at most 2 decimals (no $ sign, no commas). Hindi number words (ek, do, teen, char, paanch, chhe, saat, aath, nau, das, bees, pachas, sau ...) are numbers.');
  lines.push('If the user corrects themselves ("no, make that 67.34"), keep only the final value. Do not output the same member+stream+date twice.');
  lines.push('');
  lines.push('Dates: write every date as YYYY-MM-DD. Today is ' + today + ' (' + voiceWeekday_(today) + '). "aaj"/"today" = ' + today + '. "kal" is ambiguous in Hindi: it means yesterday when the entry is something already done/earned ("kal Aditya ne 7 ghante kiye", "kal ka Uber"), so use yesterday (' + voiceShiftIso_(today, -1) + ') unless the user clearly talks about the future. "parso" = the day before yesterday (' + voiceShiftIso_(today, -2) + '). "yesterday" = ' + voiceShiftIso_(today, -1) + '. Weekday names ("Thursday", "guruvar") = the most recent such weekday on or before today ("last Thursday" = strictly before today). Month-day dates ("Nov 20", "20 November ko") use the year of today, or the previous year if that would be in the future. If no date is said, use ' + defaultDate + '.');
  lines.push('');
  lines.push('Keep "notes" short (one or two sentences, or an empty string): mention anything skipped, ambiguous, unclear audio, or assumed. Never invent entries to fill gaps. Output must match the JSON schema.');
  return lines.join('\n');
}

function voiceShiftIso_(iso, days) {
  var t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) + days * 86400000;
  var d = new Date(t);
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}

/** responseSchema for generateContent. Pure function. */
function voiceResponseSchema_() {
  return {
    type: 'OBJECT',
    properties: {
      transcript: { type: 'STRING', description: 'What the user said, transcribed.' },
      entries: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            member: { type: 'STRING', enum: voiceMemberNames_() },
            stream: { type: 'STRING', description: 'Exact stream name valid for that member.' },
            hours: { type: 'NUMBER', nullable: true, description: 'Hours worked, only for the BC Liquor Daily Shift Hours stream, otherwise null.' },
            amount: { type: 'NUMBER', nullable: true, description: 'Dollar amount for non-hourly streams, otherwise null.' },
            date: { type: 'STRING', description: 'YYYY-MM-DD' }
          },
          required: ['member', 'stream', 'hours', 'amount', 'date']
        }
      },
      notes: { type: 'STRING' },
      intent: { type: 'STRING', enum: ['log', 'update', 'delete', 'question', 'mixed'], description: 'log = new entries, update = change existing, delete = remove, question = answer only, mixed = more than one.' },
      ops: {
        type: 'ARRAY',
        description: 'Edits and deletions. Empty when intent is log or question.',
        items: {
          type: 'OBJECT',
          properties: {
            op: { type: 'STRING', enum: ['update', 'delete'] },
            member: { type: 'STRING', enum: voiceMemberNames_() },
            stream: { type: 'STRING', description: 'Exact stream name valid for that member.' },
            hours: { type: 'NUMBER', nullable: true },
            amount: { type: 'NUMBER', nullable: true },
            date: { type: 'STRING', description: 'YYYY-MM-DD' }
          },
          required: ['op', 'member', 'stream', 'hours', 'amount', 'date']
        }
      }
    },
    required: ['transcript', 'entries', 'notes', 'intent', 'ops']
  };
}

/** Builds the generateContent request body. Pure function. */
function voiceBuildRequest_(opts) {
  var parts = [];
  var userText = 'Parse this input.';
  if (opts.text) userText = 'Typed text to parse: """' + opts.text + '"""';
  if (opts.audio) {
    userText = opts.text
      ? 'Parse the attached voice recording. A rough on-device transcript, which may contain mistakes, was: """' + opts.text + '"""'
      : 'Parse the attached voice recording.';
  }
  parts.push({ text: userText });
  if (opts.audio) parts.push({ inline_data: { mime_type: opts.mimeType, data: opts.audio } });
  return {
    systemInstruction: { parts: [{ text: voiceBuildSystemPrompt_(opts.today, opts.defaultDate) }] },
    contents: [{ role: 'user', parts: parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: voiceResponseSchema_(),
      maxOutputTokens: 2048
    }
  };
}

function voiceNormKey_(s) {
  return String(s || '').toLowerCase().replace(/[\u2022\u00b7\u2013\u2014\-_.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Map whatever stream text Gemini returned to one of the member's exact stream names (or ''). */
function voiceResolveStream_(member, rawStream, hours, op) {
  var m = voiceMember_(member);
  if (!m) return '';
  var raw = String(rawStream || '');
  if (m.streams.indexOf(raw) !== -1) return raw;
  var key = voiceNormKey_(raw);
  for (var i = 0; i < m.streams.length; i++) if (voiceNormKey_(m.streams[i]) === key) return m.streams[i];
  var hasBcl = m.streams.indexOf(BCL_SHIFT) !== -1;
  if (hasBcl && /^(bc liquor|bcl|liquor|bc)( daily)?( shift)?( hours?)?$/.test(key)) {
    if (op === 'delete') return '*bcl-both*';
    return hours !== null && hours !== undefined ? BCL_SHIFT : '';
  }
  if (hasBcl && /bi ?weekly|paycheque|paycheck/.test(key) && /liquor|bcl|bc/.test(key)) return BCL_BIWEEKLY;
  if (key === 'monthly income' && m.streams.indexOf('Monthly Salary') !== -1) return 'Monthly Salary';
  if (key === 'monthly salary' && m.streams.indexOf('Monthly Income') !== -1) return 'Monthly Income';
  return '';
}

function voiceRound2_(n) { return Math.round(n * 100) / 100; }

function voiceNumOrNull_(v) {
  if (v === null || v === undefined || v === '') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}

/** Validates/normalizes Gemini's parsed JSON. Pure function: never trusts the model. */
function voiceSanitize_(parsed, defaultDate) {
  var out = { transcript: '', entries: [], ops: [], intent: 'log', notes: '', dropped: [] };
  if (!parsed || typeof parsed !== 'object') return out;
  out.transcript = String(parsed.transcript || '').trim().slice(0, 1000);
  out.notes = String(parsed.notes || '').trim().slice(0, 500);
  var intents = ['log', 'update', 'delete', 'question', 'mixed'];
  out.intent = intents.indexOf(String(parsed.intent || '')) === -1 ? 'log' : String(parsed.intent);
  var list = Array.isArray(parsed.entries) ? parsed.entries : [];
  list.forEach(function (e) {
    if (!e || typeof e !== 'object') return;
    var member = String(e.member || '').trim();
    var mem = voiceMember_(member);
    if (!mem) { out.dropped.push('Unknown family member "' + member.slice(0, 40) + '"'); return; }
    var hours = voiceNumOrNull_(e.hours);
    var amount = voiceNumOrNull_(e.amount);
    var stream = voiceResolveStream_(member, e.stream, hours);
    if (!stream) { out.dropped.push(member + ' has no stream "' + String(e.stream || '').slice(0, 40) + '"'); return; }
    var date = voiceIsoOk_(e.date) ? e.date : defaultDate;
    if (stream === BCL_SHIFT) {
      if (hours === null) {
        // Allow the client to convert a dollar-only shift using the member's saved rate.
        if (amount === null || amount <= 0) { out.dropped.push(member + ' \u2022 BC Liquor shift: no hours heard'); return; }
      } else if (hours < 0 || hours > 24) {
        out.dropped.push(member + ' \u2022 BC Liquor shift: ' + hours + ' hours looks wrong'); return;
      }
      if (hours !== null) amount = null;
    } else {
      hours = null;
      if (amount === null || !(amount > 0)) { out.dropped.push(member + ' \u2022 ' + stream + ': no amount heard'); return; }
      if (amount > 1000000) { out.dropped.push(member + ' \u2022 ' + stream + ': amount looks wrong'); return; }
      amount = voiceRound2_(amount);
    }
    for (var k = out.entries.length - 1; k >= 0; k--) {
      var x = out.entries[k];
      if (x.member === member && x.stream === stream && x.date === date) out.entries.splice(k, 1); // later value wins
    }
    out.entries.push({ member: member, stream: stream, hours: hours === null ? null : voiceRound2_(hours), amount: amount, date: date });
  });
  var opsIn = Array.isArray(parsed.ops) ? parsed.ops : [];
  opsIn.forEach(function (e) {
    if (!e || typeof e !== 'object') return;
    var op = String(e.op || '').toLowerCase();
    if (op !== 'update' && op !== 'delete') { out.dropped.push('Ignored op "' + op.slice(0, 20) + '"'); return; }
    var member = String(e.member || '').trim();
    if (!voiceMember_(member)) { out.dropped.push('Unknown family member "' + member.slice(0, 40) + '"'); return; }
    var hours = voiceNumOrNull_(e.hours);
    var amount = voiceNumOrNull_(e.amount);
    var stream = voiceResolveStream_(member, e.stream, hours, op);
    var date = voiceIsoOk_(e.date) ? e.date : defaultDate;
    var streams = stream === '*bcl-both*' ? [BCL_SHIFT, BCL_BIWEEKLY] : [stream];
    if (!stream) { out.dropped.push(member + ' has no stream "' + String(e.stream || '').slice(0, 40) + '"'); return; }
    streams.forEach(function (one) {
      var opHours = hours;
      var opAmount = amount;
      if (op === 'delete') {
        opHours = null;
        opAmount = null;
      } else if (one === BCL_SHIFT) {
        if (opHours === null) {
          if (opAmount === null || opAmount <= 0) { out.dropped.push(member + ' • BC Liquor shift: no hours to change to'); return; }
        } else if (opHours < 0 || opHours > 24) {
          out.dropped.push(member + ' • BC Liquor shift: ' + opHours + ' hours looks wrong'); return;
        }
        if (opHours !== null) opAmount = null;
      } else {
        opHours = null;
        if (opAmount === null || !(opAmount > 0)) { out.dropped.push(member + ' • ' + one + ': no amount to change to'); return; }
        if (opAmount > 1000000) { out.dropped.push(member + ' • ' + one + ': amount looks wrong'); return; }
        opAmount = voiceRound2_(opAmount);
      }
      for (var k = out.ops.length - 1; k >= 0; k--) {
        var x = out.ops[k];
        if (x.op === op && x.member === member && x.stream === one && x.date === date) out.ops.splice(k, 1);
      }
      out.ops.push({ op: op, member: member, stream: one, hours: opHours === null ? null : voiceRound2_(opHours), amount: opAmount, date: date });
    });
  });
  if (out.ops.length) {
    out.entries = out.entries.filter(function (en) {
      return !out.ops.some(function (op) {
        return (op.op === 'update' || op.op === 'delete') && op.member === en.member && op.stream === en.stream && op.date === en.date;
      });
    });
  }
  return out;
}

/** Extracts the JSON object from a generateContent response. Pure function. */
function voiceExtractJson_(resp) {
  var cands = resp && resp.candidates;
  if (!cands || !cands.length) return null;
  var parts = (cands[0].content && cands[0].content.parts) || [];
  var text = '';
  for (var i = 0; i < parts.length; i++) if (typeof parts[i].text === 'string' && !parts[i].thought) text += parts[i].text;
  text = text.trim();
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(text); } catch (err) { /* fall through */ }
  var a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a !== -1 && b > a) { try { return JSON.parse(text.substring(a, b + 1)); } catch (err2) { return null; } }
  return null;
}

function voiceCallGemini_(model, apiKey, requestBody) {
  var res = UrlFetchApp.fetch(GEMINI_ENDPOINT + encodeURIComponent(model) + ':generateContent', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': apiKey },
    payload: JSON.stringify(requestBody),
    muteHttpExceptions: true
  });
  return { status: res.getResponseCode(), text: res.getContentText() };
}

function voiceParse_(body) {
  var apiKey = String(PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '').trim();
  if (!apiKey) return { ok: false, error: 'no_api_key' };

  var text = typeof body.text === 'string' ? body.text.trim().slice(0, VOICE_MAX_TEXT) : '';
  var audio = typeof body.audio === 'string' ? body.audio.replace(/^data:[^,]*,/, '').replace(/\s+/g, '') : '';
  var mimeType = '';
  if (audio) {
    if (audio.length > VOICE_MAX_AUDIO_B64) return { ok: false, error: 'bad_audio', detail: 'too_large' };
    if (!/^[A-Za-z0-9+\/]+={0,2}$/.test(audio)) return { ok: false, error: 'bad_audio', detail: 'not_base64' };
    mimeType = String(body.mimeType || '').toLowerCase().split(';')[0].trim();
    if (VOICE_ALLOWED_MIME.indexOf(mimeType) === -1) return { ok: false, error: 'bad_audio', detail: 'mime' };
  }
  if (!audio && !text) return { ok: false, error: 'empty_input' };

  var today = voiceIsoOk_(body.today) ? body.today : new Date().toISOString().slice(0, 10);
  var defaultDate = voiceIsoOk_(body.defaultDate) ? body.defaultDate : today;
  var request = voiceBuildRequest_({ text: text, audio: audio, mimeType: mimeType, today: today, defaultDate: defaultDate });

  var models = [GEMINI_MODEL_PRIMARY];
  if (GEMINI_MODEL_FALLBACK && GEMINI_MODEL_FALLBACK !== GEMINI_MODEL_PRIMARY) models.push(GEMINI_MODEL_FALLBACK);
  var lastStatus = 0;
  var lastDetail = '';
  for (var i = 0; i < models.length; i++) {
    var r;
    try {
      r = voiceCallGemini_(models[i], apiKey, request);
    } catch (err) {
      lastStatus = -1;
      lastDetail = String((err && err.message) || err).split(apiKey).join('***').slice(0, 200);
      continue;
    }
    lastStatus = r.status;
    if (r.status === 400 || r.status === 401 || r.status === 403) {
      // A bad key / blocked request will not be fixed by another model, except an unsupported-model 400.
      var msg = '';
      try { msg = String((JSON.parse(r.text).error || {}).message || ''); } catch (e1) {}
      if (/API key|permission|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg) || r.status !== 400) {
        return { ok: false, error: 'gemini_error', status: r.status, detail: msg.replace(apiKey, '***').slice(0, 160) };
      }
      continue;
    }
    if (r.status !== 200) continue; // 404 retired model, 429 quota, 5xx -> try next model
    var resp;
    try { resp = JSON.parse(r.text); } catch (e2) { continue; }
    var parsed = voiceExtractJson_(resp);
    if (!parsed) continue;
    var clean = voiceSanitize_(parsed, defaultDate);
    return { ok: true, transcript: clean.transcript, entries: clean.entries, ops: clean.ops, intent: clean.intent, notes: clean.notes, dropped: clean.dropped, model: models[i] };
  }
  return { ok: false, error: 'gemini_error', status: lastStatus, detail: lastDetail };
}

/**
 * Editor helper: run once from the Apps Script editor (Run > testVoiceParse) AFTER adding the
 * GEMINI_API_KEY script property. It triggers the one-time "connect to an external service"
 * permission prompt and logs a sample parse of typed text. It saves nothing.
 */
function testVoiceParse() {
  var today = new Date().toISOString().slice(0, 10);
  var out = voiceParse_({ text: 'aaj Aditya ke saat ghante BC Liquor aur pachas dollar Uber, Neha ke 7 hours', today: today });
  Logger.log(JSON.stringify(out));
  return out;
}


// =====================================================================
// Phone reminders via ntfy (time-driven triggers on Google's servers)
// =====================================================================
// Run installReminderTriggers() from the Apps Script editor (safe to rerun). It:
//   1. removes any earlier reminder triggers and recreates them (idempotent),
//   2. does NOT write NTFY_TOPIC — set that Script Property yourself (the repo is public),
//   3. creates triggers in America/Vancouver time:
//        reminderNightly  21:30  -> push if TODAY has no entries
//        reminderFollowup 23:00  -> push if TODAY still has no entries
//        reminderMorning  11:00  -> push if YESTERDAY had no entries
//        reminderWeekly   Mon 08:00 -> last Mon–Sun totals per person, per job, and grand total
//        reminderNamitWeekly     Thu 09:00 -> Namit's Weekly Income if that Thursday is still empty
//        reminderMonthly30th     daily 09:00 -> on the 30th (or the last day of February), missing monthly paydays
//        reminderRetryPending    one-shot, ~12 minutes later, only if a reminder delivered nothing
// The live editor may already have Namit / 30th triggers at other hours. This file keeps those
// function names so a paste does not delete them. installReminderTriggers recreates them at the
// hours above; skip that run if the live hours must stay as they are.
// testNtfy() sends one test push right away, whatever is logged.
// These functions only READ the State sheet; they never change app data.
// Apps Script clock triggers fire within +/-15 minutes of the chosen minute.

// Never hard-code a topic. NTFY_TOPIC is read from Script Properties only.
// This placeholder is recognized so a redacted copy can never be published as the topic.
var NTFY_TOPIC_PLACEHOLDER = 'REPLACE_WITH_TOPIC_FROM_SCRIPT_PROPERTY';
var NTFY_SERVER = 'https://ntfy.sh/';
var REMINDER_APP_URL = 'https://akatyal0207-alt.github.io/family-income/';
var REMINDER_TZ = 'America/Vancouver';
var REMINDER_HANDLERS = ['reminderNightly', 'reminderFollowup', 'reminderMorning', 'reminderWeekly', 'reminderNamitWeekly', 'reminderMonthly30th', 'reminderRetryPending'];
var REMINDER_RETRY_HANDLER = 'reminderRetryPending';
var REMINDER_RETRY_PROP = 'REMINDER_RETRY';
var REMINDER_RETRY_AFTER_MS = 12 * 60 * 1000;

/** Run once from the editor. Recreates reminder triggers (safe to rerun). Does not write NTFY_TOPIC. */
function installReminderTriggers() {
  var props = PropertiesService.getScriptProperties();
  var existingTopic = String(props.getProperty('NTFY_TOPIC') || '').trim();
  if (!existingTopic || existingTopic === NTFY_TOPIC_PLACEHOLDER) {
    if (existingTopic === NTFY_TOPIC_PLACEHOLDER) props.deleteProperty('NTFY_TOPIC');
    Logger.log('NTFY_TOPIC is not set. Add it under Project Settings > Script properties. Triggers were still installed.');
  }
  var removed = 0;
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (REMINDER_HANDLERS.indexOf(existing[i].getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(existing[i]);
      removed++;
    }
  }
  ScriptApp.newTrigger('reminderNightly').timeBased().everyDays(1).atHour(21).nearMinute(30).inTimezone(REMINDER_TZ).create();
  ScriptApp.newTrigger('reminderFollowup').timeBased().everyDays(1).atHour(23).nearMinute(0).inTimezone(REMINDER_TZ).create();
  ScriptApp.newTrigger('reminderMorning').timeBased().everyDays(1).atHour(11).nearMinute(0).inTimezone(REMINDER_TZ).create();
  // Monday ~8:00 America/Vancouver. Clock triggers fire within about ±15 minutes.
  ScriptApp.newTrigger('reminderWeekly').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).nearMinute(0).inTimezone(REMINDER_TZ).create();
  // Live projects may already run these two. Names match so a paste keeps the functions.
  ScriptApp.newTrigger('reminderNamitWeekly').timeBased().onWeekDay(ScriptApp.WeekDay.THURSDAY).atHour(9).nearMinute(0).inTimezone(REMINDER_TZ).create();
  ScriptApp.newTrigger('reminderMonthly30th').timeBased().everyDays(1).atHour(9).nearMinute(0).inTimezone(REMINDER_TZ).create();
  installBackupTrigger_();
  var msg = 'Reminders installed: removed ' + removed + ' old trigger(s); created reminderNightly 21:30, reminderFollowup 23:00, reminderMorning 11:00, reminderWeekly Monday 08:00, reminderNamitWeekly Thursday 09:00, reminderMonthly30th daily 09:00 (sends only on the payday), backupStateDaily 03:00 (' + REMINDER_TZ + '). NTFY_TOPIC was not changed.';
  Logger.log(msg);
  return msg;
}

function reminderNightly() { return reminderCheck_('nightly', 0); }
function reminderFollowup() { return reminderCheck_('followup', 0); }
function reminderMorning() { return reminderCheck_('morning', -1); }

/** Monday morning: push last Mon–Sun totals (per person, per job, grand total). Reads state only. */
function reminderWeekly() {
  return reminderWeekly_(false);
}

function reminderWeekly_(isRetry) {
  var today = reminderTodayIso_();
  var text = weeklySummaryText_(readState_().state, today);
  var res = reminderDeliver_(text, 'Family Income — last week');
  var out = reminderLogFields_({ kind: 'weekly', date: today, sent: res.ok, via: res.via, detail: (res.ntfy && res.ntfy.detail) || '' }, res);
  if (!res.ok && !isRetry) reminderScheduleRetry_({ kind: 'weekly', date: today });
  Logger.log(JSON.stringify(out));
  return out;
}

/**
 * Thursday: remind if Namit's Weekly Income is not logged for today.
 * Present on the live Apps Script project even when an older repo copy omitted it.
 */
function reminderNamitWeekly() {
  return reminderNamitWeekly_(false);
}

function reminderNamitWeekly_(isRetry) {
  var today = reminderTodayIso_();
  var dow = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)))).getUTCDay();
  var out;
  if (dow !== 4) {
    out = { kind: 'namit', date: today, sent: false, skipped: 'not_thursday' };
  } else if (reminderHasStream_(readState_().state, today, 'Namit', 'Weekly Income')) {
    out = { kind: 'namit', date: today, sent: false, skipped: 'already_logged' };
  } else {
    var res = reminderDeliver_('Namit\'s Thursday Weekly Income is not logged yet — tap to open and log it.', 'Family Income');
    out = reminderLogFields_({ kind: 'namit', date: today, sent: res.ok, via: res.via }, res);
    if (!res.ok && !isRetry) reminderScheduleRetry_({ kind: 'namit', date: today });
  }
  Logger.log(JSON.stringify(out));
  return out;
}

/**
 * Daily 09:00 check. Sends only on the 30th, or the last day of February, and only
 * when a monthly payday stream is still missing. Same payday rule as the app.
 */
function reminderMonthly30th() {
  return reminderMonthly30th_(false);
}

function reminderMonthly30th_(isRetry) {
  var today = reminderTodayIso_();
  var out;
  if (!reminderIsMonthlyPayday_(today)) {
    out = { kind: 'monthly30', date: today, sent: false, skipped: 'not_payday' };
  } else {
    var missing = reminderMissingMonthly_(readState_().state, today);
    if (!missing.length) {
      out = { kind: 'monthly30', date: today, sent: false, skipped: 'already_logged' };
    } else {
      var res = reminderDeliver_('Monthly payday (' + reminderLabel_(today) + '): still missing ' + missing.join(', ') + ' — tap to open and log them.', 'Family Income');
      out = reminderLogFields_({ kind: 'monthly30', date: today, missing: missing, sent: res.ok, via: res.via }, res);
      if (!res.ok && !isRetry) reminderScheduleRetry_({ kind: 'monthly30', date: today });
    }
  }
  Logger.log(JSON.stringify(out));
  return out;
}

/** One-shot retry scheduled when a reminder delivered nothing. Re-checks the same rules. */
function reminderRetryPending() {
  var raw = '';
  try { raw = String(PropertiesService.getScriptProperties().getProperty(REMINDER_RETRY_PROP) || ''); } catch (e) { raw = ''; }
  try { PropertiesService.getScriptProperties().deleteProperty(REMINDER_RETRY_PROP); } catch (e2) {}
  reminderClearRetryTriggers_();
  var spec = null;
  try { spec = raw ? JSON.parse(raw) : null; } catch (e3) { spec = null; }
  if (!spec || !spec.kind) {
    var empty = { kind: 'retry', sent: false, skipped: 'nothing_pending' };
    Logger.log(JSON.stringify(empty));
    return empty;
  }
  if (spec.kind === 'weekly') return reminderWeekly_(true);
  if (spec.kind === 'namit') return reminderNamitWeekly_(true);
  if (spec.kind === 'monthly30') return reminderMonthly30th_(true);
  if (spec.kind === 'nightly') return reminderCheck_('nightly', 0, true);
  if (spec.kind === 'followup') return reminderCheck_('followup', 0, true);
  if (spec.kind === 'morning') return reminderCheck_('morning', -1, true);
  var unknown = { kind: 'retry', sent: false, skipped: 'unknown_kind' };
  Logger.log(JSON.stringify(unknown));
  return unknown;
}

/** Editor helper: sends a test push immediately, regardless of logged entries. */
function testNtfy() {
  var res = reminderSendPush_('Test: Family Income reminders are connected to this phone.');
  Logger.log(JSON.stringify(res));
  return res;
}

function reminderTodayIso_() {
  return Utilities.formatDate(new Date(), REMINDER_TZ, 'yyyy-MM-dd');
}

function reminderShiftIso_(iso, days) {
  var t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) + days * 86400000;
  var d = new Date(t);
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}

/** "Wed Dec 9" */
function reminderLabel_(iso) {
  var days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var d = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))));
  return days[d.getUTCDay()] + ' ' + months[d.getUTCMonth()] + ' ' + d.getUTCDate();
}

/**
 * Counts the non-deleted entries for one date. The app deletes an entry by removing its key
 * from state.entries, so normally a deleted entry is simply absent. Defensively, an entry that
 * carries a deleted marker (deleted / isDeleted = true, or logged = false) is not counted.
 */
function reminderCountEntries_(state, iso) {
  var entries = (state && state.entries) || {};
  var n = 0;
  Object.keys(entries).forEach(function (k) {
    var e = entries[k];
    if (!e || typeof e !== 'object') return;
    var d = (typeof e.date === 'string' && e.date) ? e.date : String(k).split('__')[0];
    if (d !== iso) return;
    if (e.deleted === true || e.isDeleted === true || e.logged === false) return;
    n++;
  });
  return n;
}

function reminderMessage_(kind, iso) {
  var label = reminderLabel_(iso);
  if (kind === 'followup') return 'Second reminder: still no entries for ' + label + ' \u2014 tap to open and log today\'s income.';
  if (kind === 'morning') return 'Yesterday (' + label + ') wasn\'t logged \u2014 tap to open and log it.';
  return 'No entries yet for ' + label + ' \u2014 tap to open and log today\'s income.';
}

function reminderCheck_(kind, dayOffset, isRetry) {
  var iso = reminderShiftIso_(reminderTodayIso_(), dayOffset);
  var state = readState_().state;
  var count = reminderCountEntries_(state, iso);
  var out;
  if (count > 0) {
    out = { kind: kind, date: iso, entries: count, sent: false };
  } else {
    var res = reminderDeliver_(reminderMessage_(kind, iso), 'Family Income');
    out = reminderLogFields_({ kind: kind, date: iso, entries: 0, sent: res.ok, via: res.via }, res);
    if (!res.ok && !isRetry) reminderScheduleRetry_({ kind: kind, date: iso });
  }
  Logger.log(JSON.stringify(out));
  return out;
}

/** Attach web-push and ntfy results. Never logs endpoints, keys, or the ntfy topic. */
function reminderLogFields_(out, res) {
  var push = (res && res.push) || {};
  var ntfy = (res && res.ntfy) || {};
  out.status = ntfy.status;
  out.push = {
    attempted: Number(push.attempted) || 0,
    ok: Number(push.ok) || 0,
    remaining: push.remaining == null ? (Number(push.attempted) || 0) : Number(push.remaining),
    error: push.error || '',
    statuses: push.statuses || []
  };
  out.ntfy = { ok: Boolean(ntfy.ok), status: ntfy.status, skipped: Boolean(ntfy.skipped), detail: ntfy.detail || '' };
  return out;
}

function reminderHasStream_(state, iso, member, stream) {
  var entries = (state && state.entries) || {};
  var found = false;
  Object.keys(entries).forEach(function (k) {
    var e = entries[k];
    if (!e || typeof e !== 'object') return;
    if (e.deleted === true || e.isDeleted === true || e.logged === false) return;
    var d = (typeof e.date === 'string' && e.date) ? e.date : String(k).split('__')[0];
    if (d !== iso) return;
    var parts = String(k).split('__');
    var m = e.member || parts[1] || '';
    var s = e.stream || parts.slice(2).join('__') || '';
    if (m === member && s === stream) found = true;
  });
  return found;
}

/** Same rule as the app: the 30th, or the last day of February. */
function reminderIsMonthlyPayday_(iso) {
  var y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)), d = Number(iso.slice(8, 10));
  if (d === 30) return true;
  if (m === 2) {
    var last = new Date(Date.UTC(y, 2, 0)).getUTCDate();
    return d === last;
  }
  return false;
}

function reminderMissingMonthly_(state, iso) {
  var need = [
    { member: 'Neha', stream: 'Monthly Salary', label: 'Neha Monthly Salary' },
    { member: 'Shanaya', stream: 'Child Care Benefit', label: 'Shanaya Child Care Benefit' },
    { member: 'S.K. Surendra Katyal', stream: 'Monthly Income', label: 'S.K. Monthly Income' }
  ];
  var missing = [];
  need.forEach(function (row) {
    if (!reminderHasStream_(state, iso, row.member, row.stream)) missing.push(row.label);
  });
  return missing;
}

function reminderClearRetryTriggers_() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === REMINDER_RETRY_HANDLER) ScriptApp.deleteTrigger(existing[i]);
  }
}

function reminderScheduleRetry_(spec) {
  try {
    PropertiesService.getScriptProperties().setProperty(REMINDER_RETRY_PROP, JSON.stringify({
      kind: spec.kind,
      date: spec.date || ''
    }));
    reminderClearRetryTriggers_();
    ScriptApp.newTrigger(REMINDER_RETRY_HANDLER).timeBased().after(REMINDER_RETRY_AFTER_MS).create();
    Logger.log('Scheduled one reminder retry in 12 minutes because nothing was delivered.');
  } catch (err) {
    Logger.log('Could not schedule a reminder retry.');
  }
}

function reminderTopic_() {
  var topic = String(PropertiesService.getScriptProperties().getProperty('NTFY_TOPIC') || '').trim();
  if (!topic || topic === NTFY_TOPIC_PLACEHOLDER || topic.indexOf('REPLACE_') === 0) return '';
  return topic;
}

function reminderPostNtfy_(topic, message, title) {
  var res = UrlFetchApp.fetch(NTFY_SERVER + encodeURIComponent(topic), {
    method: 'post',
    contentType: 'text/plain; charset=utf-8',
    payload: message,
    headers: {
      'Title': title || 'Family Income',
      'Click': REMINDER_APP_URL,
      'Tags': 'moneybag',
      'Priority': 'default'
    },
    muteHttpExceptions: true
  });
  var status = res.getResponseCode();
  return { ok: status >= 200 && status < 300, status: status };
}

function reminderSendPush_(message, title) {
  var topic = reminderTopic_();
  if (!topic) return { ok: false, status: 0, detail: 'no_topic' };
  var last;
  try {
    last = reminderPostNtfy_(topic, message, title);
  } catch (err) {
    return { ok: false, status: -1, detail: String((err && err.message) || err).split(topic).join('***').slice(0, 200) };
  }
  // ntfy.sh returns 429 to Apps Script because many scripts share Google's egress IPs.
  // One retry after ~2s. Web push is the primary reminder path; ntfy is the fallback.
  if (last.status === 429) {
    Logger.log('ntfy HTTP 429 (rate limited on shared Google IPs). Web push is the primary path. Retrying ntfy once after 2 seconds.');
    Utilities.sleep(2000);
    try {
      last = reminderPostNtfy_(topic, message, title);
    } catch (err2) {
      return { ok: false, status: -1, detail: String((err2 && err2.message) || err2).split(topic).join('***').slice(0, 200) };
    }
    if (last.status === 429) {
      Logger.log('ntfy HTTP 429 again after the retry. This ntfy message was not delivered. Web push is the primary reminder path.');
    } else {
      Logger.log('ntfy retry finished with HTTP ' + last.status + '.');
    }
  }
  return last;
}

/**
 * Most recently completed Monday–Sunday, as ISO dates.
 * On Monday this is the week that ended yesterday. Pure function.
 */
function lastCompleteWeek_(todayIso) {
  var dow = new Date(Date.UTC(Number(todayIso.slice(0, 4)), Number(todayIso.slice(5, 7)) - 1, Number(todayIso.slice(8, 10)))).getUTCDay();
  var daysBackToSunday = dow === 0 ? 7 : dow;
  var sunday = voiceShiftIso_(todayIso, -daysBackToSunday);
  var monday = voiceShiftIso_(sunday, -6);
  return { start: monday, end: sunday };
}

function weeklyCents_(n) { return Math.round((Number(n) || 0) * 100); }

function weeklyMoney_(cents) {
  var neg = cents < 0;
  var v = Math.abs(cents);
  var dollars = Math.floor(v / 100);
  var frac = ('0' + (v % 100)).slice(-2);
  var withCommas = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-$' : '$') + withCommas + '.' + frac;
}

/**
 * Plain-text weekly summary. Pure: does not read the sheet or Script Properties.
 * Includes every family member (even $0) and only jobs that earned money.
 */
function weeklySummaryText_(state, todayIso) {
  var range = lastCompleteWeek_(todayIso);
  var entries = (state && state.entries) || {};
  var byMember = {};
  var grand = 0;
  Object.keys(entries).forEach(function (k) {
    var e = entries[k];
    if (!e || typeof e !== 'object') return;
    if (e.deleted === true || e.isDeleted === true || e.logged === false) return;
    var d = (typeof e.date === 'string' && e.date) ? e.date : String(k).split('__')[0];
    if (d < range.start || d > range.end) return;
    var cents = weeklyCents_(e.amount);
    if (!(cents > 0)) return;
    var parts = String(k).split('__');
    var member = e.member || parts[1] || 'Unknown';
    var stream = e.stream || parts.slice(2).join('__') || 'Other';
    if (!byMember[member]) byMember[member] = { total: 0, streams: {} };
    byMember[member].total += cents;
    byMember[member].streams[stream] = (byMember[member].streams[stream] || 0) + cents;
    grand += cents;
  });

  var order = voiceMemberNames_().slice();
  Object.keys(byMember).forEach(function (name) {
    if (order.indexOf(name) === -1) order.push(name);
  });

  var lines = [];
  lines.push('Last week (' + reminderLabel_(range.start) + ' – ' + reminderLabel_(range.end) + ')');
  lines.push('');
  order.forEach(function (name) {
    var bucket = byMember[name] || { total: 0, streams: {} };
    lines.push(name + ': ' + weeklyMoney_(bucket.total));
    var streams = Object.keys(bucket.streams).sort(function (a, b) { return bucket.streams[b] - bucket.streams[a]; });
    streams.forEach(function (stream) {
      lines.push('• ' + stream + ': ' + weeklyMoney_(bucket.streams[stream]));
    });
    lines.push('');
  });
  lines.push('Grand total: ' + weeklyMoney_(grand));
  return lines.join('\n');
}

// =====================================================================
// Daily backup of the state JSON into a separate Google Sheet in Drive
// =====================================================================
// Uses only the spreadsheets scope (no Drive API, no Cloud project setup).
// SpreadsheetApp.create makes a "Family Income Backups" spreadsheet in My Drive;
// its id is stored in Script Property BACKUP_SPREADSHEET_ID. Each run adds one
// tab named YYYY-MM-DDTHHmmss with the JSON split into 40,000-char cells
// down column A (cell limit is 50,000). Keeps the newest BACKUP_KEEP tabs.
// Restore: join column A of a tab top to bottom and JSON.parse it.

var BACKUP_HANDLER = 'backupStateDaily';
var BACKUP_KEEP = 60;
var BACKUP_BOOK_NAME = 'Family Income Backups';
var BACKUP_CHUNK = 40000;

function installBackupTrigger_() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === BACKUP_HANDLER) ScriptApp.deleteTrigger(existing[i]);
  }
  ScriptApp.newTrigger(BACKUP_HANDLER).timeBased().everyDays(1).atHour(3).nearMinute(0).inTimezone(REMINDER_TZ).create();
}

/** Editor helper: install only the daily backup trigger (also done by installReminderTriggers). */
function installBackupTrigger() {
  installBackupTrigger_();
  var msg = 'Daily backup installed: backupStateDaily around 03:00 ' + REMINDER_TZ + '. Keeps the last ' + BACKUP_KEEP + ' tabs in the "' + BACKUP_BOOK_NAME + '" spreadsheet.';
  Logger.log(msg);
  return msg;
}

/** Tab names are YYYY-MM-DDTHHmmss. Returns the oldest names to delete. Pure. */
function backupNamesToTrash_(names, keep) {
  var mine = (names || []).filter(function (n) { return /^\d{4}-\d{2}-\d{2}T\d{6}$/.test(String(n)); });
  mine.sort();
  var limit = keep > 0 ? keep : BACKUP_KEEP;
  if (mine.length <= limit) return [];
  return mine.slice(0, mine.length - limit);
}

function backupBook_() {
  var props = PropertiesService.getScriptProperties();
  var id = String(props.getProperty('BACKUP_SPREADSHEET_ID') || '').trim();
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (e) { /* deleted or inaccessible: recreate */ }
  }
  var book = SpreadsheetApp.create(BACKUP_BOOK_NAME);
  props.setProperty('BACKUP_SPREADSHEET_ID', book.getId());
  return book;
}

/** Time trigger: write the current state JSON into the backup spreadsheet. Does not change the main sheet. */
function backupStateDaily() {
  var cur = readState_();
  var stamp = Utilities.formatDate(new Date(), REMINDER_TZ, "yyyy-MM-dd'T'HHmmss");
  var payload = JSON.stringify({
    rev: cur.rev,
    updatedAt: cur.updatedAt,
    exportedAt: stamp,
    state: cur.state || { entries: {} }
  });
  var rows = [];
  for (var i = 0; i < payload.length; i += BACKUP_CHUNK) rows.push([payload.slice(i, i + BACKUP_CHUNK)]);
  if (!rows.length) rows.push(['{}']);
  var book = backupBook_();
  var sheet = book.getSheetByName(stamp) || book.insertSheet(stamp, 0);
  sheet.clear();
  sheet.getRange(1, 1, rows.length, 1).setNumberFormat('@').setValues(rows);
  // Drop the default empty "Sheet1" once a real backup tab exists.
  var blank = book.getSheetByName('Sheet1');
  if (blank && book.getSheets().length > 1) book.deleteSheet(blank);
  var names = book.getSheets().map(function (s) { return s.getName(); });
  backupNamesToTrash_(names, BACKUP_KEEP).forEach(function (n) {
    var s = book.getSheetByName(n);
    if (s && book.getSheets().length > 1) book.deleteSheet(s);
  });
  SpreadsheetApp.flush();
  var out = { ok: true, tab: stamp, chars: payload.length, cells: rows.length, kept: Math.min(names.length, BACKUP_KEEP), url: book.getUrl() };
  Logger.log(JSON.stringify(out));
  return out;
}

// =====================================================================
// Web Push (VAPID, payload-less) — no extra server, no paid service
// =====================================================================
// Script Properties (set by you, never committed):
//   VAPID_PUBLIC_KEY   base64url uncompressed P-256 public key (65 bytes)
//   VAPID_PRIVATE_KEY  base64url 32-byte private scalar
//   VAPID_SUBJECT      mailto:you@example.com
//   NTFY_FALLBACK      "off" once web push is confirmed on the phone; otherwise ntfy still sends
// Generate keys on your computer: node scripts/generate-vapid-keys.js
// Subscriptions live on the PushSubs sheet. A push with no body shows a generic
// notification from the service worker (payload encryption is not required).

var PUSH_SHEET = 'PushSubs';

function vapidConfig_() {
  var props = PropertiesService.getScriptProperties();
  var publicKey = String(props.getProperty('VAPID_PUBLIC_KEY') || '').trim();
  var privateKey = String(props.getProperty('VAPID_PRIVATE_KEY') || '').trim();
  var subject = String(props.getProperty('VAPID_SUBJECT') || '').trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (publicKey.indexOf('REPLACE_') === 0 || privateKey.indexOf('REPLACE_') === 0) return null;
  if (subject.indexOf('mailto:') !== 0) return null;
  return { publicKey: publicKey, privateKey: privateKey, subject: subject };
}

function pushConfig_() {
  var cfg = vapidConfig_();
  if (!cfg) return { ok: false, error: 'no_vapid' };
  return { ok: true, publicKey: cfg.publicKey, subject: cfg.subject };
}

function getPushSheet_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PUSH_SHEET);
    sh.getRange(1, 1, 1, 5).setValues([['endpoint', 'p256dh', 'auth', 'device', 'updatedAt']]);
  }
  return sh;
}

/** Pure: merge one subscription into the row list. Later call replaces the same endpoint. */
function pushUpsertRows_(rows, sub) {
  var endpoint = String(sub.endpoint || '');
  var next = [];
  var updated = false;
  (rows || []).forEach(function (row) {
    if (String(row[0]) === endpoint) {
      next.push([endpoint, sub.p256dh || '', sub.auth || '', sub.device || '', sub.updatedAt || '']);
      updated = true;
    } else if (row[0]) next.push(row);
  });
  if (!updated) next.push([endpoint, sub.p256dh || '', sub.auth || '', sub.device || '', sub.updatedAt || '']);
  return { rows: next, updated: updated };
}

function pushReadRows_() {
  var sh = getPushSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 5).getValues();
}

function pushWriteRows_(rows) {
  var sh = getPushSheet_();
  var last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 5).clearContent();
  if (!rows.length) return;
  sh.getRange(2, 1, rows.length, 5).setValues(rows);
}

function pushWithLock_(fn) {
  var lock = LockService && LockService.getScriptLock ? LockService.getScriptLock() : null;
  if (lock && lock.tryLock) {
    if (!lock.tryLock(25000)) return { ok: false, error: 'busy' };
    try { return fn(); } finally { lock.releaseLock(); }
  }
  return fn();
}

function pushSubscribe_(body) {
  var sub = (body && body.subscription) || {};
  var endpoint = String(sub.endpoint || '');
  var keys = sub.keys || {};
  if (!/^https:\/\/[^ ]+$/.test(endpoint) || endpoint.length > 2000) return { ok: false, error: 'bad_subscription' };
  var row = {
    endpoint: endpoint,
    p256dh: String(keys.p256dh || '').slice(0, 200),
    auth: String(keys.auth || '').slice(0, 80),
    device: String(body.device || '').slice(0, 60),
    updatedAt: new Date().toISOString()
  };
  return pushWithLock_(function () {
    var merged = pushUpsertRows_(pushReadRows_(), row);
    pushWriteRows_(merged.rows);
    return { ok: true, updated: merged.updated, count: merged.rows.length, registered: true };
  });
}

function pushUnsubscribe_(body) {
  var endpoint = String((body && body.endpoint) || '');
  return pushWithLock_(function () {
    var rows = pushReadRows_().filter(function (row) { return String(row[0]) !== endpoint; });
    pushWriteRows_(rows);
    return { ok: true, count: rows.length };
  });
}

/** Whether this endpoint is on the PushSubs sheet. Does not return other endpoints. */
function pushStatus_(body) {
  var endpoint = String((body && body.endpoint) || '');
  var rows = pushReadRows_();
  var registered = false;
  var count = 0;
  rows.forEach(function (row) {
    if (!row[0]) return;
    count++;
    if (endpoint && String(row[0]) === endpoint) registered = true;
  });
  return { ok: true, registered: registered, count: count };
}

/** Authorization header for one payload-less Web Push POST. Pure aside from the clock. */
function webPushAuthorization_(endpoint, vapid, nowSec) {
  var aud = String(endpoint).match(/^(https:\/\/[^\/]+)/);
  if (!aud || !vapid) return null;
  var exp = (nowSec || Math.floor(Date.now() / 1000)) + 12 * 60 * 60;
  var jwt = es256SignJwt_(vapid.privateKey, { aud: aud[1], exp: exp, sub: vapid.subject });
  return {
    Authorization: 'vapid t=' + jwt + ',k=' + vapid.publicKey,
    TTL: '86400',
    Urgency: 'high'
  };
}

function webPushSendOne_(endpoint, vapid) {
  var headers = webPushAuthorization_(endpoint, vapid);
  if (!headers) return { ok: false, status: 0, detail: 'bad_endpoint' };
  var res = UrlFetchApp.fetch(endpoint, {
    method: 'post',
    // No payload and no Content-Length: UrlFetchApp rejects a manual Content-Length header.
    headers: {
      Authorization: headers.Authorization,
      TTL: headers.TTL,
      Urgency: headers.Urgency
    },
    muteHttpExceptions: true
  });
  var status = res.getResponseCode();
  return { ok: status === 201 || status === 200 || status === 202, status: status };
}

/** Gone for good. 401/403/5xx/timeouts stay on the sheet. */
function webPushGone_(status) {
  return status === 404 || status === 410;
}

function webPushTransient_(status) {
  return status === -1 || status === 0 || status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function webPushSendWithRetry_(endpoint, vapid) {
  var result;
  try { result = webPushSendOne_(endpoint, vapid); }
  catch (err) { result = { ok: false, status: -1, error: String((err && err.message) || err).slice(0, 120) }; }
  if (!result.ok && webPushTransient_(result.status)) {
    try { Utilities.sleep(1000); } catch (e) {}
    try { result = webPushSendOne_(endpoint, vapid); }
    catch (err2) { result = { ok: false, status: -1, error: String((err2 && err2.message) || err2).slice(0, 120) }; }
    result.retried = true;
  }
  return result;
}

function webPushBroadcast_() {
  var vapid = vapidConfig_();
  if (!vapid) return { attempted: 0, ok: 0, remaining: 0, error: 'no_vapid', statuses: [] };
  var rows = pushReadRows_();
  var gone = {};
  var ok = 0;
  var attempted = 0;
  var statuses = [];
  rows.forEach(function (row) {
    var endpoint = String(row[0] || '');
    if (!endpoint) return;
    attempted++;
    var result = webPushSendWithRetry_(endpoint, vapid);
    statuses.push(result.status);
    if (webPushGone_(result.status)) gone[endpoint] = true;
    else if (result.ok) ok++;
  });
  var remaining = attempted;
  var dropped = Object.keys(gone).length;
  if (dropped) {
    pushWithLock_(function () {
      // Re-read so a phone that re-subscribed during the send is not wiped.
      var current = pushReadRows_();
      var keep = current.filter(function (row) { return !gone[String(row[0] || '')]; });
      remaining = keep.filter(function (row) { return row[0]; }).length;
      if (keep.length !== current.length) pushWriteRows_(keep);
      return { ok: true };
    });
  } else {
    remaining = pushReadRows_().filter(function (row) { return row[0]; }).length;
  }
  return { attempted: attempted, ok: ok, remaining: remaining, statuses: statuses };
}

/**
 * Send a reminder. Web Push when at least one phone is subscribed.
 * ntfy still sends unless Script Property NTFY_FALLBACK is "off" AND web push reached a phone.
 */
function reminderDeliver_(message, title) {
  var push = { attempted: 0, ok: 0, remaining: 0, statuses: [] };
  try { push = webPushBroadcast_(); }
  catch (err) { push = { attempted: 0, ok: 0, remaining: 0, statuses: [], error: String((err && err.message) || err).slice(0, 160) }; }
  var fallback = String(PropertiesService.getScriptProperties().getProperty('NTFY_FALLBACK') || '').trim().toLowerCase();
  var ntfy;
  if (push.ok > 0 && fallback === 'off') ntfy = { ok: false, status: 0, skipped: true };
  else ntfy = reminderSendPush_(message, title);
  var via = (push.ok > 0 && ntfy.ok) ? 'webpush+ntfy' : (push.ok > 0 ? 'webpush' : (ntfy.ok ? 'ntfy' : 'none'));
  Logger.log(JSON.stringify({
    deliver: true,
    via: via,
    push: { attempted: push.attempted || 0, ok: push.ok || 0, remaining: push.remaining || 0, error: push.error || '', statuses: push.statuses || [] },
    ntfy: { ok: Boolean(ntfy && ntfy.ok), status: ntfy && ntfy.status, skipped: Boolean(ntfy && ntfy.skipped) }
  }));
  return { ok: push.ok > 0 || ntfy.ok, via: via, push: push, ntfy: ntfy };
}

/** Editor helper: push a test notification to every saved subscription. Does not use ntfy. */
function testWebPush() {
  var res = webPushBroadcast_();
  Logger.log(JSON.stringify(res));
  return res;
}
