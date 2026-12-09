'use strict';

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

let window;

before(() => {
  let html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  html = html.replace('<script src="https://cdn.tailwindcss.com"></script>', '<script>window.tailwind = {};</script>');
  html = html.replace(/<link href="https:\/\/fonts[^"]+" rel="stylesheet">/, '');
  const dom = new JSDOM(html, {
    url: 'https://akatyal0207-alt.github.io/family-income/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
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
});
