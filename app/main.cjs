/**
 * Electron main process for the TikTok DM Downloader desktop app.
 *
 * The app is a control panel. It attaches to a debuggable Chrome/Edge window
 * (or opens one with the app's own persistent profile), then uses the shared
 * downloader core in ../download-dms.js to list conversations, scan media and
 * download only what the user selected.
 */

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');

const execFileAsync = promisify(execFile);

const STICKER_SIZE = 512;
const STICKER_STATIC_LIMIT = 100 * 1024;
const STICKER_ANIMATED_LIMIT = 500 * 1024;
const STICKER_MAX_MS = 10000;
const STICKER_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.bmp',
]);

let sharpLib = null;
function loadSharp() {
  if (!sharpLib) sharpLib = require('sharp');
  return sharpLib;
}

let stickerJob = {
  id: null,
  tempDir: null,
  results: [],
  canceled: false,
};

// Allow automated UI tests to use an isolated profile without touching the
// user's real app data.
if (process.env.TIKTOK_APP_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.TIKTOK_APP_USER_DATA));
}

let mainWindow = null;
let corePromise = null;
let state = null;
let settings = {};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

async function loadSettings() {
  try {
    settings = JSON.parse(await fs.readFile(settingsPath(), 'utf8'));
  } catch {
    settings = {};
  }
}

async function saveSettings() {
  try {
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(settingsPath(), `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  } catch {
    // Settings persistence is best-effort.
  }
}

async function getCore() {
  if (!corePromise) {
    const corePath = path.join(__dirname, '..', 'download-dms.js');
    corePromise = import(pathToFileURL(corePath).href);
  }
  return corePromise;
}

function nearbySearchDirs() {
  const dirs = [process.cwd()];

  // electron-builder's portable target exposes the folder containing the exe.
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    dirs.push(path.resolve(process.env.PORTABLE_EXECUTABLE_DIR));
  }
  dirs.push(path.dirname(process.execPath));

  // Check the folder itself and its parent (dist/win-unpacked -> project root).
  const expanded = [];
  for (const dir of dirs) {
    expanded.push(dir, path.dirname(dir));
  }
  return [...new Set(expanded)];
}

function findNearby(name) {
  for (const dir of nearbySearchDirs()) {
    const candidate = path.join(dir, name);
    if (fsSync.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveProfileDir() {
  if (process.env.TIKTOK_APP_PROFILE) return path.resolve(process.env.TIKTOK_APP_PROFILE);

  if (settings.profileDir && fsSync.existsSync(settings.profileDir)) {
    return path.resolve(settings.profileDir);
  }

  // Reuse the CLI's logged-in profile when the app is run from this project or
  // from an exe placed in/near the project folder.
  const nearbyProfile = findNearby('.tiktok-profile');
  if (nearbyProfile) return nearbyProfile;

  return path.join(app.getPath('userData'), 'tiktok-browser');
}

function defaultSaveDir() {
  if (process.env.TIKTOK_APP_SAVE_DIR) {
    return path.resolve(process.env.TIKTOK_APP_SAVE_DIR);
  }

  // The user's normal Downloads folder is the default destination.
  return app.getPath('downloads');
}

function createState() {
  return {
    browser: null,
    context: null,
    page: null,
    endpoint: null,
    browserLabel: '',
    cleanupResponse: null,
    opts: null,
    profileDir: resolveProfileDir(),
    saveDir: defaultSaveDir(),
    stickerDestination:
      settings.stickerDestination ||
      path.join(app.getPath('downloads'), 'WhatsApp Stickers'),
    conversations: [],
    conversationMap: new Map(),
    scanned: new Map(),
    scanList: [],
    job: null,
    busy: false,
    rateLimit: null,
  };
}

function baseOpts() {
  return {
    out: state.saveDir,
    profile: state.profileDir,
    channel: 'chrome',
    connect: null,
    autoConnect: false,
    headless: false,
    includeVideos: true,
    only: null,
    limit: null,
    maxScrolls: 300,
    maxListScrolls: 80,
    scrollDelay: 650,
    threadDelay: 1300,
    concurrency: 4,
    dryRun: false,
    listThreads: false,
    debug: false,
    mediaIndex: null,
    userAgent: undefined,
  };
}

function sendProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('job:progress', payload);
  }
}

function register(channel, handler) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await handler(...args) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
}

// ---------------------------------------------------------------------------
// Chrome discovery and launching
// ---------------------------------------------------------------------------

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

function findChromeExecutable() {
  for (const candidate of chromeCandidates()) {
    if (!candidate.includes(path.sep) || fsSync.existsSync(candidate)) return candidate;
  }
  return null;
}

async function readDevToolsPort(profileDir) {
  try {
    const raw = await fs.readFile(path.join(profileDir, 'DevToolsActivePort'), 'utf8');
    const port = Number.parseInt(raw.split(/\r?\n/)[0], 10);
    return port > 0 ? port : null;
  } catch {
    return null;
  }
}

async function probeProfile(profileDir) {
  const port = await readDevToolsPort(profileDir);
  if (!port) return null;
  const core = await getCore();
  return core.probeCdpPort(port);
}

async function isAppProfileEndpoint(endpoint) {
  const appEndpoint = await probeProfile(state.profileDir);
  return Boolean(appEndpoint && appEndpoint.url === endpoint);
}

/**
 * A browser launched for this app should hold exactly one TikTok tab. Older
 * versions (and Chrome's own start-page behaviour) could leave a blank tab or
 * a second messages tab behind, so close those once the tab to drive is known.
 * Only called for the app's own profile; tabs in a user's browser are left alone.
 */
async function pruneDuplicateAppTabs(context, keepPage) {
  const core = await getCore();
  let pages = [];
  try {
    pages = context.pages();
  } catch {
    return;
  }

  const keepOnMessages =
    keepPage.url().includes('tiktok.com/messages') || keepPage.url().startsWith(core.MESSAGES_URL);

  for (const candidate of pages) {
    if (candidate === keepPage) continue;
    let url = '';
    try {
      if (candidate.isClosed()) continue;
      url = candidate.url();
    } catch {
      continue;
    }

    const blank = core.isBlankPageUrl(url);
    const duplicateMessages = keepOnMessages && /tiktok\.com\/messages/i.test(url);
    if (!blank && !duplicateMessages) continue;

    await candidate.close().catch(() => {});
  }
}

async function launchAppBrowser() {
  const core = await getCore();

  const existing = await probeProfile(state.profileDir);
  if (existing) return existing;

  const chrome = findChromeExecutable();
  if (!chrome) {
    throw new Error(
      'Chrome or Edge was not found. Install Google Chrome, or set CHROME_BIN to the browser executable.',
    );
  }

  await fs.mkdir(state.profileDir, { recursive: true });

  const child = spawn(
    chrome,
    [
      '--remote-debugging-port=0',
      `--user-data-dir=${state.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--profile-directory=Default',
      '--new-window',
      core.MESSAGES_URL,
    ],
    { detached: true, stdio: 'ignore' },
  );
  child.on('error', () => {});
  child.unref();

  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    await sleep(300);
    const found = await probeProfile(state.profileDir);
    if (found) return found;
  }

  throw new Error(
    'Chrome did not expose a debugging port. If a TikTok browser window is already open with this profile, close it, then click "Open TikTok browser" again.',
  );
}

