const SESSION_COOKIES = ['sessionid', 'sessionid_ss', 'sid_tt'];
const HTTP_ONLY_COOKIES = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard'];

function normalizeSameSite(value) {
  const text = String(value || '').toLowerCase();
  if (text === 'strict') return 'Strict';
  if (text === 'lax') return 'Lax';
  return 'None';
}

function isTikTokDomain(domain) {
  return /(^|\.)tiktok\.com$/i.test(String(domain).replace(/^\./, ''));
}

/**
 * Accept a Cookie request header, a document.cookie string, a JSON cookie
 * export (array or {name: value} map) or a Playwright-style cookie array.
 * Only TikTok cookies are kept; later duplicates win.
 */
export function parseCookieText(raw) {
  const text = String(raw || '').trim().replace(/^cookie:\s*/i, '');
  if (!text) throw new Error('Paste at least one TikTok cookie.');

  const entries = [];
  if (text.startsWith('[') || text.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('That looks like JSON, but it could not be parsed.');
    }

    const items = Array.isArray(parsed)
      ? parsed
      : Object.entries(parsed).map(([name, value]) => ({ name, value }));

    for (const item of items) {
      if (!item || typeof item.name !== 'string' || item.value == null) continue;
      entries.push({
        name: item.name,
        value: String(item.value),
        domain: typeof item.domain === 'string' ? item.domain : '.tiktok.com',
        path: typeof item.path === 'string' && item.path ? item.path : '/',
        secure: item.secure !== false,
        httpOnly: Boolean(item.httpOnly),
        sameSite: normalizeSameSite(item.sameSite),
        expires:
          typeof item.expirationDate === 'number'
            ? item.expirationDate
            : typeof item.expires === 'number'
              ? item.expires
              : undefined,
      });
    }
  } else {
    for (const part of text.split(/;\s*|\r?\n/)) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      const value = part
        .slice(eq + 1)
        .trim()
        .replace(/^"(.*)"$/, '$1');
      if (!name || !/^[\w.-]+$/.test(name) || !value) continue;
      entries.push({
        name,
        value,
        domain: '.tiktok.com',
        path: '/',
        secure: true,
        httpOnly: HTTP_ONLY_COOKIES.includes(name),
        sameSite: 'None',
      });
    }
  }

  const cookies = new Map();
  for (const cookie of entries) {
    if (!isTikTokDomain(cookie.domain)) continue;
    if (!/^[\w.-]+$/.test(cookie.name)) continue;
    if (!cookie.value) continue;
    cookies.set(cookie.name, cookie);
  }

  if (!cookies.size) {
    throw new Error('No TikTok cookies were found in that text.');
  }
  if (!SESSION_COOKIES.some((name) => cookies.has(name))) {
    throw new Error(
      'That text does not include a TikTok session cookie (sessionid, sessionid_ss or sid_tt).',
    );
  }

  return [...cookies.values()];
}

/** Names of the cookies that actually carry the login, for user feedback. */
export function sessionCookieNames(cookies) {
  return cookies
    .map((cookie) => cookie.name)
    .filter((name) => SESSION_COOKIES.includes(name));
}
