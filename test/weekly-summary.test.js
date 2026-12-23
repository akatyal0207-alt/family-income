'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadGas, mockScriptApp } = require('./load-gas');

const BCL = 'BC Liquor \u2022 Daily Shift Hours';

function sandbox(props, fetches) {
  const created = [];
  const removed = [];
  const script = mockScriptApp(created, removed);
  const box = {
    created,
    removed,
    script,
    fetches: fetches || [],
    props: Object.assign({}, props),
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (k) => (box.props[k] == null ? null : box.props[k]),
          setProperty: (k, v) => { box.props[k] = String(v); },
          deleteProperty: (k) => { delete box.props[k]; },
        };
      },
    },
    UrlFetchApp: {
      fetch(url, opts) {
        box.fetches.push({ url, opts });
        return { getResponseCode: () => 200, getContentText: () => 'ok' };
      },
    },
    Logger: { log() {} },
    Utilities: {
      formatDate(date, tz, fmt) {
        // Tests that need a Vancouver calendar date pass it in directly.
        return '2026-12-07';
      },
      getUuid: () => 'uuid',
    },
    LockService: {},
    ContentService: { MimeType: { JSON: 'JSON' }, createTextOutput: (s) => ({ setMimeType() { return s; } }) },
    SpreadsheetApp: {},
  };
  box.ScriptApp = script;
  loadGas(box);
  return box;
}

describe('lastCompleteWeek_', () => {
  it('on Monday Dec 7 2026 returns Mon Nov 30 – Sun Dec 6', () => {
    const box = sandbox({});
    const range = box.lastCompleteWeek_('2026-12-07');
    assert.equal(range.start, '2026-11-30');
    assert.equal(range.end, '2026-12-06');
  });

  it('on Wednesday Dec 9 2026 still returns the same completed week', () => {
    const box = sandbox({});
    const range = box.lastCompleteWeek_('2026-12-09');
    assert.equal(range.start, '2026-11-30');
    assert.equal(range.end, '2026-12-06');
  });
});

describe('weeklySummaryText_', () => {
  it('totals per person, per job, and grand total for last Mon–Sun only', () => {
    const box = sandbox({});
    const state = {
      entries: {
        '2026-12-01__Aditya__Uber': { date: '2026-12-01', member: 'Aditya', stream: 'Uber', amount: 80.5 },
        '2026-12-03__Aditya__Lyft': { date: '2026-12-03', member: 'Aditya', stream: 'Lyft', amount: 40 },
        ['2026-12-02__Neha__' + BCL]: { date: '2026-12-02', member: 'Neha', stream: BCL, amount: 182, hours: 7 },
        '2026-12-04__Namit__Weekly Income': { date: '2026-12-04', member: 'Namit', stream: 'Weekly Income', amount: 100 },
        '2026-11-29__Aditya__Uber': { date: '2026-11-29', member: 'Aditya', stream: 'Uber', amount: 999 },
        '2026-12-08__Aditya__Uber': { date: '2026-12-08', member: 'Aditya', stream: 'Uber', amount: 50 },
        '2026-12-01__Aditya__Uber__gone': { date: '2026-12-01', member: 'Aditya', stream: 'Uber', amount: 10, deleted: true },
      },
    };
    const text = box.weeklySummaryText_(state, '2026-12-07');
    assert.match(text, /Last week \(Mon Nov 30 – Sun Dec 6\)/);
    assert.match(text, /Aditya: \$120\.50/);
    assert.match(text, /• Uber: \$80\.50/);
    assert.match(text, /• Lyft: \$40\.00/);
    assert.match(text, /Neha: \$182\.00/);
    assert.match(text, new RegExp('• ' + BCL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ': \\$182\\.00'));
    assert.match(text, /Namit: \$100\.00/);
    assert.match(text, /Shanaya: \$0\.00/);
    assert.match(text, /S\.K\. Surendra Katyal: \$0\.00/);
    assert.match(text, /Grand total: \$402\.50/);
    assert.doesNotMatch(text, /999/);
    assert.doesNotMatch(text, /\$50\.00/);
  });

  it('reports zeros when nothing was logged', () => {
    const box = sandbox({});
    const text = box.weeklySummaryText_(null, '2026-12-07');
    assert.match(text, /Grand total: \$0\.00/);
    assert.match(text, /Aditya: \$0\.00/);
  });
});