// ---------------------------------------------------------------------------
// Connection / session
// ---------------------------------------------------------------------------

function assertLocalCdpEndpoint(endpoint) {
  let parsed;
  try {
    parsed = new URL(String(endpoint));
  } catch {
    throw new Error('Invalid browser endpoint.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Invalid browser endpoint protocol.');
  }
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)) {
    throw new Error('Only local Chrome debugging endpoints are allowed.');
  }
}

async function ensureMessagesPage(page) {
  const core = await getCore();
  if (!page.url().startsWith(core.MESSAGES_URL)) {
    await page.goto(core.MESSAGES_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }
  await sleep(1200);
}

async function disconnectBrowser() {
  if (state.cleanupResponse) {
    try {
      state.cleanupResponse();
    } catch {
      // Ignore.
    }
    state.cleanupResponse = null;
  }

  if (state.browser) {
    await state.browser.close().catch(() => {});
  }

  state.browser = null;
  state.context = null;
  state.page = null;
  state.endpoint = null;
  state.browserLabel = '';
  state.rateLimit = null;
  state.conversations = [];
  state.conversationMap.clear();
  state.scanned.clear();
  state.scanList = [];
}

async function connectToEndpoint(endpoint, label) {
  assertLocalCdpEndpoint(endpoint);
  const core = await getCore();

  await disconnectBrowser();

  const { browser, context } = await core.attachToCdp({ url: endpoint, browser: label || 'Chrome' });
  const appProfile = await isAppProfileEndpoint(endpoint);
  // The app's own window is ours to reuse; in someone else's browser open a
  // fresh tab unless there is a blank one or an existing messages tab.
  const page = await core.getPage(context, !appProfile);

  state.browser = browser;
  state.context = context;
  state.page = page;
  state.endpoint = endpoint;
  state.browserLabel = label || 'Chrome';
  state.rateLimit = null;
  state.opts = baseOpts();
  state.opts.userAgent = await page.evaluate(() => navigator.userAgent).catch(() => undefined);

  if (appProfile) {
    await pruneDuplicateAppTabs(context, page);
  }

  // Attach before navigating so DM responses during the first load are seen.
  state.cleanupResponse = core.attachMediaResponseListener(page, state.opts);
  await ensureMessagesPage(page);

  return {
    endpoint,
    browser: state.browserLabel,
    url: page.url(),
  };
}

async function connectToAppBrowser() {
  const endpoint = await launchAppBrowser();
  return connectToEndpoint(endpoint.url, endpoint.browser);
}

async function getSessionStatus() {
  if (!state.page) return { connected: false };

  if (state.page.isClosed() || !state.browser?.isConnected?.()) {
    await disconnectBrowser();
    return { connected: false, error: 'The browser window was closed.' };
  }

  const core = await getCore();
  let count = 0;
  try {
    const items = await core.getConversationItems(state.page);
    count = items.length;
  } catch {
    // Page may be navigating.
  }

  const loggedIn = await core.hasTikTokSession(state.context);

  // Only look for the login limit while the DM list is still missing. Once the
  // list loads, any old warning is cleared.
  if (count === 0) {
    const limit = await core.detectLoginRateLimit(state.page);
    const now = Date.now();
    if (limit.limited) {
      if (!state.rateLimit) {
        state.rateLimit = { detectedAt: now, message: limit.message, marker: limit.marker };
      }
      state.rateLimit.lastSeenAt = now;
      state.rateLimit.message = limit.message || state.rateLimit.message;
      state.rateLimit.marker = limit.marker || state.rateLimit.marker;
    } else if (state.rateLimit && now - (state.rateLimit.lastSeenAt || 0) > 20 * 60 * 1000) {
      state.rateLimit = null;
    }
  } else {
    state.rateLimit = null;
  }

  return {
    connected: true,
    ready: count > 0,
    loggedIn,
    count,
    url: state.page.url(),
    endpoint: state.endpoint,
    browser: state.browserLabel,
    rateLimited: Boolean(state.rateLimit),
    rateLimitMessage: state.rateLimit?.message || null,
    rateLimitDetectedAt: state.rateLimit?.detectedAt || null,
  };
}

async function retrySession() {
  if (!state.page) return { connected: false };

  // Reloading a page that is showing the login limit only irritates TikTok.
  // Report the state instead so the UI can offer a different way in.
  const current = await getSessionStatus();
  if (current.rateLimited) return current;

  await state.page
    .reload({ waitUntil: 'domcontentloaded', timeout: 60000 })
    .catch(() => {});
  await sleep(1200);
  return getSessionStatus();
}

// ---------------------------------------------------------------------------
// Conversations and media
// ---------------------------------------------------------------------------

async function detectOrdinaryChrome() {
  if (process.platform !== 'win32') return false;

  try {
    const command =
      "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | Where-Object { $_.CommandLine -notlike '*--type=*' -and $_.CommandLine -notlike '*--remote-debugging*' } | Select-Object -First 1 -ExpandProperty CommandLine";
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-Command', command],
      { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
    return Boolean(stdout.trim());
  } catch {
    return false;
  }
}

async function closeOrdinaryChrome() {
  if (process.platform !== 'win32') return false;

  try {
    const command =
      "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | Where-Object { $_.CommandLine -notlike '*--type=*' -and $_.CommandLine -notlike '*--remote-debugging*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    await execFileAsync('powershell.exe', ['-NoProfile', '-Command', command], {
      timeout: 15000,
      windowsHide: true,
    });
  } catch {
    // The wait below decides whether the browser actually closed.
  }

  for (let attempt = 0; attempt < 25; attempt++) {
    if (!(await detectOrdinaryChrome())) return true;
    await sleep(300);
  }
  return !(await detectOrdinaryChrome());
}

