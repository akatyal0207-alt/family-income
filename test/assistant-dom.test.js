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
  it('does not auto-prompt for notification permission', () => {
    assert.equal(window.FamilyPush.shouldAutoRegister({
      supported: true, syncConnected: true, optedOut: false, permission: 'default',
    }), false);
    assert.equal(window.FamilyPush.shouldAutoRegister({
      supported: true, syncConnected: true, optedOut: false, permission: 'granted',
    }), true);
    assert.match(window.FamilyPush.statusText({
      supported: true, syncConnected: true, permission: 'granted',
      optedOut: false, hasBrowserSub: true, serverRegistered: false,
    }), /not registered on the server/);
  });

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
    const entry = { member: 'Neha', stream: 'BC Liquor • Daily Shift Hours', rate: 24.5, amount: 171.5, hours: 7 };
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
    assert.equal(merged.state.bclRateMigrationV, 2);
    assert.equal(merged.state.entries.k.rate, 24.5);
    assert.equal(merged.state.entries.k.amount, 171.5);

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

    const savedTwentyFive = window.FamilySync.merge({
      entries: {},
      rates: { Aditya: 25, Neha: 25 },
      bclRateMigrationV: 1,
      ratesUpdatedAt: 20,
      completedDates: {}
    }, null, {
      entries: {},
      rates: { Aditya: 25, Neha: 24.5 },
      bclRateMigrationV: 2,
      ratesUpdatedAt: 5,
      completedDates: {}
    });
    assert.equal(savedTwentyFive.state.rates.Neha, 24.5);
    assert.equal(savedTwentyFive.state.bclRateMigrationV, 2);
  });

  it('startup import fills a missing shift and does not touch one already saved', () => {
    const BCL = 'BC Liquor • Daily Shift Hours';
    const nehaKey = '2026-11-16__Neha__' + BCL;
    const adityaKey = '2026-11-16__Aditya__' + BCL;
    const savedAt = '2026-12-01T08:00:00.000Z';
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')
      .replace('<script src="https://cdn.tailwindcss.com"></script>', '<script>window.tailwind = {};</script>')
      .replace(/<link href="https:\/\/fonts[^"]+" rel="stylesheet">/, '');
    const logic = fs.readFileSync(path.join(__dirname, '..', 'lib', 'family-logic.js'), 'utf8');
    const dom = new JSDOM(html, {
      url: 'https://akatyal0207-alt.github.io/family-income/',
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(win) {
        win.eval(logic);
        win.localStorage.setItem('family_income_tracker_v5', JSON.stringify({
          rates: { Aditya: 25, Neha: 24.5 },
          bclRateMigrationV: 1,
          entries: {
            [nehaKey]: {
              key: nehaKey, date: '2026-11-16', member: 'Neha', stream: BCL,
              amount: 200, hours: 8, rate: 24.5, isHourly: true, logged: true,
              note: 'edited later', updatedAt: savedAt
            },
            [adityaKey]: {
              key: adityaKey, date: '2026-11-16', member: 'Aditya', stream: BCL,
              amount: 175, hours: 7, rate: 25, isHourly: true, logged: true,
              note: '7 hrs @ $25.00/hr', updatedAt: savedAt
            }
          },
          completedDates: {}
        }));
      }
    });
    const stored = JSON.parse(dom.window.localStorage.getItem('family_income_tracker_v5'));
    assert.equal(stored.entries[nehaKey].amount, 200);
    assert.equal(stored.entries[nehaKey].hours, 8);
    assert.equal(stored.entries[nehaKey].note, 'edited later');
    assert.equal(stored.entries[nehaKey].updatedAt, savedAt);
    assert.equal(stored.entries[adityaKey].amount, 175);
    assert.equal(stored.entries[adityaKey].rate, 25);
    assert.equal(stored.entries[adityaKey].updatedAt, savedAt);
    const filledKey = '2026-11-01__Neha__' + BCL;
    assert.equal(stored.entries[filledKey].amount, 171.5);
    assert.equal(stored.entries[filledKey].rate, 24.5);
    assert.equal(stored.entries[filledKey].note, '7 hrs @ $24.50/hr');
    assert.equal(stored.entries[filledKey].key, filledKey);
  });

  it('a newer imported copy does not replace a saved shift during sync', () => {
    const BCL = 'BC Liquor • Daily Shift Hours';
    const key = '2026-11-01__Neha__' + BCL;
    const saved = {
      key, date: '2026-11-01', member: 'Neha', stream: BCL,
      amount: 196, hours: 8, rate: 24.5, isHourly: true, logged: true,
      note: 'edited on the phone', updatedAt: '2026-12-10T15:00:00.000Z'
    };
    const imported = {
      key, date: '2026-11-01', member: 'Neha', stream: BCL,
      amount: 171.5, hours: 7, rate: 24.5, isHourly: true, logged: true,
      note: '7 hrs @ $24.50/hr', updatedAt: '2026-12-16T20:00:00.000Z'
    };
    const merged = window.FamilySync.merge({
      entries: { [key]: imported },
      rates: { Aditya: 25, Neha: 24.5 },
      bclRateMigrationV: 1,
      completedDates: {}
    }, null, {
      entries: { [key]: saved },
      rates: { Aditya: 25, Neha: 24.5 },
      bclRateMigrationV: 1,
      completedDates: {}
    });
    assert.equal(merged.state.entries[key].amount, 196);
    assert.equal(merged.state.entries[key].hours, 8);
    assert.equal(merged.state.entries[key].note, 'edited on the phone');
    assert.equal(merged.state.entries[key].updatedAt, '2026-12-10T15:00:00.000Z');
    assert.equal(merged.state.entries[key].key, key);
  });
});
