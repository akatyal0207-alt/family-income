'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadGas, mockScriptApp } = require('./load-gas');
const logic = require('../lib/family-logic');

function gasBox() {
  const created = [];
  const removed = [];
  const files = [];
  const box = {
    created,
    props: {},
    files,
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (k) => (box.props[k] == null ? null : box.props[k]),
          setProperty: (k, v) => { box.props[k] = String(v); },
          deleteProperty: (k) => { delete box.props[k]; },
        };
      },
    },
    ScriptApp: mockScriptApp(created, removed),
    Logger: { log() {} },
    Utilities: {
      formatDate() { return '2026-12-09T030000'; },
    },
    MimeType: { PLAIN_TEXT: 'text/plain' },
    DriveApp: {
      getFolderById(id) {
        if (id !== 'folder-1') throw new Error('missing');
        return box.folder;
      },
      createFolder(name) {
        box.folderName = name;
        box.folder = makeFolder(box);
        return box.folder;
      },
    },
  };
  box.folder = makeFolder(box);
  loadGas(box);
  box.readState_ = function () {
    return { rev: 4, updatedAt: '2026-12-09T00:00:00.000Z', state: { entries: { a: { amount: 10 } } } };
  };
  return box;
}

function makeFolder(box) {
  return {
    getId: () => 'folder-1',
    createFile(name, payload, mime) {
      const file = { name, payload, mime, trashed: false, getName: () => name, setTrashed(v) { file.trashed = v; } };
      box.files.push(file);
      return file;
    },
    getFiles() {
      let i = 0;
      const list = box.files.filter((f) => !f.trashed);
      return { hasNext: () => i < list.length, next: () => list[i++] };
    },
  };
}

describe('backup', () => {
  it('writes a JSON snapshot and remembers the folder id', () => {
    const box = gasBox();
    const out = box.backupStateDaily();
    assert.equal(out.name, 'family-income-2026-12-09T030000.json');
    assert.equal(box.props.DRIVE_BACKUP_FOLDER_ID, 'folder-1');
    assert.equal(box.folderName, 'Family Income Backups');
    const body = JSON.parse(box.files[0].payload);
    assert.equal(body.rev, 4);
    assert.equal(body.state.entries.a.amount, 10);
    assert.equal(box.files[0].mime, 'text/plain');
  });

  it('keeps the newest 60 backup names', () => {
    const box = gasBox();
    const names = [];
    for (let i = 1; i <= 62; i++) {
      const day = String(i).padStart(2, '0');
      names.push('family-income-2026-01-' + day + 'T030000.json');
    }
    names.push('notes.txt');
    const trash = Array.from(box.backupNamesToTrash_(names, 60));
    assert.deepEqual(trash, [
      'family-income-2026-01-01T030000.json',
      'family-income-2026-01-02T030000.json',
    ]);
  });

  it('installs a 3:00 Vancouver trigger without a hard-coded folder', () => {
    const box = gasBox();
    const msg = box.installBackupTrigger();
    assert.match(msg, /03:00/);
    assert.equal(box.created[0].handler, 'backupStateDaily');
    assert.equal(box.created[0].spec.hour, 3);
    assert.equal(box.created[0].spec.tz, 'America/Vancouver');
    assert.equal(box.props.DRIVE_BACKUP_FOLDER_ID, undefined);
  });
});

describe('entriesToCsv', () => {
  it('exports every entry with the requested columns and escapes commas', () => {
    const csv = logic.entriesToCsv([
      { date: '2026-12-02', member: 'Neha', stream: 'BC Liquor • Daily Shift Hours', hours: 7, amount: 182, note: 'shift, morning' },
      { date: '2026-12-01', member: 'Aditya', stream: 'Uber', amount: 80.5, note: '' },
      { date: '2026-12-01', member: 'Aditya', stream: 'Uber', amount: 1, deleted: true },
    ]);
    const lines = csv.split('\n');
    assert.equal(lines[0], 'date,member,stream,hours,amount,notes');
    assert.equal(lines[1], '2026-12-01,Aditya,Uber,,80.50,');
    assert.equal(lines[2], '2026-12-02,Neha,BC Liquor • Daily Shift Hours,7,182.00,"shift, morning"');
    assert.equal(lines.length, 3);
  });
});