async function listBrowsers() {
  const core = await getCore();
  const endpoints = await core.listCdpEndpoints({ ...baseOpts(), profile: state.profileDir });

  const appEndpoint = await probeProfile(state.profileDir);
  if (appEndpoint) {
    const existing = endpoints.find((entry) => entry.url === appEndpoint.url);
    if (existing) existing.appProfile = true;
    else endpoints.unshift({ ...appEndpoint, tabs: [], appProfile: true });
  }

  return endpoints;
}

async function listConversations() {
  if (!state.page) throw new Error('Connect a browser first.');

  const core = await getCore();
  const status = await getSessionStatus();
  if (!status.ready) {
    throw new Error(
      'TikTok is not showing your message list yet. Sign in in the browser window, then click Retry.',
    );
  }
  if (state.busy) throw new Error('Another task is already running.');

  state.busy = true;
  const job = { type: 'conversations', canceled: false };
  state.job = job;

  const conversations = [];
  const seen = new Set();

  try {
    state.opts.only = null;
    await core.sweepConversationList(state.page, state.opts, async (target) => {
      if (job.canceled) return false;
      if (seen.has(target.uid)) return true;

      seen.add(target.uid);
      conversations.push({ uid: target.uid, label: target.label });
      sendProgress({
        phase: 'conversations',
        count: conversations.length,
        label: target.label,
      });
      return true;
    });

    state.conversations = conversations;
    state.conversationMap = new Map(conversations.map((entry) => [entry.uid, entry]));
    state.scanned.clear();
    state.scanList = [];

    return { conversations, canceled: job.canceled };
  } finally {
    state.busy = false;
    state.job = null;
  }
}

async function scanMedia(uids) {
  if (!state.page) throw new Error('Connect a browser first.');
  if (!Array.isArray(uids) || !uids.length) throw new Error('Select at least one conversation.');
  if (state.busy) throw new Error('Another task is already running.');

  const core = await getCore();
  const status = await getSessionStatus();
  if (!status.ready) {
    throw new Error('Your message list is not visible in the browser. Sign in and try again.');
  }

  const selected = new Set(uids.filter((uid) => typeof uid === 'string'));
  const missing = new Set(selected);

  state.busy = true;
  const job = { type: 'scan', canceled: false };
  state.job = job;
  state.scanned.clear();
  state.scanList = [];

  let scanned = 0;
  const total = selected.size;

  try {
    await core.sweepConversationList(state.page, state.opts, async (target) => {
      if (job.canceled) return false;
      if (!selected.has(target.uid)) return true;

      missing.delete(target.uid);
      scanned++;
      sendProgress({
        phase: 'scan-chat',
        conversation: target.label,
        scanned,
        total,
      });

      const { opened, urls, metadata } = await core.scanThreadMedia(
        state.page,
        target,
        state.opts,
      );
      if (!opened) {
        sendProgress({
          phase: 'scan-error',
          conversation: target.label,
          message: 'Could not open this conversation.',
        });
        return true;
      }

      const items = [];
      for (const url of urls) {
        const id = crypto
          .createHash('sha1')
          .update(`${target.uid}|${core.mediaKey(url)}`)
          .digest('hex')
          .slice(0, 16);
        if (state.scanned.has(id)) continue;

        const publicItem = {
          id,
          url,
          conversationUid: target.uid,
          conversationLabel: target.label,
          kind: core.classifyMediaUrl(url),
        };
        state.scanned.set(id, {
          ...publicItem,
          metadata: metadata.get(core.mediaKey(url)) || null,
        });
        state.scanList.push(publicItem);
        items.push(publicItem);
      }

      sendProgress({
        phase: 'scan-items',
        conversation: target.label,
        items,
        scanned,
        total,
        found: state.scanList.length,
      });
      return true;
    });

    return {
      items: state.scanList,
      missing: [...missing],
      canceled: job.canceled,
    };
  } finally {
    state.busy = false;
    state.job = null;
  }
}

