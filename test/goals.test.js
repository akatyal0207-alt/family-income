'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../lib/family-logic');

describe('goalProgress', () => {
  it('reports household progress and caps the bar at 100%', () => {
    const mid = logic.goalProgress(4000, 8000);
    assert.equal(mid.set, true);
    assert.equal(mid.pct, 50);
    assert.equal(mid.over, false);
    const over = logic.goalProgress(9000, 8000);
    assert.equal(over.pct, 100);
    assert.equal(over.over, true);
    assert.equal(Math.round(over.ratio * 100), 113);
  });

  it('stays unset when the goal is blank', () => {
    const none = logic.goalProgress(1200, 0);
    assert.equal(none.set, false);
    assert.equal(none.pct, 0);
    assert.equal(none.earned, 1200);
  });
});
