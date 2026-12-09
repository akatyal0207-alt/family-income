'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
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
});
