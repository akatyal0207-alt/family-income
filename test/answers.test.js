'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../lib/family-logic');

const WEEK = { start: '2026-12-07', end: '2026-12-13', label: 'This week' };

function entry(date, member, stream, amount, hours) {
  return { date, member, stream, amount, hours: hours || 0, logged: true };
}

const ENTRIES = [
  entry('2026-12-07', 'Aditya', 'Uber', 80.5, 4),
  entry('2026-12-08', 'Aditya', 'Uber', 20),
  entry('2026-12-08', 'Aditya', 'Lyft', 40, 2),
  entry('2026-12-09', 'Neha', 'BC Liquor \u2022 Daily Shift Hours', 182, 7),
  entry('2026-12-01', 'Aditya', 'Uber', 999),
  entry('2026-12-08', 'Aditya', 'Uber', 10, 0),
];
// The last Uber row is a duplicate date in the array (two records). Totals should add both
// unless the app stores one key. The summarizer adds every record it is given.
ENTRIES[5].deleted = true;

describe('answerQuestion', () => {
  it('answers how much Aditya made this week from local entries', () => {
    const a = logic.answerQuestion(ENTRIES, {
      period: WEEK,
      members: ['Aditya'],
      streams: [],
      weekday: null,
      weekdayCheck: false
    }, '2026-12-09');
    assert.equal(a.total, 140.5);
    assert.equal(a.byMember.Aditya, 140.5);
    assert.equal(a.byStream.Uber, 100.5);
    assert.equal(a.byStream.Lyft, 40);
    assert.equal(a.hours, 6);
    assert.ok(a.records.every((r) => r.member === 'Aditya' && r.date >= '2026-12-07' && r.date <= '2026-12-13'));
    assert.equal(a.records.some((r) => r.amount === 999), false);
  });

  it('answers this month Uber only', () => {
    const a = logic.answerQuestion(ENTRIES, {
      period: { start: '2026-12-01', end: '2026-12-31' },
      members: [],
      streams: ['Uber'],
      weekday: null,
      weekdayCheck: false
    }, '2026-12-09');
    // 80.50 + 20 + 999, deleted 10 excluded
    assert.equal(a.total, 1099.5);
    assert.equal(a.byMember.Aditya, 1099.5);
    assert.equal(a.byStream.Lyft, undefined);
  });

  it('flags missing Thursdays for Namit', () => {
    const rows = [
      entry('2026-12-03', 'Namit', 'Weekly Income', 100),
      entry('2026-12-10', 'Namit', 'Weekly Income', 0)
    ];
    const a = logic.answerQuestion(rows, {
      period: { start: '2026-12-01', end: '2026-12-31' },
      members: ['Namit'],
      streams: [],
      weekday: 4,
      weekdayCheck: true
    }, '2026-12-09');
    assert.ok(a.check);
    assert.equal(a.check.weekday, 4);
    const logged = a.check.rows.filter((r) => r.status === 'logged').map((r) => r.day);
    const missing = a.check.missing.map((r) => r.day);
    assert.deepEqual(logged, ['2026-12-03']);
    assert.ok(missing.indexOf('2026-12-10') === -1);
    assert.ok(missing.indexOf('2026-12-17') === -1);
    assert.ok(a.check.rows.some((r) => r.day === '2026-12-03'));
  });
});