async function downloadSelected(ids, destination) {
  if (!state.page) throw new Error('Connect a browser first.');
  if (!Array.isArray(ids) || !ids.length) throw new Error('Select at least one file.');
  if (typeof destination !== 'string' || !path.isAbsolute(destination)) {
    throw new Error('Choose a valid save folder.');
  }
  if (state.busy) throw new Error('Another task is already running.');

  const core = await getCore();
  const items = ids.map((id) => state.scanned.get(id)).filter(Boolean);
  if (!items.length) throw new Error('The selected files are no longer available. Scan again.');

  await fs.mkdir(destination, { recursive: true });
  state.saveDir = destination;
  state.opts.out = destination;
  state.opts.includeVideos = true;
  state.opts.mediaIndex = await core.loadMediaIndex(destination);

  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.conversationUid)) groups.set(item.conversationUid, []);
    groups.get(item.conversationUid).push(item);
  }

  state.busy = true;
  const job = { type: 'download', canceled: false };
  state.job = job;

  const totals = {
    downloaded: 0,
    copied: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
    total: items.length,
    groups: groups.size,
    destination,
  };

  let completedFiles = 0;
  let groupIndex = 0;

  try {
    for (const [uid, groupItems] of groups) {
      if (job.canceled) break;

      groupIndex++;
      const target =
        state.conversationMap.get(uid) || {
          uid,
          label: groupItems[0].conversationLabel,
        };

      sendProgress({
        phase: 'download-chat',
        conversation: target.label,
        groupIndex,
        groups: groups.size,
        files: groupItems.length,
        completed: completedFiles,
        total: totals.total,
      });

      const metadataByKey = new Map();
      for (const item of groupItems) {
        metadataByKey.set(core.mediaKey(item.url), item.metadata || null);
      }

      const stats = await core.downloadUrlsForThread(
        state.context,
        target,
        groupItems.map((item) => item.url),
        state.opts,
        (progress) => {
          completedFiles++;
          sendProgress({
            phase: 'download-file',
            conversation: target.label,
            groupIndex,
            groups: groups.size,
            completed: completedFiles,
            total: totals.total,
            done: progress.done,
            inChat: progress.total,
            status: progress.status,
            folder: progress.folder,
          });
        },
        () => job.canceled,
        metadataByKey,
      );

      totals.downloaded += stats.downloaded;
      totals.copied += stats.copied;
      totals.skipped += stats.skipped;
      totals.failed += stats.failed;
      totals.cancelled += stats.cancelled;

      sendProgress({
        phase: 'download-chat-done',
        conversation: target.label,
        groupIndex,
        groups: groups.size,
        stats,
        totals,
      });
    }

    await core.saveMediaIndex(state.opts.mediaIndex);
    sendProgress({ phase: 'metadata', destination });

    return { totals, canceled: job.canceled };
  } finally {
    state.busy = false;
    state.job = null;
  }
}

async function profileHasTikTokSession(profileFolder) {
  const candidates = [
    path.join(profileFolder, 'Network', 'Cookies'),
    path.join(profileFolder, 'Cookies'),
  ];

  for (const cookieFile of candidates) {
    try {
      const data = await fs.readFile(cookieFile);
      const hasDomain = data.includes(Buffer.from('tiktok.com'));
      const hasSession =
        data.includes(Buffer.from('sessionid')) || data.includes(Buffer.from('sid_tt'));
      if (hasDomain && hasSession) return true;
    } catch {
      // Try the next location.
    }
  }

  return false;
}

async function importCookies(raw) {
  if (!state.context || !state.page) {
    throw new Error('Open the TikTok browser first, then paste the cookies.');
  }

  const { parseCookieText } = await import('../cookies.js');
  const cookies = parseCookieText(raw);
  await state.context.addCookies(cookies);

  // Reload the messages page so the new cookies are sent with a fresh request;
  // the login modal of the already-loaded document would otherwise stay open.
  const core = await getCore();
  await state.page
    .goto(core.MESSAGES_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    .catch(() => {});
  await sleep(1800);
  return getSessionStatus();
}

function listChromeProfiles(chromeUserData) {
  let infoCache = {};
  try {
    const localState = JSON.parse(
      fsSync.readFileSync(path.join(chromeUserData, 'Local State'), 'utf8'),
    );
    infoCache = localState.profile?.info_cache || {};
  } catch {
    // Profile names are cosmetic; directory names still work.
  }

  let entries = [];
  try {
    entries = fsSync.readdirSync(chromeUserData, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        (entry.name === 'Default' || /^Profile \d+$/.test(entry.name)),
    )
    .map((entry) => ({
      dir: entry.name,
      path: path.join(chromeUserData, entry.name),
      name: infoCache[entry.name]?.name || entry.name,
    }));
}

async function chooseChromeProfile(profiles, lastUsed) {
  if (profiles.length === 1) return profiles[0];

  const buttons = [...profiles.map((profile) => `${profile.name} (${profile.dir})`), 'Cancel'];
  const defaultIndex = Math.max(
    0,
    profiles.findIndex((profile) => profile.dir === lastUsed),
  );

  const choice = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons,
    defaultId: defaultIndex,
    cancelId: buttons.length - 1,
    noLink: true,
    title: 'Choose the Chrome profile to copy',
    message: 'More than one Chrome profile is signed in to TikTok.',
    detail:
      'Pick the profile whose TikTok login you want to use in the app. Its cookies are copied into the app\'s own browser; the original profile is left untouched.',
  });

  if (choice.response === buttons.length - 1) {
    throw new Error('Profile copy cancelled.');
  }
  return profiles[choice.response];
}

