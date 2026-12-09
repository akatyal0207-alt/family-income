'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../lib/family-logic');

const entries = [
  { date: '2026-11-20', member: 'Aditya', stream: 'Uber', amount: 100 },
  { date: '2026-12-02', member: 'Aditya', stream: 'Lyft', amount: 40 },
  { date: '2026-12-03', member: 'Neha', stream: 'Uber', amount: 10 },
  { date: '2025-12-01', member: 'Aditya', stream: 'Uber', amount: 5 },
  { date: '2026-12-04', member: 'Namit', stream: 'Weekly Income', amount: 20, deleted: true },
];

describe('charts', () => {
  it('builds a 12-month trend ending this month', () => {
    const rows = logic.monthlyTrend(entries, '2026-12-09', 12);
    assert.equal(rows.length, 12);
    assert.equal(rows[0].key, '2026-01');
    assert.equal(rows[11].key, '2026-12');
    assert.equal(rows[10].total, 100);
    assert.equal(rows[11].total, 50);
    const svg = logic.columnChartSvg(rows, { title: 'Monthly income trend' });
    assert.match(svg, /<rect /);
    assert.doesNotMatch(svg, /<script/i);
    assert.match(svg, /xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  });

  it('breaks a month down by job and by person', () => {
    const jobs = logic.groupTotals(entries, 'stream', '2026-12-01', '2026-12-31');
    const people = logic.groupTotals(entries, 'member', '2026-12-01', '2026-12-31');
    assert.equal(jobs[0].label, 'Lyft');
    assert.equal(jobs[0].total, 40);
    assert.equal(jobs.find((j) => j.label === 'Uber').total, 10);
    assert.equal(people.find((p) => p.label === 'Neha').total, 10);
    assert.equal(people.find((p) => p.label === 'Namit'), undefined);
    const svg = logic.barChartSvg(jobs, { title: 'By job' });
    assert.match(svg, /Lyft/);
    assert.doesNotMatch(svg, /cdn|unpkg|jsdelivr|chart\.js/i);
  });

  it('escapes labels so a stream name cannot inject markup', () => {
    const svg = logic.barChartSvg([{ label: '<img src=x>', total: 1 }], { title: 't' });
    assert.match(svg, /&lt;img src=x&gt;/);
    assert.doesNotMatch(svg, /<img/);
  });
});
