'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../lib/family-logic');
const { loadGas } = require('./load-gas');

describe('ride hours and fuel', () => {
  it('computes dollars per hour only when both are present', () => {
    assert.equal(logic.perHour(80, 4), 20);
    assert.equal(logic.perHour(80, 0), null);
    assert.equal(logic.perHour(0, 4), null);
  });

  it('nets income after Tesla electricity and Camry gas', () => {
    const vehicles = {
      '2026-12-08': { tesla: { kwh: 10, cost: 1.5 }, camry: { liters: 0, cost: 0 } },
      '2026-12-09': { tesla: { kwh: 5, cost: 0.8 }, camry: { liters: 22, cost: 35.25 } },
      '2026-12-10': { tesla: { kwh: 99, cost: 99 }, camry: { liters: 1, cost: 1 } },
    };
    const fuel = logic.fuelInRange(vehicles, '2026-12-08', '2026-12-09');
    assert.equal(fuel.teslaKwh, 15);
    assert.equal(fuel.teslaCost, 2.3);
    assert.equal(fuel.camryLiters, 22);
    assert.equal(fuel.camryCost, 35.25);
    assert.equal(fuel.fuel, 37.55);
    assert.equal(logic.netAfterFuel(200, fuel.fuel), 162.45);
  });
});

describe('preserveOmittedKeys_', () => {
  it('keeps vehicles and goals an older app did not send', () => {
    const box = {
      PropertiesService: { getScriptProperties() { return { getProperty: () => null }; } },
      Logger: { log() {} }, Utilities: {}, UrlFetchApp: {}, LockService: {}, ContentService: {}, SpreadsheetApp: {}, ScriptApp: {},
    };
    loadGas(box);
    const incoming = { entries: { a: 1 }, rates: { Aditya: 26 } };
    const previous = { entries: {}, vehicles: { '2026-12-09': { tesla: { kwh: 1, cost: 0.2 } } }, goals: { monthly: 8000 } };
    box.preserveOmittedKeys_(incoming, previous, ['vehicles', 'vehiclesUpdatedAt', 'goals', 'goalsUpdatedAt']);
    assert.equal(incoming.vehicles['2026-12-09'].tesla.kwh, 1);
    assert.equal(incoming.goals.monthly, 8000);
    incoming.vehicles = {};
    box.preserveOmittedKeys_(incoming, previous, ['vehicles']);
    assert.deepEqual(incoming.vehicles, {});
  });
});
