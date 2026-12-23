'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * Load Apps Script .gs files into one sandbox. Function declarations become
 * sandbox properties. Pass extra mocks via `sandbox`.
 */
function loadGas(sandbox, files) {
  const context = sandbox;
  context.globalThis = context;
  vm.createContext(context);
  const names = files || ['Code.gs'];
  names.forEach((name) => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', name), 'utf8');
    vm.runInContext(src, context, { filename: name });
  });
  return context;
}

function mockScriptApp(created, removed) {
  return {
    WeekDay: { MONDAY: 'MONDAY', TUESDAY: 'TUESDAY', WEDNESDAY: 'WEDNESDAY', THURSDAY: 'THURSDAY', FRIDAY: 'FRIDAY', SATURDAY: 'SATURDAY', SUNDAY: 'SUNDAY' },
    getProjectTriggers() {
      return (this._triggers || []).slice();
    },
    deleteTrigger(t) {
      removed.push(t);
      this._triggers = (this._triggers || []).filter((x) => x !== t);
    },
    newTrigger(name) {
      const rec = { handler: name, spec: {} };
      const b = {
        timeBased() { return b; },
        everyDays() { return b; },
        onWeekDay(d) { rec.spec.day = d; return b; },
        atHour(h) { rec.spec.hour = h; return b; },
        nearMinute(m) { rec.spec.minute = m; return b; },
        inTimezone(z) { rec.spec.tz = z; return b; },
        after(ms) { rec.spec.after = ms; return b; },
        create() { created.push(rec); return rec; },
      };
      return b;
    },
    _triggers: [],
  };
}

module.exports = { loadGas, mockScriptApp };
