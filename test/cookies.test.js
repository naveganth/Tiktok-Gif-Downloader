import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCookieText, sessionCookieNames } from '../cookies.js';

const HEADER =
  'tt_csrf_token=abc; sessionid=deadbeef; sessionid_ss=deadbeef; sid_tt=deadbeef; ' +
  'sid_guard=deadbeef%7C1; ttwid=1%7Cxyz; passport_csrf_token=zzz';

test('parses a Cookie request header', () => {
  const cookies = parseCookieText(HEADER);
  const names = cookies.map((cookie) => cookie.name);
  assert.ok(names.includes('sessionid'));
  assert.ok(names.includes('ttwid'));
  assert.deepEqual(sessionCookieNames(cookies), ['sessionid', 'sessionid_ss', 'sid_tt']);

  const session = cookies.find((cookie) => cookie.name === 'sessionid');
  assert.equal(session.value, 'deadbeef');
  assert.equal(session.domain, '.tiktok.com');
  assert.equal(session.path, '/');
  assert.equal(session.secure, true);
  assert.equal(session.httpOnly, true);
  assert.equal(session.sameSite, 'None');
});

test('accepts a leading "Cookie:" label and quoted values', () => {
  const cookies = parseCookieText('Cookie: sessionid="deadbeef"; ttwid=xyz');
  assert.equal(cookies.find((cookie) => cookie.name === 'sessionid').value, 'deadbeef');
});

test('parses a JSON export array and keeps TikTok cookies only', () => {
  const json = JSON.stringify([
    { name: 'sessionid', value: 'deadbeef', domain: '.tiktok.com', path: '/' },
    { name: 'sid_tt', value: 'deadbeef', domain: '.tiktok.com', httpOnly: true },
    { name: 'sessionid', value: 'other', domain: '.example.com' },
    { name: 'NID', value: 'google', domain: '.google.com' },
  ]);

  const cookies = parseCookieText(json);
  assert.deepEqual(
    cookies.map((cookie) => cookie.name),
    ['sessionid', 'sid_tt'],
  );
  assert.equal(cookies[0].domain, '.tiktok.com');
});

test('parses a {name: value} JSON map', () => {
  const cookies = parseCookieText(
    JSON.stringify({ sessionid: 'deadbeef', ttwid: '1%7Cxyz' }),
  );
  assert.deepEqual(
    cookies.map((cookie) => cookie.name),
    ['sessionid', 'ttwid'],
  );
  assert.equal(cookies[0].domain, '.tiktok.com');
});

test('rejects text without a TikTok session cookie', () => {
  assert.throws(() => parseCookieText('ttwid=1; msToken=2'), /session cookie/);
  assert.throws(() => parseCookieText(''), /at least one TikTok cookie/);
  assert.throws(() => parseCookieText('{bad json'), /could not be parsed/);
  assert.throws(() => parseCookieText('NID=google; SID=other'), /session cookie/);
});

test('rejects a lookalike domain in a JSON export', () => {
  assert.throws(
    () =>
      parseCookieText(
        JSON.stringify([{ name: 'sessionid', value: 'x', domain: '.nottiktok.com' }]),
      ),
    /No TikTok cookies/,
  );
});
