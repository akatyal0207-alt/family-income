#!/usr/bin/env node
'use strict';

/**
 * Print VAPID keys for the Family Income Apps Script.
 * Run on your own computer: node scripts/generate-vapid-keys.js
 * Paste the three lines into Apps Script > Project Settings > Script properties.
 * Do not commit the output. The private key must never go in this public repo.
 */

const crypto = require('crypto');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const priv = privateKey.export({ format: 'jwk' });
const pub = publicKey.export({ format: 'jwk' });
const raw = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(pub.x, 'base64url'),
  Buffer.from(pub.y, 'base64url'),
]).toString('base64url');

console.log('VAPID_PUBLIC_KEY=' + raw);
console.log('VAPID_PRIVATE_KEY=' + priv.d);
console.log('VAPID_SUBJECT=mailto:you@example.com');
console.log('');
console.log('Change the mailto address to your email. Paste all three into Script properties.');
console.log('Do not commit them. After the script is saved, run installReminderTriggers once,');
console.log('then in the installed Android app tap Enable on this phone and Allow.');
