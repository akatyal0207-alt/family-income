'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const logic = require('../lib/family-logic');
const { loadGas, mockScriptApp } = require('./load-gas');

function sheetBook(initialRows) {
  let rows = (initialRows || []).map((r) => r.slice());
  const sheet = {
    getLastRow() { return rows.length + 1; },
    getRange(start, col, numRows, numCols) {
      return {
        getValues() {
          return rows.slice(start - 2, start - 2 + numRows).map((r) => r.slice(0, numCols));
        },
        setValues(vals) {
          const next = rows.slice();
          vals.forEach((row, i) => { next[start - 2 + i] = row.slice(); });
          rows = next.filter((r) => r && r[0]);
        },
        clearContent() {
          if (start >= 2) rows = rows.slice(0, Math.max(0, start - 2));
        },
        setNumberFormat() { return this; },
      };
    },
  };
  return {
    rows: () => rows.map((r) => r.slice()),
    SpreadsheetApp: {
      getActiveSpreadsheet() {
        return {
          getSheetByName(name) { return name === 'PushSubs' ? sheet : null; },
          insertSheet() { return sheet; },
        };
      },
    },
  };
}

function gasBox(opts) {
  opts = opts || {};
  const book = sheetBook(opts.rows || []);
  const fetches = [];
  const sleeps = [];
  const logs = [];
  const created = [];
  const removed = [];
  const props = Object.assign({
    VAPID_PUBLIC_KEY: 'public-key',
    VAPID_PRIVATE_KEY: 'private-key',
    VAPID_SUBJECT: 'mailto:family@example.com',
    NTFY_TOPIC: 'topic-from-property',
  }, opts.props || {});
  const statuses = (opts.statuses || [201]).slice();
  const box = {
    fetches,
    sleeps,
    logs,
    created,
    props,
    book,
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (k) => (props[k] == null ? null : props[k]),
          setProperty(k, v) { props[k] = String(v); },
          deleteProperty(k) { delete props[k]; },
        };
      },
    },
    UrlFetchApp: {
      fetch(url, fetchOpts) {
        fetches.push({ url, opts: fetchOpts });
        const status = statuses.length ? statuses.shift() : 201;
        if (status === 'throw') throw new Error('timeout');
        return { getResponseCode: () => status, getContentText: () => '' };
      },
    },
    Logger: { log(m) { logs.push(String(m)); } },
    Utilities: {
      sleep(ms) { sleeps.push(ms); },
      formatDate() { return opts.today || '2026-12-23'; },
    },
    LockService: {},
    ContentService: {},
    SpreadsheetApp: book.SpreadsheetApp,
    ScriptApp: mockScriptApp(created, removed),
  };
  loadGas(box, ['Es256.gs', 'Code.gs']);
  box.webPushAuthorization_ = () => ({ Authorization: 'vapid t=x,k=y', TTL: '86400', Urgency: 'high' });
  return box;
}

describe('push auto-register helpers', () => {
  it('registers only when permission is already granted, sync is connected, and the phone is not opted out', () => {
    assert.equal(logic.pushShouldAutoRegister({
      supported: true, syncConnected: true, optedOut: false, permission: 'granted',
    }), true);
    assert.equal(logic.pushShouldAutoRegister({
      supported: true, syncConnected: true, optedOut: false, permission: 'default',
    }), false);
    assert.equal(logic.pushShouldAutoRegister({
      supported: true, syncConnected: true, optedOut: true, permission: 'granted',
    }), false);
    assert.equal(logic.pushShouldAutoRegister({
      supported: true, syncConnected: false, optedOut: false, permission: 'granted',
    }), false);
  });

  it('says clearly when this phone is not registered on the server', () => {
    const text = logic.pushStatusText({
      supported: true, syncConnected: true, permission: 'granted',
      optedOut: false, hasBrowserSub: true, serverRegistered: false,
    });
    assert.match(text, /not registered on the server/);
  });
});