async function importDefaultChromeProfile() {
  const chromeUserData = path.join(
    process.env.LOCALAPPDATA || '',
    'Google',
    'Chrome',
    'User Data',
  );

  const allProfiles = listChromeProfiles(chromeUserData);
  if (!allProfiles.length) {
    throw new Error('No Chrome profiles were found.');
  }

  if (await detectOrdinaryChrome()) {
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancel', 'Close Chrome and continue'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
      title: 'Close Chrome to copy your profile',
      message: 'Chrome is open.',
      detail:
        'Chrome locks its cookie database while it is running. The app can close Chrome, copy the TikTok profile you choose and open its own browser window with that login. Your tabs should be restored next time you open Chrome.\n\nClose Chrome now?',
    });

    if (choice.response !== 1) {
      throw new Error(
        'Chrome has to be closed to copy its profile. Close Chrome and click "Use my Chrome profile" again.',
      );
    }

    const closed = await closeOrdinaryChrome();
    if (!closed) {
      throw new Error(
        'Chrome is still running. Close it completely, including any background process, then try again.',
      );
    }
  }

  const signedIn = [];
  for (const profile of allProfiles) {
    if (await profileHasTikTokSession(profile.path)) signedIn.push(profile);
  }

  if (!signedIn.length) {
    throw new Error(
      'None of your Chrome profiles has a TikTok login. Open Chrome, sign in to TikTok in the profile you want (for example "Navegante"), close Chrome, and try again.',
    );
  }

  let lastUsed = 'Default';
  try {
    const localState = JSON.parse(
      await fs.readFile(path.join(chromeUserData, 'Local State'), 'utf8'),
    );
    lastUsed = localState.profile?.last_used || 'Default';
  } catch {
    // Default to the first signed-in profile.
  }

  const chosen = await chooseChromeProfile(signedIn, lastUsed);
  const source = chosen.path;

  const destination = path.join(app.getPath('userData'), 'chrome-profile-from-chrome');
  const alreadyRunning = await probeProfile(destination);
  if (alreadyRunning) {
    // If this is the window the app opened, close it so Chrome releases the
    // profile's cookie database; the caller reopens it after the copy.
    if (state.endpoint && alreadyRunning.url === state.endpoint) {
      await disconnectBrowser();
      for (let attempt = 0; attempt < 24; attempt++) {
        await sleep(250);
        if (!(await probeProfile(destination))) break;
      }
    }
  }
  if (await probeProfile(destination)) {
    throw new Error(
      'The app\'s imported TikTok browser is still open. Close that Chrome window first, then copy the profile again.',
    );
  }

  await fs.rm(destination, { recursive: true, force: true });
  await fs.mkdir(path.join(destination, 'Default', 'Network'), { recursive: true });

  const copyFile = async (relative) => {
    const from = path.join(chromeUserData, relative);
    const to = path.join(destination, relative);
    if (!fsSync.existsSync(from)) return;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, to);
  };

  // The chosen profile is copied into the app profile's "Default" slot so
  // Chrome opens it without showing its own profile picker.
  const copyProfileFile = async (relative) => {
    const from = path.join(source, relative);
    const to = path.join(destination, 'Default', relative);
    if (!fsSync.existsSync(from)) return;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, to);
  };

  await copyFile('Local State');
  for (const relative of [
    'Preferences',
    'Secure Preferences',
    'Web Data',
    'Network/Cookies',
    'Network/Cookies-wal',
    'Network/Cookies-shm',
    'Network/Network Persistent State',
    'Network/TransportSecurity',
  ]) {
    await copyProfileFile(relative);
  }

  for (const relative of ['Local Storage', 'Session Storage']) {
    const from = path.join(source, relative);
    if (!fsSync.existsSync(from)) continue;
    await fs.cp(from, path.join(destination, 'Default', relative), { recursive: true });
  }

  // A copied profile must not carry the original profile's process locks/ports.
  await fs.rm(path.join(destination, 'DevToolsActivePort'), { force: true }).catch(() => {});
  await fs.rm(path.join(destination, 'SingletonLock'), { force: true }).catch(() => {});
  await fs.rm(path.join(destination, 'SingletonCookie'), { force: true }).catch(() => {});
  await fs.rm(path.join(destination, 'SingletonSocket'), { force: true }).catch(() => {});

  // The original Local State may point at another Chrome profile. Make Default
  // the active profile in the copy so Chrome does not open a profile picker.
  try {
    const localStatePath = path.join(destination, 'Local State');
    const localState = JSON.parse(await fs.readFile(localStatePath, 'utf8'));
    localState.profile = localState.profile || {};
    localState.profile.last_used = 'Default';
    if (localState.profile.info_cache && typeof localState.profile.info_cache === 'object') {
      const existing = localState.profile.info_cache.Default || {};
      localState.profile.info_cache = {
        Default: { ...existing, name: chosen.name },
      };
    }
    if (Array.isArray(localState.profile.last_active_profiles)) {
      localState.profile.last_active_profiles = ['Default'];
    }
    await fs.writeFile(localStatePath, JSON.stringify(localState), 'utf8');
  } catch {
    // Not fatal; --profile-directory=Default is passed when launching.
  }

  state.profileDir = destination;
  if (state.opts) state.opts.profile = destination;
  settings.profileDir = destination;
  await saveSettings();

  return { folder: destination, profile: chosen.name };
}

