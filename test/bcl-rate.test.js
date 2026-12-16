'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const logic = require('../lib/family-logic');
const { loadGas } = require('./load-gas');

describe('BC Liquor default rates', () => {
  it('is a different number for Neha and Aditya, and $25 for anyone else', () => {
    assert.equal(logic.bclDefaultRate('Neha'), 24.5);
    assert.equal(logic.bclDefaultRate('Aditya'), 25);
    assert.equal(logic.bclDefaultRate('Namit'), 25);
    assert.equal(logic.BCL_DEFAULT_RATES.Neha, 24.5);
    assert.equal(logic.BCL_DEFAULT_RATES.Aditya, 25);
    assert.notEqual(logic.BCL_DEFAULT_RATES.Neha, logic.BCL_DEFAULT_RATES.Aditya);
  });

  it('sets Neha to 24.5 from any saved default, and Aditya only when the saved default is exactly 26', () => {
    const once = logic.migrateBclDefaultRates({ Aditya: 26, Neha: 28, Shanaya: 26, Namit: 22 }, 0);
    assert.equal(once.version, 2);
    assert.equal(once.changed, true);
    assert.equal(once.rates.Neha, 24.5);
    assert.equal(once.rates.Aditya, 25);
    assert.equal(once.rates.Shanaya, 25);
    assert.equal(once.rates.Namit, 22);

    const customAditya = logic.migrateBclDefaultRates({ Aditya: 27.5, Neha: 26 }, 0);
    assert.equal(customAditya.rates.Aditya, 27.5);
    assert.equal(customAditya.rates.Neha, 24.5);

    const saved25 = logic.migrateBclDefaultRates({ Aditya: 25, Neha: 25 }, 1);
    assert.equal(saved25.version, 2);
    assert.equal(saved25.changed, true);
    assert.equal(saved25.rates.Neha, 24.5);
    assert.equal(saved25.rates.Aditya, 25);

    const saved26 = logic.migrateBclDefaultRates({ Aditya: 27, Neha: 26 }, 1);
    assert.equal(saved26.rates.Neha, 24.5);
    assert.equal(saved26.rates.Aditya, 27);

    const customNeha = logic.migrateBclDefaultRates({ Aditya: 26, Neha: 30 }, 1);
    assert.equal(customNeha.version, 2);
    assert.equal(customNeha.rates.Aditya, 26);
    assert.equal(customNeha.rates.Neha, 30);

    const done = logic.migrateBclDefaultRates({ Aditya: 25, Neha: 30 }, 2);
    assert.equal(done.changed, false);
    assert.equal(done.rates.Neha, 30);
  });

  it('uses the rate saved on an entry, and Neha\'s 24.50 default only when the entry has none', () => {
    const BCL = logic.BCL_SHIFT;
    const key = '2026-12-08__Neha__' + BCL;
    const manual = {
      todayISO: '2026-12-09',
      selectedISO: '2026-12-09',
      rates: { Aditya: 25, Neha: 24.5 },
      entries: { [key]: { date: '2026-12-08', member: 'Neha', stream: BCL, amount: 196, hours: 7, rate: 28, isHourly: true } }
    };
    const kept = logic.parseMutation('change Neha BC Liquor yesterday to 5 hours', manual);
    assert.equal(kept.items[0].rate, 28);
    assert.equal(kept.items[0].amount, 140);

    const bare = {
      todayISO: '2026-12-09',
      selectedISO: '2026-12-09',
      rates: {},
      entries: { [key]: { date: '2026-12-08', member: 'Neha', stream: BCL, amount: 171.5, hours: 7, isHourly: true } }
    };
    const filled = logic.parseMutation('change Neha BC Liquor yesterday to 5 hours', bare);
    assert.equal(filled.items[0].rate, 24.5);
    assert.equal(filled.items[0].amount, 122.5);
  });

  it('tells the voice parser Neha is $24.50 and Aditya is $25.00', () => {
    const box = {
      props: {},
      PropertiesService: { getScriptProperties() { return { getProperty: () => null, setProperty() {}, deleteProperty() {} }; } },
      Logger: { log() {} }, Utilities: {}, UrlFetchApp: {}, LockService: {}, ContentService: {}, SpreadsheetApp: {}, ScriptApp: {}
    };
    loadGas(box);
    const prompt = box.voiceBuildSystemPrompt_('2026-12-09', '2026-12-09');
    assert.equal(box.VOICE_DEFAULT_RATES.Neha, 24.5);
    assert.equal(box.VOICE_DEFAULT_RATES.Aditya, 25);
    assert.equal(box.VOICE_DEFAULT_RATE_OTHER, 25);
    assert.match(prompt, /Aditya \$25\.00\/hr, Neha \$24\.50\/hr, anyone else \$25\.00\/hr/);
    assert.doesNotMatch(prompt, /Neha \$26/);
    assert.doesNotMatch(prompt, /Neha \$25/);
    const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
    assert.match(src, /bclRateMigrationV/);
    assert.doesNotMatch(src, /VOICE_DEFAULT_RATE = 26/);
  });
});