describe('installReminderTriggers', () => {
  it('creates the Monday 8:00 trigger and does not write a topic', () => {
    const box = sandbox({ NTFY_TOPIC: 'real-topic-not-in-repo', SYNC_KEY: 'abc' });
    const msg = box.installReminderTriggers();
    assert.match(msg, /reminderWeekly Monday 08:00/);
    assert.equal(box.props.NTFY_TOPIC, 'real-topic-not-in-repo');
    const weekly = box.created.find((t) => t.handler === 'reminderWeekly');
    assert.ok(weekly);
    assert.equal(weekly.spec.day, 'MONDAY');
    assert.equal(weekly.spec.hour, 8);
    assert.equal(weekly.spec.minute, 0);
    assert.equal(weekly.spec.tz, 'America/Vancouver');
    assert.equal(box.created.length, 7);
    const namit = box.created.find((t) => t.handler === 'reminderNamitWeekly');
    assert.ok(namit);
    assert.equal(namit.spec.day, 'THURSDAY');
    const monthly = box.created.find((t) => t.handler === 'reminderMonthly30th');
    assert.ok(monthly);
    assert.equal(monthly.spec.hour, 9);
    const backup = box.created.find((t) => t.handler === 'backupStateDaily');
    assert.ok(backup);
    assert.equal(backup.spec.hour, 3);
  });

  it('is idempotent: a second run deletes the triggers it would recreate', () => {
    const box = sandbox({ NTFY_TOPIC: 'real-topic-not-in-repo' });
    box.installReminderTriggers();
    box.script._triggers = box.created.map((t) => ({ getHandlerFunction: () => t.handler }));
    const before = box.created.length;
    box.installReminderTriggers();
    assert.equal(box.removed.length, before);
    assert.equal(box.created.length, before * 2);
  });

  it('drops a placeholder topic instead of publishing it', () => {
    const box = sandbox({ NTFY_TOPIC: 'REPLACE_WITH_TOPIC_FROM_SCRIPT_PROPERTY' });
    box.installReminderTriggers();
    assert.equal(box.props.NTFY_TOPIC, undefined);
    const res = box.reminderSendPush_('hi');
    assert.equal(res.ok, false);
    assert.equal(res.detail, 'no_topic');
    assert.equal(box.fetches.length, 0);
  });
});

describe('reminderSendPush_', () => {
  it('posts to the topic from Script Properties and never a hard-coded topic', () => {
    const box = sandbox({ NTFY_TOPIC: 'topic-from-property' });
    const res = box.reminderSendPush_('Week summary', 'Family Income — last week');
    assert.equal(res.ok, true);
    assert.equal(box.fetches.length, 1);
    assert.equal(box.fetches[0].url, 'https://ntfy.sh/topic-from-property');
    assert.equal(box.fetches[0].opts.headers.Title, 'Family Income — last week');
    assert.equal(box.fetches[0].opts.payload, 'Week summary');
  });

  it('retries ntfy once after 2 seconds on HTTP 429 and then succeeds', () => {
    const box = ntfyBox([429, 200]);
    const res = box.reminderSendPush_('hello');
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.deepEqual(box.sleeps, [2000]);
    assert.equal(box.fetches.length, 2);
    assert.match(box.logs.join('\n'), /HTTP 429/);
    assert.match(box.logs.join('\n'), /Web push is the primary path/);
  });

  it('does not retry more than once when ntfy stays rate limited', () => {
    const box = ntfyBox([429, 429]);
    const res = box.reminderSendPush_('hello');
    assert.equal(res.ok, false);
    assert.equal(res.status, 429);
    assert.deepEqual(box.sleeps, [2000]);
    assert.equal(box.fetches.length, 2);
    assert.match(box.logs.join('\n'), /not delivered/);
  });
});

function ntfyBox(statuses) {
  const box = {
    props: { NTFY_TOPIC: 'topic-from-property' },
    fetches: [],
    sleeps: [],
    logs: [],
    PropertiesService: {
      getScriptProperties() {
        return { getProperty: (k) => (box.props[k] == null ? null : box.props[k]) };
      },
    },
    UrlFetchApp: {
      fetch(url, opts) {
        box.fetches.push({ url, opts });
        const status = statuses[box.fetches.length - 1];
        return { getResponseCode: () => status, getContentText: () => '' };
      },
    },
    Utilities: { sleep(ms) { box.sleeps.push(ms); } },
    Logger: { log(m) { box.logs.push(String(m)); } },
    LockService: {},
    ContentService: {},
    SpreadsheetApp: {},
    ScriptApp: {},
  };
  loadGas(box);
  return box;
}
