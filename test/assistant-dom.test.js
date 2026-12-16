'use strict';

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

let window;

before(() => {
  let html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const logic = fs.readFileSync(path.join(__dirname, '..', 'lib', 'family-logic.js'), 'utf8');
  html = html.replace('<script src="https://cdn.tailwindcss.com"></script>', '<script>window.tailwind = {};</script>');
  html = html.replace(/<link href="https:\/\/fonts[^"]+" rel="stylesheet">/, '');
  const dom = new JSDOM(html, {
    url: 'https://akatyal0207-alt.github.io/family-income/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) { window.eval(logic); }
  });
  window = dom.window;
});

describe('in-app questions', () => {
  it('treats English and Hinglish totals as questions, not new entries', () => {
    const fa = window.FamilyAssistant;
    assert.equal(fa.isQuestion('how much did Aditya make this week?'), true);
    assert.equal(fa.isQuestion('Is mahine Uber se kitna bana?'), true);
    assert.equal(fa.isQuestion('Aaj Aditya ke 7 hours BC Liquor aur $100 Uber'), false);
  });

  it('parses how much Aditya made this week against local state', () => {
    const fa = window.FamilyAssistant;
    const { q, a } = fa.answer('how much did Aditya make this week?');
    assert.equal(Array.from(q.members).join(','), 'Aditya');
    assert.equal(q.streams.length, 0);
    assert.match(q.period.label, /This week/);
    assert.equal(q.period.start <= q.period.end, true);
    assert.equal(typeof a.total, 'number');
    assert.ok(Array.from(a.records).every((r) => r.member === 'Aditya'));
  });

  it('parses Is mahine Uber se kitna bana as this month, Uber only', () => {
    const fa = window.FamilyAssistant;
    const { q, a } = fa.answer('Is mahine Uber se kitna bana?');
    assert.equal(Array.from(q.members).length, 0);
    assert.equal(Array.from(q.streams).join(','), 'Uber');
    assert.match(q.period.label, /This month/);
    assert.ok(a.records.every((r) => r.stream === 'Uber'));
    const uberOnly = a.records.reduce((s, r) => s + r.amount, 0);
    assert.equal(Math.round(uberOnly * 100), Math.round(a.total * 100));
  });

  it('sync merge keeps vehicle costs when the other device has none', () => {
    const day = { tesla: { kwh: 12, cost: 1.8 }, camry: { liters: 20, cost: 35 } };
    const local = {
      entries: {},
      vehicles: { '2026-12-09': day },
      vehiclesUpdatedAt: 5,
      rates: { Aditya: 25, Neha: 24.5 },
      bclRateMigrationV: 1,
      completedDates: {},
    };
    const remote = { entries: {}, rates: { Aditya: 25, Neha: 24.5 }, bclRateMigrationV: 1, completedDates: {} };
    const merged = window.FamilySync.merge(local, null, remote);
    assert.equal(merged.state.vehicles['2026-12-09'].tesla.kwh, 12);
    assert.equal(merged.state.vehicles['2026-12-09'].camry.liters, 20);
    assert.equal(merged.state.vehicles['2026-12-09'].camry.cost, 35);
  });

  it('migrates saved BC Liquor defaults once and leaves entry rates alone', () => {
    const entry = { member: 'Neha', stream: 'BC Liquor • Daily Shift Hours', rate: 26, amount: 182, hours: 7 };
    const merged = window.FamilySync.merge({
      entries: { k: entry },
      rates: { Aditya: 26, Neha: 30, Shanaya: 26 },
      completedDates: {}
    }, null, {
      entries: {},
      rates: { Aditya: 28, Neha: 26 },
      completedDates: {}
    });
    assert.equal(merged.state.rates.Neha, 24.5);
    assert.equal(merged.state.rates.Aditya, 28);
    assert.equal(merged.state.rates.Shanaya, 25);
    assert.equal(merged.state.bclRateMigrationV, 1);
    assert.equal(merged.state.entries.k.rate, 26);
    assert.equal(merged.state.entries.k.amount, 182);

    const kept = window.FamilySync.merge({
      entries: {},
      rates: { Aditya: 26, Neha: 27 },
      bclRateMigrationV: 1,
      ratesUpdatedAt: 10,
      completedDates: {}
    }, null, {
      entries: {},
      rates: { Aditya: 25, Neha: 24.5 },
      bclRateMigrationV: 1,
      ratesUpdatedAt: 5,
      completedDates: {}
    });
    assert.equal(kept.state.rates.Neha, 27);
    assert.equal(kept.state.rates.Aditya, 26);

    const oldPhone = window.FamilySync.merge({
      entries: {},
      rates: { Aditya: 25, Neha: 24.5 },
      bclRateMigrationV: 1,
      ratesUpdatedAt: 5,
      completedDates: {}
    }, null, {
      entries: {},
      rates: { Aditya: 26, Neha: 22 },
      ratesUpdatedAt: 50,
      completedDates: {}
    });
    assert.equal(oldPhone.state.rates.Neha, 24.5);
    assert.equal(oldPhone.state.rates.Aditya, 25);
  });
});