async function chooseProfileFolder() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a Chrome profile folder',
    defaultPath: state.profileDir,
    properties: ['openDirectory'],
  });

  if (result.canceled || !result.filePaths.length) return null;

  state.profileDir = result.filePaths[0];
  if (state.opts) state.opts.profile = state.profileDir;
  settings.profileDir = state.profileDir;
  await saveSettings();
  return state.profileDir;
}

async function chooseFolder(suggested) {
  const defaultPath =
    typeof suggested === 'string' && path.isAbsolute(suggested) ? suggested : state.saveDir;

  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose where to save downloaded media',
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });

  if (result.canceled || !result.filePaths.length) return null;
  state.saveDir = result.filePaths[0];
  if (state.opts) state.opts.out = state.saveDir;
  return state.saveDir;
}

// ---------------------------------------------------------------------------
// WhatsApp stickers
// ---------------------------------------------------------------------------

function sendStickerProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sticker:progress', payload);
  }
}

function stickerSafeName(value, fallback = 'My Stickers') {
  return (
    String(value || '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/[. ]+$/g, '')
      .trim()
      .slice(0, 60) || fallback
  );
}

function stickerExtension(file) {
  return path.extname(file).toLowerCase();
}

async function stickerFileInfo(file) {
  const stat = await fs.stat(file);
  return {
    path: file,
    name: path.basename(file),
    ext: stickerExtension(file),
    bytes: stat.size,
  };
}

async function collectStickerFiles(folder, limit = 300) {
  const files = [];
  let truncated = false;
  const skipDirs = new Set(['node_modules', '.git', 'Cache', 'Code Cache', 'GPUCache']);

  const visit = async (dir) => {
    if (files.length >= limit) {
      truncated = true;
      return;
    }

    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (files.length >= limit) {
        truncated = true;
        return;
      }
      if (entry.name.startsWith('.') || skipDirs.has(entry.name)) continue;

      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(full);
      } else if (STICKER_EXTENSIONS.has(stickerExtension(entry.name))) {
        try {
          files.push(await stickerFileInfo(full));
        } catch {
          // Skip unreadable files.
        }
      }
    }
  };

  await visit(folder);
  return { files, truncated };
}

async function pickStickerFiles() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose images or GIFs for stickers',
    defaultPath: state.saveDir,
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Images and GIFs',
        extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp'],
      },
    ],
  });

  if (result.canceled) return { files: [] };

  const files = [];
  for (const file of result.filePaths) {
    if (!STICKER_EXTENSIONS.has(stickerExtension(file))) continue;
    try {
      files.push(await stickerFileInfo(file));
    } catch {
      // Skip unreadable files.
    }
  }
  return { files };
}

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function listDownloadedStickerMedia() {
  const outDir = state.saveDir;
  let entries = [];

  try {
    entries = await fs.readdir(outDir, { withFileTypes: true });
  } catch {
    return { folder: outDir, files: [], total: 0, truncated: false };
  }

  const files = [];
  let total = 0;

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'debug') continue;

    const folder = path.join(outDir, entry.name);
    const manifest = await readJsonFile(path.join(folder, 'manifest.json'), null);

    if (!manifest || !Array.isArray(manifest.files)) {
      // A moved/manually copied conversation folder without its manifest: accept
      // folders that look like the app's "<name> [hash]" folders.
      if (!/ \[[0-9a-f]{6}\]$/i.test(entry.name)) continue;

      let folderFiles = [];
      try {
        folderFiles = await fs.readdir(folder, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const file of folderFiles) {
        if (!file.isFile()) continue;
        const full = path.join(folder, file.name);
        const ext = stickerExtension(file.name);
        if (!STICKER_EXTENSIONS.has(ext)) continue;

        total++;
        if (files.length >= 300) continue;

        let bytes = 0;
        try {
          bytes = (await fs.stat(full)).size;
        } catch {
          // Keep the entry even if the size is unavailable.
        }

        files.push({
          path: full,
          name: file.name,
          ext,
          bytes,
          conversation: entry.name,
          kind: null,
          previewUrl: pathToFileURL(full).href,
        });
      }
      continue;
    }

    const conversation = manifest.thread?.label || entry.name;

    for (const fileEntry of manifest.files) {
      if (!fileEntry || typeof fileEntry.file !== 'string') continue;

      const full = path.join(folder, fileEntry.file);
      const ext = stickerExtension(full);
      if (!STICKER_EXTENSIONS.has(ext) || !fsSync.existsSync(full)) continue;

      total++;
      if (files.length >= 300) continue;

      let bytes = Number(fileEntry.bytes) || 0;
      if (!bytes) {
        try {
          bytes = (await fs.stat(full)).size;
        } catch {
          // The file can still be added even if stat fails.
        }
      }

      files.push({
        path: full,
        name: fileEntry.file,
        ext,
        bytes,
        conversation,
        kind: fileEntry.kind || null,
        previewUrl: pathToFileURL(full).href,
      });
    }
  }

  files.sort(
    (a, b) =>
      a.conversation.localeCompare(b.conversation) || a.name.localeCompare(b.name),
  );

  return {
    folder: outDir,
    files,
    total,
    truncated: total > files.length,
  };
}