describe('web push reliability', () => {
  it('uses Urgency high', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
    assert.match(src, /Urgency: 'high'/);
    assert.equal(src.includes("Urgency: 'normal'"), false);
  });

  it('drops a subscription only on 404 or 410', () => {
    const b = gasBox();
    assert.equal(b.webPushGone_(404), true);
    assert.equal(b.webPushGone_(410), true);
    assert.equal(b.webPushGone_(403), false);
    assert.equal(b.webPushGone_(500), false);
    assert.equal(b.webPushGone_(-1), false);
    assert.equal(b.webPushTransient_(503), true);
    assert.equal(b.webPushTransient_(429), true);
    assert.equal(b.webPushTransient_(410), false);
  });

  it('retries a transient failure and keeps the row', () => {
    const b = gasBox({
      rows: [['https://push.example/a', 'p', 'a', 'Android-1', 't1']],
      statuses: [503, 201],
    });
    const res = b.webPushBroadcast_();
    assert.equal(res.attempted, 1);
    assert.equal(res.ok, 1);
    assert.equal(res.remaining, 1);
    assert.deepEqual(b.sleeps, [1000]);
    assert.equal(b.book.rows().length, 1);
  });

  it('deletes a row only after a definitive 410, and keeps a 403', () => {
    const gone = gasBox({
      rows: [
        ['https://push.example/gone', 'p', 'a', 'Android-1', 't1'],
        ['https://push.example/keep', 'p', 'a', 'Android-2', 't2'],
      ],
      statuses: [410, 201],
    });
    const goneRes = gone.webPushBroadcast_();
    assert.equal(goneRes.ok, 1);
    assert.equal(goneRes.remaining, 1);
    assert.equal(gone.book.rows().length, 1);
    assert.equal(gone.book.rows()[0][0], 'https://push.example/keep');

    const denied = gasBox({
      rows: [['https://push.example/a', 'p', 'a', 'Android-1', 't1']],
      statuses: [403],
    });
    const deniedRes = denied.webPushBroadcast_();
    assert.equal(deniedRes.ok, 0);
    assert.equal(deniedRes.remaining, 1);
    assert.equal(denied.book.rows().length, 1);
  });

  it('logs web push counts on reminder delivery and never logs the endpoint', () => {
    const b = gasBox({
      rows: [['https://push.example/secret-endpoint', 'p', 'a', 'Android-1', 't1']],
      statuses: [201],
      props: { NTFY_FALLBACK: 'off' },
    });
    const res = b.reminderDeliver_('No entries yet', 'Family Income');
    assert.equal(res.via, 'webpush');
    assert.equal(res.push.attempted, 1);
    assert.equal(res.push.ok, 1);
    const logged = b.logs.join('\n');
    assert.match(logged, /"attempted":1/);
    assert.equal(logged.includes('secret-endpoint'), false);
    assert.equal(logged.includes('topic-from-property'), false);
  });
});

describe('payday reminder rules', () => {
  it('treats the 30th and the last day of February as monthly payday', () => {
    const b = gasBox();
    assert.equal(b.reminderIsMonthlyPayday_('2026-12-30'), true);
    assert.equal(b.reminderIsMonthlyPayday_('2026-12-29'), false);
    assert.equal(b.reminderIsMonthlyPayday_('2026-02-28'), true);
    assert.equal(b.reminderIsMonthlyPayday_('2024-02-29'), true);
    assert.equal(b.reminderIsMonthlyPayday_('2024-02-28'), false);
  });

  it('finds Namit Thursday income and missing monthly streams', () => {
    const b = gasBox();
    const state = {
      entries: {
        '2026-12-24__Namit__Weekly Income': { date: '2026-12-24', member: 'Namit', stream: 'Weekly Income', amount: 150 },
        '2026-12-30__Neha__Monthly Salary': { date: '2026-12-30', member: 'Neha', stream: 'Monthly Salary', amount: 1 },
      },
    };
    assert.equal(b.reminderHasStream_(state, '2026-12-24', 'Namit', 'Weekly Income'), true);
    assert.equal(b.reminderMissingMonthly_(state, '2026-12-30').join('|'), 'Shanaya Child Care Benefit|S.K. Monthly Income');
  });
});

describe('service worker push recovery', () => {
  it('bumps the cache and handles pushsubscriptionchange without prompting', () => {
    const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    assert.match(sw, /family-income-v-20261223a/);
    assert.match(sw, /pushsubscriptionchange/);
    assert.match(sw, /pushManager\.subscribe/);
    assert.equal(sw.includes('requestPermission'), false);
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(html, /pushEnsureRegistered/);
    assert.match(html, /visibilitychange/);
    const enableFn = html.slice(html.indexOf('async function pushEnable'), html.indexOf('async function pushDisable'));
    assert.match(enableFn, /Notification\.requestPermission/);
    const ensureFn = html.slice(html.indexOf('async function pushEnsureRegistered'), html.indexOf('async function pushEnable'));
    assert.equal(ensureFn.includes('requestPermission'), false);
  });
});
