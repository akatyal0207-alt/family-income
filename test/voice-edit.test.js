'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./load-gas');
const logic = require('../lib/family-logic');

const BCL = logic.BCL_SHIFT;
const BW = logic.BCL_BW;

function gas() {
  const box = {
    props: {},
    PropertiesService: { getScriptProperties() { return { getProperty: () => null, setProperty() {}, deleteProperty() {} }; } },
    Logger: { log() {} },
    Utilities: {},
    UrlFetchApp: {},
    LockService: {},
    ContentService: {},
    SpreadsheetApp: {},
    ScriptApp: {},
  };
  loadGas(box);
  return box;
}

function ctx(extra) {
  const entries = {};
  entries['2026-12-08__Neha__' + BCL] = {
    date: '2026-12-08', member: 'Neha', stream: BCL, amount: 171.5, hours: 7, rate: 24.5, isHourly: true
  };
  entries['2026-12-09__Aditya__Uber'] = {
    date: '2026-12-09', member: 'Aditya', stream: 'Uber', amount: 174.04
  };
  entries['2026-12-08__Aditya__Lyft'] = {
    date: '2026-12-08', member: 'Aditya', stream: 'Lyft', amount: 40, hours: 2
  };
  return Object.assign({
    todayISO: '2026-12-09',
    selectedISO: '2026-12-09',
    rates: { Aditya: 25, Neha: 24.5 },
    entries
  }, extra);
}

describe('parseMutation', () => {
  it('parses delete Neha BC Liquor yesterday', () => {
    const r = logic.parseMutation("delete Neha's BC Liquor yesterday", ctx());
    assert.equal(r.mutate, 'delete');
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].op, 'delete');
    assert.equal(r.items[0].member, 'Neha');
    assert.equal(r.items[0].stream, BCL);
    assert.equal(r.items[0].date, '2026-12-08');
    assert.equal(r.items[0].previous.amount, 171.5);
    assert.equal(r.errors.length, 0);
  });

  it('parses change Aditya Uber to 80 on the open day', () => {
    const r = logic.parseMutation('change Aditya Uber to 80', ctx());
    assert.equal(r.mutate, 'update');
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].op, 'update');
    assert.equal(r.items[0].stream, 'Uber');
    assert.equal(r.items[0].amount, 80);
    assert.equal(r.items[0].previous.amount, 174.04);
    assert.equal(r.items[0].date, '2026-12-09');
  });

  it('understands "to eighty" and a BC Liquor hours change', () => {
    const words = logic.parseMutation('change Aditya Uber to eighty', ctx());
    assert.equal(words.items[0].amount, 80);
    const hours = logic.parseMutation('change Neha BC Liquor yesterday to 5 hours', ctx());
    assert.equal(hours.items.length, 1);
    assert.equal(hours.items[0].hours, 5);
    assert.equal(hours.items[0].rate, 24.5);
    assert.equal(hours.items[0].amount, 122.5);
    assert.equal(hours.items[0].isHourly, true);
    assert.equal(hours.items[0].date, '2026-12-08');
  });

  it('does not invent a change when nothing is saved', () => {
    const r = logic.parseMutation('change Aditya Uber yesterday to 80', ctx());
    assert.equal(r.items.length, 0);
    assert.ok(r.errors.length > 0);
  });

  it('leaves ordinary logs and questions alone', () => {
    assert.equal(logic.parseMutation('Aaj Aditya ke 7 hours BC Liquor aur $100 Uber', ctx()), null);
    assert.equal(logic.parseMutation('how much did Aditya make this week?', ctx()), null);
    assert.equal(logic.parseMutation('Is mahine Uber se kitna bana?', ctx()), null);
  });

  it('refuses to delete a day with no matching entry', () => {
    const r = logic.parseMutation('delete Shanaya child care yesterday', ctx());
    assert.equal(r.items.length, 0);
    assert.match(r.errors[0], /No saved Shanaya/);
  });
});

describe('voiceSanitize_ ops', () => {
  it('keeps a plain log entry when the model sends no ops', () => {
    const box = gas();
    const clean = box.voiceSanitize_({
      transcript: 'uber 50',
      entries: [{ member: 'Aditya', stream: 'Uber', hours: null, amount: 50, date: '2026-12-09' }],
      notes: ''
    }, '2026-12-09');
    assert.equal(clean.entries.length, 1);
    assert.equal(clean.entries[0].amount, 50);
    assert.equal(clean.ops.length, 0);
    assert.equal(clean.intent, 'log');
  });

  it('turns a generic BC Liquor delete into shift and bi-weekly ops and does not log it', () => {
    const box = gas();
    const clean = box.voiceSanitize_({
      transcript: "delete Neha's BC Liquor yesterday",
      intent: 'delete',
      entries: [{ member: 'Neha', stream: BCL, hours: 7, amount: null, date: '2026-12-08' }],
      ops: [{ op: 'delete', member: 'Neha', stream: 'BC Liquor', hours: null, amount: null, date: '2026-12-08' }],
      notes: ''
    }, '2026-12-09');
    assert.equal(clean.entries.length, 0);
    assert.deepEqual(Array.from(clean.ops).map((o) => o.stream).sort(), [BCL, BW].sort());
    assert.ok(clean.ops.every((o) => o.op === 'delete' && o.amount === null && o.date === '2026-12-08'));
  });

  it('accepts change Aditya Uber to 80 as an update op', () => {
    const box = gas();
    const clean = box.voiceSanitize_({
      transcript: 'change Aditya Uber to 80',
      intent: 'update',
      entries: [],
      ops: [{ op: 'update', member: 'Aditya', stream: 'Uber', hours: null, amount: 80, date: '2026-12-09' }],
      notes: ''
    }, '2026-12-09');
    assert.equal(clean.ops.length, 1);
    assert.equal(clean.ops[0].op, 'update');
    assert.equal(clean.ops[0].amount, 80);
    assert.equal(clean.ops[0].stream, 'Uber');
  });

  it('tells the model about delete, change, and questions', () => {
    const box = gas();
    const prompt = box.voiceBuildSystemPrompt_('2026-12-09', '2026-12-09');
    assert.match(prompt, /change Aditya Uber to 80/);
    assert.match(prompt, /delete Neha's BC Liquor yesterday/);
    assert.match(prompt, /how much did Aditya make this week/);
    assert.match(prompt, /Aditya \$25\.00\/hr/);
    assert.match(prompt, /Neha \$24\.50\/hr/);
    assert.doesNotMatch(prompt, /Neha \$26/);
    assert.doesNotMatch(prompt, /Neha \$25/);
    const schema = box.voiceResponseSchema_();
    assert.ok(schema.properties.ops);
    assert.ok(schema.properties.intent);
    assert.ok(schema.required.indexOf('entries') !== -1);
  });
});