async function pickStickerFolder() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a folder with images or GIFs',
    defaultPath: state.saveDir,
    properties: ['openDirectory'],
  });

  if (result.canceled || !result.filePaths.length) return { files: [], truncated: false };
  return collectStickerFiles(result.filePaths[0]);
}

async function convertOneSticker(file, index, options, tempDir, jobId) {
  const sharp = loadSharp();
  const fit = options?.fit === 'cover' ? 'cover' : 'contain';

  const meta = await sharp(file, { animated: true }).metadata();
  const inputAnimated = (meta.pages || 1) > 1;
  let pages = Math.max(1, meta.pages || 1);

  if (inputAnimated) {
    const delays = Array.isArray(meta.delay) ? meta.delay : [];
    let totalMs = 0;
    let allowedFrames = 0;

    if (delays.length) {
      for (const rawDelay of delays) {
        const delay = Number(rawDelay) > 0 ? Number(rawDelay) : 100;
        if (totalMs + delay > STICKER_MAX_MS) break;
        totalMs += delay;
        allowedFrames++;
      }
    } else {
      allowedFrames = Math.min(pages, Math.floor(STICKER_MAX_MS / 100));
    }

    pages = Math.max(1, Math.min(pages, allowedFrames || 1));
  }

  const fractions = inputAnimated ? [1, 0.75, 0.5, 0.35, 0.2] : [1];
  let best = null;
  let bestMeta = null;

  for (const fraction of fractions) {
    const frameCount = Math.max(1, Math.floor(pages * fraction));

    for (const quality of [82, 70, 55, 40, 25]) {
      const pipeline = sharp(file, {
        animated: inputAnimated,
        ...(inputAnimated ? { pages: frameCount } : {}),
      });
      if (!inputAnimated) pipeline.rotate();

      const buffer = await pipeline
        .resize(STICKER_SIZE, STICKER_SIZE, {
          fit,
          position: 'center',
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .webp({ quality, alphaQuality: 100, effort: 4, loop: 0 })
        .toBuffer();

      const outputMeta = await sharp(buffer, { animated: true }).metadata();
      const outputAnimated = (outputMeta.pages || 1) > 1;
      const limit = outputAnimated ? STICKER_ANIMATED_LIMIT : STICKER_STATIC_LIMIT;

      if (!best || buffer.length < best.length) {
        best = buffer;
        bestMeta = outputMeta;
      }

      if (buffer.length <= limit) {
        const fileName = `sticker_${String(index + 1).padStart(3, '0')}.webp`;
        const outputPath = path.join(tempDir, fileName);
        await fs.writeFile(outputPath, buffer);

        return {
          id: `${jobId}:${index}`,
          sourceName: path.basename(file),
          sourcePath: file,
          file: fileName,
          outputPath,
          previewUrl: pathToFileURL(outputPath).href,
          bytes: buffer.length,
          width: STICKER_SIZE,
          height: STICKER_SIZE,
          animated: outputAnimated,
          frames: outputMeta.pages || 1,
          error: null,
        };
      }
    }
  }

  const limit =
    (bestMeta?.pages || 1) > 1 ? STICKER_ANIMATED_LIMIT : STICKER_STATIC_LIMIT;
  throw new Error(
    `Could not fit this file under WhatsApp's ${Math.round(limit / 1024)} KB limit. ` +
      'Try a smaller or shorter source image.',
  );
}

async function convertStickers(filePaths, options) {
  if (!Array.isArray(filePaths)) throw new Error('No source files were provided.');

  const files = [...new Set(filePaths)]
    .filter((file) => typeof file === 'string' && path.isAbsolute(file))
    .filter((file) => STICKER_EXTENSIONS.has(stickerExtension(file)))
    .slice(0, 300);

  if (!files.length) throw new Error('Add at least one image or GIF.');

  if (stickerJob.tempDir) {
    await fs.rm(stickerJob.tempDir, { recursive: true, force: true }).catch(() => {});
  }

  const jobId = Date.now().toString(36);
  const tempDir = path.join(app.getPath('temp'), 'tiktok-sticker-maker', jobId);
  await fs.mkdir(tempDir, { recursive: true });

  stickerJob = {
    id: jobId,
    tempDir,
    results: [],
    canceled: false,
  };

  for (let index = 0; index < files.length; index++) {
    if (stickerJob.canceled) break;

    const file = files[index];
    sendStickerProgress({
      phase: 'start',
      index: index + 1,
      total: files.length,
      name: path.basename(file),
    });

    try {
      const result = await convertOneSticker(file, index, options, tempDir, jobId);
      stickerJob.results.push(result);
      sendStickerProgress({
        phase: 'result',
        index: index + 1,
        total: files.length,
        result,
      });
    } catch (err) {
      const result = {
        id: `${jobId}:${index}`,
        sourceName: path.basename(file),
        sourcePath: file,
        file: null,
        outputPath: null,
        previewUrl: null,
        bytes: 0,
        width: null,
        height: null,
        animated: false,
        frames: 0,
        error: err.message || String(err),
      };
      stickerJob.results.push(result);
      sendStickerProgress({
        phase: 'result',
        index: index + 1,
        total: files.length,
        result,
      });
    }
  }

  return {
    jobId,
    results: stickerJob.results,
    canceled: stickerJob.canceled,
    total: files.length,
  };
}

async function cancelStickers() {
  stickerJob.canceled = true;
  return true;
}

async function chooseStickerDestination() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose where to save the sticker pack',
    defaultPath: state.stickerDestination,
    properties: ['openDirectory', 'createDirectory'],
  });

  if (result.canceled || !result.filePaths.length) return null;

  state.stickerDestination = result.filePaths[0];
  settings.stickerDestination = state.stickerDestination;
  await saveSettings();
  return state.stickerDestination;
}

