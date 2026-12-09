'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadGas, mockScriptApp } = require('./load-gas');
const logic = require('../lib/family-logic');

function gasBox() {
  const created = [];
  const removed = [];
  const box = {
    created,
    props: {},
    books: {},
    seq: 1,
    flushed: false,
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (k) => (box.props[k] == null ? null : box.props[k]),
          setProperty: (k, v) => { box.props[k] = String(v); },
          deleteProperty: (k) => { delete box.props[k]; },
        };
      },
    },
    Logger: { log() {} },
    Utilities: {
      formatDate() { return '2026-12-09T030000'; },
    },
    UrlFetchApp: { fetch() { throw new Error('backup must not call UrlFetchApp'); } },
  };
  box.ScriptApp = mockScriptApp(created, removed);
  box.SpreadsheetApp = {
    openById(id) {
      if (!box.books[id]) throw new Error('not found');
      return box.books[id];
    },
    create(name) {
      box.createdName = name;
      const id = 'book-' + box.seq++;
      box.books[id] = makeBook(id);
      return box.books[id];
    },
    flush() { box.flushed = true; },
  };
  loadGas(box);
  box.readState_ = function () {
    return { rev: 4, updatedAt: '2026-12-09T00:00:00.000Z', state: { entries: { a: { amount: 10 } } } };
  };
  return box;
}

function makeBook(id) {
  const sheets = [makeSheet('Sheet1')];
  const book = {
    getId: () => id,
    getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id,
    getSheetByName(name) { return sheets.find((s) => s.getName() === name) || null; },
    getSheets() { return sheets.slice(); },
    insertSheet(name, index) {
      const sheet = makeSheet(name);
      sheets.splice(index, 0, sheet);
      return sheet;
    },
    deleteSheet(sheet) {
      const i = sheets.indexOf(sheet);
      if (i !== -1) sheets.splice(i, 1);
    },
  };
  return book;
}

function makeSheet(name) {
  const sheet = {
    values: [],
    getName: () => name,
    clear() { sheet.values = []; },
    getRange() {
      return {
        setNumberFormat() { return this; },
        setValues(rows) { sheet.values = rows.map((row) => row.slice()); },
      };
    },
  };
  return sheet;
}

describe('backup', () => {
  it('writes one tab of JSON cells and drops the default Sheet1', () => {
    const box = gasBox();
    const out = box.backupStateDaily();
    assert.equal(out.tab, '2026-12-09T030000');
    assert.equal(box.createdName, 'Family Income Backups');
    assert.equal(box.props.BACKUP_SPREADSHEET_ID, 'book-1');
    assert.equal(box.flushed, true);
    const book = box.books['book-1'];
    assert.equal(book.getSheetByName('Sheet1'), null);
    const tab = book.getSheetByName('2026-12-09T030000');
    const joined = tab.values.map((row) => row[0]).join('');
    assert.equal(JSON.parse(joined).state.entries.a.amount, 10);
    assert.equal(out.cells, 1);
  });

  it('splits a long snapshot into 40000-character cells down column A', () => {
    const box = gasBox();
    const note = 'x'.repeat(90000);
    box.readState_ = () => ({ rev: 1, updatedAt: 't', state: { entries: { a: { note } } } });
    const out = box.backupStateDaily();
    const tab = box.books[box.props.BACKUP_SPREADSHEET_ID].getSheetByName(out.tab);
    assert.equal(tab.values[0][0].length, 40000);
    assert.ok(tab.values.length >= 3);
    const joined = tab.values.map((row) => row[0]).join('');
    assert.equal(JSON.parse(joined).state.entries.a.note, note);
  });

  it('reuses the stored spreadsheet and deletes only the oldest backup tabs', () => {
    const box = gasBox();
    const book = makeBook('book-kept');
    book.deleteSheet(book.getSheetByName('Sheet1'));
    for (let i = 1; i <= 60; i++) {
      book.insertSheet('2026-01-' + String(i).padStart(2, '0') + 'T030000', book.getSheets().length);
    }
    book.insertSheet('Notes', book.getSheets().length);
    box.books['book-kept'] = book;
    box.props.BACKUP_SPREADSHEET_ID = 'book-kept';
    box.backupStateDaily();
    assert.equal(box.props.BACKUP_SPREADSHEET_ID, 'book-kept');
    assert.equal(box.createdName, undefined);
    const names = book.getSheets().map((s) => s.getName());
    assert.equal(names.includes('2026-01-01T030000'), false);
    assert.equal(names.includes('2026-01-02T030000'), true);
    assert.equal(names.includes('Notes'), true);
    assert.equal(names.includes('2026-12-09T030000'), true);
    assert.equal(names.filter((n) => /^\d{4}-\d{2}-\d{2}T\d{6}$/.test(n)).length, 60);
  });

  it('keeps the newest 60 backup tab names', () => {
    const box = gasBox();
    const names = [];
    for (let i = 1; i <= 62; i++) {
      const day = String(i).padStart(2, '0');
      names.push('2026-01-' + day + 'T030000');
    }
    names.push('Notes');
    const trash = Array.from(box.backupNamesToTrash_(names, 60));
    assert.deepEqual(trash, [
      '2026-01-01T030000',
      '2026-01-02T030000',
    ]);
  });

  it('creates a new spreadsheet when the stored id cannot be opened', () => {
    const box = gasBox();
    box.props.BACKUP_SPREADSHEET_ID = 'gone';
    const out = box.backupStateDaily();
    assert.equal(box.props.BACKUP_SPREADSHEET_ID, 'book-1');
    assert.equal(out.tab, '2026-12-09T030000');
  });

  it('installs a 3:00 Vancouver trigger without a hard-coded spreadsheet id', () => {
    const box = gasBox();
    const msg = box.installBackupTrigger();
    assert.match(msg, /03:00/);
    assert.match(msg, /Family Income Backups/);
    assert.equal(box.created[0].handler, 'backupStateDaily');
    assert.equal(box.created[0].spec.hour, 3);
    assert.equal(box.created[0].spec.tz, 'America/Vancouver');
    assert.equal(box.props.BACKUP_SPREADSHEET_ID, undefined);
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
