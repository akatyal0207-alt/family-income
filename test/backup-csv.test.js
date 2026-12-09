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
    driveFiles: {},
    seq: 1,
    fetches: [],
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
      getUuid() { return 'boundary-uuid'; },
    },
    // DriveApp must not be used: it demands the full drive scope.
    DriveApp: {
      createFolder() { throw new Error('DriveApp.createFolder requires https://www.googleapis.com/auth/drive'); },
      getFolderById() { throw new Error('DriveApp.getFolderById requires https://www.googleapis.com/auth/drive'); },
    },
  };
  const script = mockScriptApp(created, removed);
  script.getOAuthToken = () => 'test-oauth-token';
  box.ScriptApp = script;
  box.UrlFetchApp = { fetch: driveFetchMock(box) };
  loadGas(box);
  box.readState_ = function () {
    return { rev: 4, updatedAt: '2026-12-09T00:00:00.000Z', state: { entries: { a: { amount: 10 } } } };
  };
  return box;
}

function driveFetchMock(box) {
  return function fetch(url, opts) {
    box.fetches.push({ url: String(url), opts });
    const auth = opts.headers && opts.headers.Authorization;
    if (auth !== 'Bearer test-oauth-token') {
      return jsonRes(401, { error: { message: 'unauthorized' } });
    }
    const method = String(opts.method || 'get').toLowerCase();
    const u = String(url);
    if (method === 'get' && /\/files\/[^?/]+/.test(u) && u.indexOf('upload') === -1 && u.indexOf('pageSize') === -1) {
      const id = decodeURIComponent(u.match(/\/files\/([^?]+)/)[1]);
      const f = box.driveFiles[id];
      if (!f || f.trashed) return jsonRes(404, { error: { message: 'not found' } });
      return jsonRes(200, { id: f.id, name: f.name, mimeType: f.mimeType, trashed: false });
    }
    if (method === 'get' && u.indexOf('pageSize=') !== -1) {
      const q = decodeURIComponent((u.match(/[?&]q=([^&]+)/) || [])[1] || '');
      const parent = (q.match(/'([^']+)' in parents/) || [])[1];
      const files = Object.values(box.driveFiles)
        .filter((f) => !f.trashed && f.parents.indexOf(parent) !== -1)
        .map((f) => ({ id: f.id, name: f.name }));
      return jsonRes(200, { files });
    }
    if (method === 'post' && u.indexOf('uploadType=multipart') !== -1) {
      const payload = String(opts.payload || '');
      const name = (payload.match(/"name":"([^"]+)"/) || [])[1];
      const parent = (payload.match(/"parents":\["([^"]+)"\]/) || [])[1];
      const id = 'file-' + box.seq++;
      box.driveFiles[id] = { id, name, mimeType: 'text/plain', parents: [parent], trashed: false, body: payload };
      return jsonRes(200, { id, name });
    }
    if (method === 'post') {
      const meta = JSON.parse(opts.payload);
      const id = 'folder-' + box.seq++;
      box.driveFiles[id] = { id, name: meta.name, mimeType: meta.mimeType, parents: [], trashed: false, body: '' };
      return jsonRes(200, { id, name: meta.name, mimeType: meta.mimeType });
    }
    if (method === 'patch') {
      const id = decodeURIComponent(u.match(/\/files\/([^?]+)/)[1]);
      const meta = JSON.parse(opts.payload);
      if (!box.driveFiles[id]) return jsonRes(404, { error: { message: 'not found' } });
      if (meta.trashed) box.driveFiles[id].trashed = true;
      return jsonRes(200, { id });
    }
    return jsonRes(500, { error: { message: 'unexpected ' + method } });
  };
}

function jsonRes(code, body) {
  return { getResponseCode: () => code, getContentText: () => JSON.stringify(body) };
}

describe('backup', () => {
  it('creates a folder and uploads JSON with the drive.file token, never DriveApp', () => {
    const box = gasBox();
    const out = box.backupStateDaily();
    assert.equal(out.name, 'family-income-2026-12-09T030000.json');
    assert.equal(box.props.DRIVE_BACKUP_FOLDER_ID, 'folder-1');
    const folderCall = box.fetches.find((f) => f.opts.method === 'post' && f.url === 'https://www.googleapis.com/drive/v3/files');
    assert.ok(folderCall);
    assert.equal(folderCall.opts.headers.Authorization, 'Bearer test-oauth-token');
    assert.deepEqual(JSON.parse(folderCall.opts.payload), {
      name: 'Family Income Backups',
      mimeType: 'application/vnd.google-apps.folder',
    });
    const upload = box.fetches.find((f) => f.url.indexOf('uploadType=multipart') !== -1);
    assert.ok(upload);
    assert.match(upload.opts.contentType, /^multipart\/related; boundary=/);
    assert.match(upload.opts.payload, /"parents":\["folder-1"\]/);
    assert.match(upload.opts.payload, /"amount":10/);
    const manifest = require('../apps-script/appsscript.json');
    assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/drive.file'));
    assert.equal(manifest.oauthScopes.includes('https://www.googleapis.com/auth/drive'), false);
  });

  it('reuses the stored folder id and only lists files inside it', () => {
    const box = gasBox();
    box.props.DRIVE_BACKUP_FOLDER_ID = 'folder-kept';
    box.driveFiles['folder-kept'] = {
      id: 'folder-kept', name: 'Family Income Backups', mimeType: 'application/vnd.google-apps.folder', parents: [], trashed: false,
    };
    box.backupStateDaily();
    assert.equal(box.props.DRIVE_BACKUP_FOLDER_ID, 'folder-kept');
    assert.equal(box.fetches.some((f) => f.opts.method === 'post' && f.url.indexOf('uploadType') === -1), false);
    const list = box.fetches.find((f) => f.url.indexOf('pageSize=') !== -1);
    const q = decodeURIComponent(list.url.match(/[?&]q=([^&]+)/)[1]);
    assert.match(q, /'folder-kept' in parents/);
    assert.match(q, /trashed = false/);
  });

  it('trashes only the oldest backup files this script created in its folder', () => {
    const box = gasBox();
    box.props.DRIVE_BACKUP_FOLDER_ID = 'folder-kept';
    box.driveFiles['folder-kept'] = {
      id: 'folder-kept', name: 'Family Income Backups', mimeType: 'application/vnd.google-apps.folder', parents: [], trashed: false,
    };
    for (let i = 1; i <= 62; i++) {
      const name = 'family-income-2026-01-' + String(i).padStart(2, '0') + 'T030000.json';
      box.driveFiles['old-' + i] = { id: 'old-' + i, name, mimeType: 'text/plain', parents: ['folder-kept'], trashed: false };
    }
    box.driveFiles.other = { id: 'other', name: 'notes.txt', mimeType: 'text/plain', parents: ['folder-kept'], trashed: false };
    box.driveFiles.outside = { id: 'outside', name: 'family-income-2026-01-01T030000.json', mimeType: 'text/plain', parents: ['somewhere-else'], trashed: false };
    box.backupTrimFolder_('folder-kept');
    assert.equal(box.driveFiles['old-1'].trashed, true);
    assert.equal(box.driveFiles['old-2'].trashed, true);
    assert.equal(box.driveFiles['old-3'].trashed, false);
    assert.equal(box.driveFiles.other.trashed, false);
    assert.equal(box.driveFiles.outside.trashed, false);
    const trashed = box.fetches.filter((f) => f.opts.method === 'patch');
    assert.equal(trashed.length, 2);
    assert.match(trashed[0].opts.payload, /"trashed":true/);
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

  it('does not create a new folder when Drive refuses the lookup', () => {
    const box = gasBox();
    box.props.DRIVE_BACKUP_FOLDER_ID = 'folder-denied';
    box.UrlFetchApp.fetch = function (url, opts) {
      box.fetches.push({ url: String(url), opts });
      return jsonRes(403, { error: { message: 'insufficient permissions' } });
    };
    assert.throws(() => box.backupStateDaily(), /folder lookup failed: HTTP 403/);
    assert.equal(box.props.DRIVE_BACKUP_FOLDER_ID, 'folder-denied');
    assert.equal(box.fetches.some((f) => f.opts.method === 'post'), false);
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