async function exportStickers(payload = {}) {
  const {
    destination,
    packName,
    author,
    ids,
  } = payload;

  const outDir =
    typeof destination === 'string' && path.isAbsolute(destination)
      ? destination
      : state.stickerDestination;

  await fs.mkdir(outDir, { recursive: true });

  const wanted = Array.isArray(ids) ? new Set(ids) : null;
  const selected = stickerJob.results.filter(
    (result) => !result.error && result.outputPath && (!wanted || wanted.has(result.id)),
  );

  if (!selected.length) {
    throw new Error('Select at least one converted sticker to export.');
  }

  for (const result of selected) {
    if (!fsSync.existsSync(result.outputPath)) {
      throw new Error('The converted stickers are no longer available. Convert them again.');
    }
  }

  const base = stickerSafeName(packName, 'My Stickers');
  let folder = path.join(outDir, base);
  let suffix = 2;
  while (fsSync.existsSync(folder)) {
    folder = path.join(outDir, `${base} (${suffix++})`);
  }

  await fs.mkdir(folder, { recursive: true });
  const packLabel = path.basename(folder);
  const filesForZip = [];
  const stickers = [];

  for (let index = 0; index < selected.length; index++) {
    const result = selected[index];
    const fileName = `sticker_${String(index + 1).padStart(3, '0')}.webp`;
    const buffer = await fs.readFile(result.outputPath);
    await fs.writeFile(path.join(folder, fileName), buffer);
    filesForZip.push({ fileName, buffer });
    stickers.push({
      image_file: fileName,
      emojis: ['ðŸ˜€'],
      is_animated: Boolean(result.animated),
    });
  }

  const identifier = `${base.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now()}`;
  const contents = {
    android_play_store_link: '',
    ios_app_download_link: '',
    sticker_packs: [
      {
        identifier,
        name: packLabel,
        publisher: String(author || 'Me').slice(0, 80),
        publisher_email: '',
        publisher_website: '',
        privacy_policy_website: '',
        license_agreement_website: '',
        image_data_version: '1',
        whatsapp_will_notify: true,
        animated_sticker_pack: selected.some((result) => result.animated),
        stickers,
      },
    ],
  };

  const contentsJson = `${JSON.stringify(contents, null, 2)}\n`;
  await fs.writeFile(path.join(folder, 'contents.json'), contentsJson, 'utf8');

  const JSZip = require('jszip');
  const zip = new JSZip();
  zip.file('contents.json', contentsJson);
  for (const { fileName, buffer } of filesForZip) {
    zip.file(fileName, buffer);
  }

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  let packPath = path.join(outDir, `${packLabel}.wastickers`);
  suffix = 2;
  while (fsSync.existsSync(packPath)) {
    packPath = path.join(outDir, `${packLabel} (${suffix++}).wastickers`);
  }
  await fs.writeFile(packPath, zipBuffer);

  state.stickerDestination = outDir;
  settings.stickerDestination = outDir;
  await saveSettings();

  return {
    folder,
    packPath,
    count: selected.length,
    animated: selected.filter((result) => result.animated).length,
  };
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  register('app:init', async () => ({
    saveDir: state.saveDir,
    profileDir: state.profileDir,
    stickerDestination: state.stickerDestination,
    version: app.getVersion(),
    chromeFound: Boolean(findChromeExecutable()),
  }));

  register('browsers:list', listBrowsers);
  register('browser:ordinary', detectOrdinaryChrome);
  register('browser:connect', connectToEndpoint);
  register('browser:open-app', connectToAppBrowser);
  register('browser:focus', async () => {
    if (state.page) await state.page.bringToFront();
    return true;
  });
  register('browser:disconnect', async () => {
    await disconnectBrowser();
    return true;
  });

  register('session:status', getSessionStatus);
  register('session:retry', retrySession);

  register('conversations:list', listConversations);
  register('media:scan', scanMedia);
  register('media:download', downloadSelected);

  register('job:cancel', async () => {
    if (state.job) state.job.canceled = true;
    return Boolean(state.job);
  });

  register('dialog:choose-folder', chooseFolder);
  register('dialog:choose-profile', chooseProfileFolder);
  register('chrome:import-profile', importDefaultChromeProfile);
  register('browser:import-cookies', importCookies);

  register('stickers:pick-files', pickStickerFiles);
  register('stickers:pick-folder', pickStickerFolder);
  register('stickers:list-downloaded', listDownloadedStickerMedia);
  register('stickers:convert', convertStickers);
  register('stickers:cancel', cancelStickers);
  register('stickers:choose-folder', chooseStickerDestination);
  register('stickers:export', exportStickers);
  register('app:open-folder', async (folder) => {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) {
      throw new Error('Invalid folder.');
    }
    await shell.openPath(folder);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Window / lifecycle
// ---------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    title: 'TikTok DM Downloader',
    backgroundColor: '#111318',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    await loadSettings();
    state = createState();
    registerIpc();
    Menu.setApplicationMenu(null);
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    if (state?.job) state.job.canceled = true;
    try {
      state?.cleanupResponse?.();
    } catch {
      // Ignore.
    }
    state?.browser?.close().catch(() => {});
  });
}
