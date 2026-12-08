#!/usr/bin/env node
/**
 * Opens a normal Chrome window with remote debugging enabled, using this
 * project's TikTok profile. Leave it open and log in once; `npm start` will
 * attach to that window instead of launching a new profile and asking again.
 *
 * Usage: npm run chrome
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const port = Number(process.env.CHROME_DEBUG_PORT || 9222);
const profileDir = path.resolve(process.env.CHROME_PROFILE || '.tiktok-profile');
const startUrl = 'https://www.tiktok.com/messages';

function chromeCandidates() {
  if (process.env.CHROME_BIN) return [process.env.CHROME_BIN];

  if (process.platform === 'win32') {
    const bases = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
    ].filter(Boolean);

    const candidates = [];
    for (const base of bases) {
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
    for (const base of bases) {
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
    return candidates;
  }

  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
  }

  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
}

function findChrome() {
  for (const candidate of chromeCandidates()) {
    if (!candidate.includes(path.sep) || existsSync(candidate)) return candidate;
  }
  return null;
}

async function debugInfo() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(800),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

const alreadyOpen = await debugInfo();
if (alreadyOpen) {
  console.log(`Chrome is already debuggable on port ${port}: ${alreadyOpen.Browser}`);

  // Reuse an existing TikTok tab instead of opening a duplicate one every time
  // this helper runs.
  let tabs = [];
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1200),
    });
    if (response.ok) tabs = await response.json();
  } catch {
    // Tab listing is best-effort.
  }

  const tiktokTab = tabs.find(
    (target) =>
      target.type === 'page' && /^https?:\/\/(?:www\.)?tiktok\.com\//i.test(target.url || ''),
  );

  if (tiktokTab) {
    try {
      await fetch(`http://127.0.0.1:${port}/json/activate/${tiktokTab.id}`, {
        signal: AbortSignal.timeout(1200),
      });
    } catch {
      // Focusing the tab is a convenience; the window itself is what matters.
    }
    console.log('Reusing the open TikTok tab.');
  } else {
    try {
      await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(startUrl)}`, {
        method: 'PUT',
      });
    } catch {
      // Opening a tab is a convenience; the window itself is what matters.
    }
  }

  console.log('Leave that window open, then run: npm start');
  process.exit(0);
}

const chrome = findChrome();
if (!chrome) {
  console.error('Could not find Chrome or Edge. Set CHROME_BIN to the browser executable.');
  process.exit(1);
}

const child = spawn(
  chrome,
  [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    startUrl,
  ],
  { detached: true, stdio: 'ignore' },
);
child.unref();

for (let attempt = 0; attempt < 50; attempt++) {
  const info = await debugInfo();
  if (info) {
    console.log(`Chrome is open with remote debugging on port ${port}.`);
    console.log(`Profile: ${profileDir}`);
    console.log('');
    console.log('Log in to TikTok in that window, then leave it open.');
    console.log('Run "npm start" — it will reuse this window and skip the login prompt.');
    process.exit(0);
  }
  if (child.exitCode !== null) break;
  await new Promise((resolve) => setTimeout(resolve, 300));
}

console.error(`Chrome did not expose a debugging port on ${port}.`);
console.error(
  `If another Chrome window is already using ${profileDir}, close it and run "npm run chrome" again.`,
);
process.exitCode = 1;
