'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadGas } = require('./load-gas');

function box() {
  const sandbox = {
    PropertiesService: {}, Logger: { log() {} }, Utilities: {}, UrlFetchApp: {},
    LockService: {}, ContentService: {}, SpreadsheetApp: {}, ScriptApp: {},
  };
  loadGas(sandbox, ['Es256.gs']);
  return sandbox;
}

function hex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

describe('es256', () => {
  it('matches SHA-256 test vectors', () => {
    const b = box();
    assert.equal(hex(b.es256Sha256_([])), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(hex(b.es256Sha256_(b.es256Utf8_('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('derives the Node public key and verifies an ES256 JWT', () => {
    const b = box();
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    const pubJwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
    const raw = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(pubJwk.x, 'base64url'),
      Buffer.from(pubJwk.y, 'base64url'),
    ]).toString('base64url');
    assert.equal(b.es256PublicUncompressed_(jwk.d), raw);

    const jwt = b.es256SignJwt_(jwk.d, { aud: 'https://fcm.googleapis.com', exp: 2000000000, sub: 'mailto:family@example.com' });
    const parts = jwt.split('.');
    assert.equal(parts.length, 3);
    const data = Buffer.from(parts[0] + '.' + parts[1]);
    const sig = Buffer.from(parts[2], 'base64url');
    assert.equal(sig.length, 64);
    const ok = crypto.verify('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }, sig);
    assert.equal(ok, true);
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    assert.equal(claims.aud, 'https://fcm.googleapis.com');
    assert.equal(claims.sub, 'mailto:family@example.com');
  });

  it('has no BigInt literals under apps-script/ (Apps Script cannot parse 0x…n)', () => {
    const dir = path.join(__dirname, '..', 'apps-script');
    const files = fs.readdirSync(dir).filter((name) => fs.statSync(path.join(dir, name)).isFile());
    const literal = /(?:^|[^\w$])(?:0x[0-9a-fA-F]+|\d+)n\b/;
    const hits = [];
    files.forEach((name) => {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      text.split(/\n/).forEach((line, i) => {
        if (literal.test(line)) hits.push(`${name}:${i + 1}: ${line.trim()}`);
      });
    });
    assert.deepEqual(hits, []);
  });

  it('es256SelfTest logs whether the derived public key equals VAPID_PUBLIC_KEY', () => {
    const logs = [];
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    const sandbox = {
      props: {},
      PropertiesService: {
        getScriptProperties() {
          return { getProperty: (k) => (sandbox.props[k] == null ? null : sandbox.props[k]) };
        },
      },
      Logger: { log(m) { logs.push(String(m)); } },
      Utilities: {}, UrlFetchApp: {}, LockService: {}, ContentService: {}, SpreadsheetApp: {}, ScriptApp: {},
    };
    loadGas(sandbox, ['Es256.gs']);
    const pub = sandbox.es256PublicUncompressed_(jwk.d);
    sandbox.props.VAPID_PRIVATE_KEY = jwk.d;
    sandbox.props.VAPID_PUBLIC_KEY = pub;
    assert.equal(sandbox.es256SelfTest(), true);
    assert.match(logs.join('\n'), /equals VAPID_PUBLIC_KEY/);
    sandbox.props.VAPID_PUBLIC_KEY = pub.slice(0, -2) + (pub.endsWith('A') ? 'B' : 'A');
    logs.length = 0;
    assert.equal(sandbox.es256SelfTest(), false);
    assert.match(logs.join('\n'), /does not equal VAPID_PUBLIC_KEY/);
  });
});
