'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { loadGas } = require('./load-gas');

function box(props) {
  const fetches = [];
  const sandbox = {
    props: Object.assign({}, props),
    fetches,
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (k) => (sandbox.props[k] == null ? null : sandbox.props[k]),
          setProperty(k, v) { sandbox.props[k] = String(v); },
          deleteProperty(k) { delete sandbox.props[k]; },
        };
      },
    },
    UrlFetchApp: {
      fetch(url, opts) {
        fetches.push({ url, opts });
        return { getResponseCode: () => 200, getContentText: () => '' };
      },
    },
    Logger: { log() {} },
    Utilities: { sleep() {} },
    LockService: {},
    ContentService: {},
    SpreadsheetApp: {},
    ScriptApp: {},
  };
  loadGas(sandbox, ['Es256.gs', 'Code.gs']);
  return sandbox;
}

describe('web push', () => {
  it('builds a VAPID JWT the push service can verify, without leaking the private key', () => {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    const b = box();
    const publicKey = b.es256PublicUncompressed_(jwk.d);
    const headers = b.webPushAuthorization_('https://fcm.googleapis.com/fcm/send/abc', {
      publicKey,
      privateKey: jwk.d,
      subject: 'mailto:family@example.com',
    }, 1_700_000_000);
    assert.match(headers.Authorization, /^vapid t=/);
    assert.ok(headers.Authorization.endsWith(',k=' + publicKey));
    assert.equal(headers.Authorization.includes(jwk.d), false);
    const jwt = headers.Authorization.slice('vapid t='.length, headers.Authorization.indexOf(',k='));
    const [h, p, s] = jwt.split('.');
    const ok = crypto.verify(
      'sha256',
      Buffer.from(h + '.' + p),
      { key: privateKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(s, 'base64url'),
    );
    assert.equal(ok, true);
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    assert.equal(claims.aud, 'https://fcm.googleapis.com');
    assert.equal(claims.exp, 1_700_000_000 + 12 * 60 * 60);
  });

  it('replaces a subscription with the same endpoint and drops others on unsubscribe rows', () => {
    const b = box();
    const first = b.pushUpsertRows_([], { endpoint: 'https://push.example/a', p256dh: 'p', auth: 'a', device: 'Android-1', updatedAt: 't1' });
    const second = b.pushUpsertRows_(first.rows, { endpoint: 'https://push.example/a', p256dh: 'p2', auth: 'a2', device: 'Android-1', updatedAt: 't2' });
    assert.equal(second.updated, true);
    assert.equal(second.rows.length, 1);
    assert.equal(second.rows[0][1], 'p2');
    const third = b.pushUpsertRows_(second.rows, { endpoint: 'https://push.example/b', p256dh: 'q', auth: 'b', device: 'Android-2', updatedAt: 't3' });
    assert.equal(third.rows.length, 2);
  });

  it('keeps ntfy when nobody is subscribed', () => {
    const b = box({ NTFY_TOPIC: 'topic-from-property' });
    const res = b.reminderDeliver_('No entries yet', 'Family Income');
    assert.equal(res.via, 'ntfy');
    assert.equal(b.fetches.length, 1);
    assert.equal(b.fetches[0].url, 'https://ntfy.sh/topic-from-property');
  });

  it('refuses to publish a placeholder vapid key', () => {
    const b = box({
      VAPID_PUBLIC_KEY: 'REPLACE_WITH_PUBLIC',
      VAPID_PRIVATE_KEY: 'REPLACE_WITH_PRIVATE',
      VAPID_SUBJECT: 'mailto:a@b.c',
    });
    assert.equal(b.vapidConfig_(), null);
    assert.equal(b.pushConfig_().error, 'no_vapid');
  });

  it('sends a payload-less push without Content-Length, which UrlFetchApp rejects', () => {
    const b = box();
    b.webPushAuthorization_ = () => ({ Authorization: 'vapid t=x,k=y', TTL: '86400', Urgency: 'high' });
    const res = b.webPushSendOne_('https://fcm.googleapis.com/fcm/send/abc', {});
    assert.equal(res.status, 200);
    const opts = b.fetches[0].opts;
    assert.equal(opts.payload, undefined);
    assert.equal(opts.contentType, undefined);
    assert.equal(opts.headers['Content-Length'], undefined);
    assert.equal(opts.headers.Authorization, 'vapid t=x,k=y');
  });
});
