/* global window, document, localStorage, setTimeout, clearTimeout, setInterval, clearInterval */

// `api` is already a non-configurable global created by contextBridge, so the
// local alias must use a different name.
const bridge = window.api;

const el = {
  connectionBadge: document.querySelector('#connection-badge'),
  version: document.querySelector('#version'),
  jobBar: document.querySelector('#job-bar'),
  jobText: document.querySelector('#job-text'),
  cancelJob: document.querySelector('#cancel-job'),

  browserCard: document.querySelector('#browser-card'),
  browserStatus: document.querySelector('#browser-status'),
  profileLine: document.querySelector('#profile-line'),
  refreshBrowsers: document.querySelector('#refresh-browsers'),
  openAppBrowser: document.querySelector('#open-app-browser'),
  importChrome: document.querySelector('#import-chrome'),
  pasteCookies: document.querySelector('#paste-cookies'),
  chooseProfile: document.querySelector('#choose-profile'),
  browserList: document.querySelector('#browser-list'),
  loginBanner: document.querySelector('#login-banner'),
  loginTitle: document.querySelector('#login-title'),
  loginText: document.querySelector('#login-text'),
  loginAlternatives: document.querySelector('#login-alternatives'),
  loginImportChrome: document.querySelector('#login-import-chrome'),
  loginPasteCookies: document.querySelector('#login-paste-cookies'),
  focusBrowser: document.querySelector('#focus-browser'),
  retrySession: document.querySelector('#retry-session'),
  cookieDialog: document.querySelector('#cookie-dialog'),
  cookieInput: document.querySelector('#cookie-input'),
  cookieCancel: document.querySelector('#cookie-cancel'),
  cookieImport: document.querySelector('#cookie-import'),

  conversationsCard: document.querySelector('#conversations-card'),
  conversationsStatus: document.querySelector('#conversations-status'),
  loadConversations: document.querySelector('#load-conversations'),
  selectAllConversations: document.querySelector('#select-all-conversations'),
  clearConversations: document.querySelector('#clear-conversations'),
  conversationSearch: document.querySelector('#conversation-search'),
  conversationList: document.querySelector('#conversation-list'),
  conversationCount: document.querySelector('#conversation-count'),

  mediaCard: document.querySelector('#media-card'),
  mediaStatus: document.querySelector('#media-status'),
  scanMedia: document.querySelector('#scan-media'),
  selectAllMedia: document.querySelector('#select-all-media'),
  clearMedia: document.querySelector('#clear-media'),
  mediaFilters: [...document.querySelectorAll('.filter')],
  mediaProgress: document.querySelector('#media-progress'),
  mediaList: document.querySelector('#media-list'),
  mediaCount: document.querySelector('#media-count'),

  downloadCard: document.querySelector('#download-card'),
  downloadStatus: document.querySelector('#download-status'),
  savePath: document.querySelector('#save-path'),
  chooseFolder: document.querySelector('#choose-folder'),
  downloadSelected: document.querySelector('#download-selected'),
  openFolder: document.querySelector('#open-folder'),
  downloadProgress: document.querySelector('#download-progress'),
  log: document.querySelector('#log'),

  footerStatus: document.querySelector('#footer-status'),
  toast: document.querySelector('#toast'),

  appTabs: [...document.querySelectorAll('.app-tab')],
  tabPanels: [...document.querySelectorAll('.tab-panel')],

  stickerSourceStatus: document.querySelector('#sticker-source-status'),
  stickerAddFiles: document.querySelector('#sticker-add-files'),
  stickerAddFolder: document.querySelector('#sticker-add-folder'),
  stickerAddDownloaded: document.querySelector('#sticker-add-downloaded'),
  stickerClear: document.querySelector('#sticker-clear'),
  stickerFileList: document.querySelector('#sticker-file-list'),

  downloadedPicker: document.querySelector('#downloaded-picker'),
  downloadedSummary: document.querySelector('#downloaded-summary'),
  downloadedClose: document.querySelector('#downloaded-close'),
  downloadedSearch: document.querySelector('#downloaded-search'),
  downloadedSelectAll: document.querySelector('#downloaded-select-all'),
  downloadedSelectNone: document.querySelector('#downloaded-select-none'),
  downloadedAdd: document.querySelector('#downloaded-add'),
  downloadedCount: document.querySelector('#downloaded-count'),
  downloadedList: document.querySelector('#downloaded-list'),

  stickerPackStatus: document.querySelector('#sticker-pack-status'),
  stickerPackName: document.querySelector('#sticker-pack-name'),
  stickerAuthor: document.querySelector('#sticker-author'),
  stickerFit: document.querySelector('#sticker-fit'),
  stickerConvert: document.querySelector('#sticker-convert'),
  stickerCancel: document.querySelector('#sticker-cancel'),
  stickerProgress: document.querySelector('#sticker-progress'),

  stickerResultsStatus: document.querySelector('#sticker-results-status'),
  stickerSelectAll: document.querySelector('#sticker-select-all'),
  stickerSelectNone: document.querySelector('#sticker-select-none'),
  stickerResults: document.querySelector('#sticker-results'),

  stickerExportStatus: document.querySelector('#sticker-export-status'),
  stickerSavePath: document.querySelector('#sticker-save-path'),
  stickerChooseFolder: document.querySelector('#sticker-choose-folder'),
  stickerExport: document.querySelector('#sticker-export'),
  stickerOpenFolder: document.querySelector('#sticker-open-folder'),
  stickerLog: document.querySelector('#sticker-log'),
};

const state = {
  connected: false,
  ready: false,
  loggedIn: false,
  rateLimited: false,
  rateLimitMessage: '',
  endpoint: null,
  browserLabel: '',
  browsers: [],
  ordinaryChrome: false,
  conversations: [],
  selectedUids: new Set(),
  media: [],
  mediaById: new Map(),
  selectedMedia: new Set(),
  mediaFilter: 'all',
  saveDir: '',
  busy: false,
  jobType: null,
  pollTimer: null,
  statusInFlight: false,
  downloadedOnce: false,
  search: '',
  toastTimer: null,

  stickerFiles: [],
  stickerResults: [],
  selectedStickers: new Set(),
  stickerBusy: false,
  stickerDest: '',
  stickerLastFolder: '',

  downloadedFiles: [],
  downloadedSelected: new Set(),
  downloadedSearch: '',
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

async function call(promise) {
  const result = await promise;
  if (!result || !result.ok) throw new Error(result?.error || 'Unexpected error.');
  return result.data;
}

function showToast(message, tone = '') {
  el.toast.textContent = message;
  el.toast.className = `toast${tone ? ` ${tone}` : ''}`;
  el.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 5200);
}

function logLine(message, tone = '') {
  const line = document.createElement('div');
  if (tone) line.className = tone;
  line.textContent = message;
  el.log.append(line);

  while (el.log.childElementCount > 250) {
    el.log.firstElementChild.remove();
  }
  el.log.scrollTop = el.log.scrollHeight;
}

function shortText(value, max = 100) {
  const text = String(value || '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatCount(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function readSavedDir() {
  try {
    return localStorage.getItem('tiktokSaveDir') || '';
  } catch {
    return '';
  }
}

function rememberSavedDir(folder) {
  try {
    localStorage.setItem('tiktokSaveDir', folder);
  } catch {
    // localStorage is unavailable for some file:// origins; the main process
    // remembers the folder for the current session.
  }
}

function startBusy(type, text) {
  state.busy = true;
  state.jobType = type;
  el.jobText.textContent = text;
  el.jobBar.classList.remove('hidden');
  el.cancelJob.disabled = false;
  updateControls();
}

function endBusy() {
  state.busy = false;
  state.jobType = null;
  el.jobBar.classList.add('hidden');
  el.cancelJob.disabled = true;
  updateControls();
}

function clearLog() {
  el.log.replaceChildren();
}

function setProgress(container, percent, text) {
  container.classList.remove('hidden');
  container.classList.remove('indeterminate');
  const bar = container.querySelector('.progress-track span');
  const label = container.querySelector('.progress-text');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  if (label) label.textContent = text || '';
}

function setIndeterminateProgress(container, text) {
  container.classList.remove('hidden');
  container.classList.add('indeterminate');
  const label = container.querySelector('.progress-text');
  if (label) label.textContent = text || '';
}

function hideProgress(container) {
  container.classList.add('hidden');
  container.classList.remove('indeterminate');
}

// ---------------------------------------------------------------------------
// Browser / session UI
// ---------------------------------------------------------------------------

function updateConnectionUi() {
  const connected = state.connected;
  const ready = state.ready;
  const limited = connected && !ready && state.rateLimited;

  el.connectionBadge.className = 'badge';
  if (!connected) {
    el.connectionBadge.textContent = 'Not connected';
    el.footerStatus.textContent = 'Not connected';
  } else if (ready) {
    el.connectionBadge.classList.add('connected');
    el.connectionBadge.textContent = 'Connected';
    el.footerStatus.textContent = `Connected to ${state.browserLabel || 'Chrome'}`;
  } else if (limited) {
    el.connectionBadge.classList.add('limited');
    el.connectionBadge.textContent = 'TikTok rate limit';
    el.footerStatus.textContent = 'TikTok is blocking login attempts';
  } else {
    el.connectionBadge.classList.add('waiting');
    el.connectionBadge.textContent = 'Waiting for login';
    el.footerStatus.textContent = 'Waiting for your TikTok messages';
  }

  el.browserStatus.textContent = connected
    ? ready
      ? `Connected · ${state.browserLabel || 'Chrome'}`
      : limited
        ? 'Login blocked by TikTok'
        : `Connected · ${state.browserLabel || 'Chrome'}`
    : 'Choose a window';
  el.browserStatus.className = `status ${
    connected ? (ready ? 'ok' : limited ? 'error' : 'warn') : 'muted'
  }`;

  if (connected && !ready) {
    el.loginBanner.classList.remove('hidden');
    el.loginBanner.classList.toggle('rate-limit', limited);
    el.loginAlternatives.classList.toggle('hidden', !limited);

    if (limited) {
      el.loginTitle.textContent = 'TikTok is blocking new login attempts';
      el.loginText.textContent = state.rateLimitMessage
        ? `TikTok answered: “${shortText(state.rateLimitMessage, 220)}”. That limit is set by TikTok, and pressing Retry will not clear it.`
        : 'TikTok is refusing new login attempts for now. That limit is set by TikTok, and pressing Retry will not clear it.';
    } else if (state.loggedIn) {
      el.loginTitle.textContent = 'TikTok has a saved session, but it is not accepted';
      el.loginText.textContent =
        'A TikTok cookie exists, but the Messages list did not load, so the login page is probably showing. Copy your Chrome login or paste cookies below, or sign in in the Chrome window. If a captcha, notification prompt or region dialog is blocking the page, handle it in Chrome.';
    } else {
      el.loginTitle.textContent = 'Sign in to TikTok';
      el.loginText.textContent =
        'Sign in in the Chrome window, or click “Copy my Chrome login” to reuse the TikTok login already saved in Chrome. No phone camera needed. The app continues automatically when your Messages list appears.';
    }
  } else {
    el.loginBanner.classList.add('hidden');
    el.loginBanner.classList.remove('rate-limit');
    el.loginAlternatives.classList.add('hidden');
    el.loginText.textContent = '';
  }

  el.conversationsCard.classList.toggle('disabled', !(connected && ready));
  el.mediaCard.classList.toggle('disabled', !(connected && ready && state.conversations.length));
  el.downloadCard.classList.toggle('disabled', !connected);

  el.conversationsStatus.textContent = !connected
    ? 'Not ready'
    : ready
      ? 'Ready'
      : state.rateLimited
        ? 'Login blocked'
        : 'Waiting for login';
  el.conversationsStatus.className = `status ${ready ? 'ok' : 'muted'}`;

  updateControls();
}

function updateControls() {
  const busy = state.busy;
  const connected = state.connected;
  const ready = state.ready;

  el.refreshBrowsers.disabled = busy;
  el.openAppBrowser.disabled = busy;
  el.importChrome.disabled = busy;
  el.pasteCookies.disabled = busy;
  el.chooseProfile.disabled = busy;
  el.focusBrowser.disabled = busy;
  el.retrySession.disabled = busy;
  el.loginImportChrome.disabled = busy;
  el.loginPasteCookies.disabled = busy;
  el.retrySession.textContent = state.rateLimited ? 'Check status' : 'Retry';

  el.loadConversations.disabled = busy || !ready;
  el.selectAllConversations.disabled = busy || !state.conversations.length;
  el.clearConversations.disabled = busy || !state.selectedUids.size;
  el.conversationSearch.disabled = busy || !state.conversations.length;

  el.scanMedia.disabled = busy || !ready || !state.selectedUids.size;
  el.selectAllMedia.disabled = busy || !state.media.length;
  el.clearMedia.disabled = busy || !state.selectedMedia.size;
  el.mediaFilters.forEach((button) => {
    button.disabled = busy || !state.media.length;
  });

  el.chooseFolder.disabled = busy;
  el.downloadSelected.disabled = busy || !state.selectedMedia.size || !state.saveDir;
  el.openFolder.disabled = busy || !state.downloadedOnce || !state.saveDir;

  el.downloadSelected.textContent = state.selectedMedia.size
    ? `Download ${state.selectedMedia.size} selected`
    : 'Download selected';

  document.querySelectorAll('.browser-use').forEach((button) => {
    button.disabled = busy;
  });

  el.cancelJob.classList.toggle('hidden', !busy);
  el.conversationCount.textContent = `${state.selectedUids.size} selected${
    state.conversations.length ? ` of ${state.conversations.length}` : ''
  }`;
  el.mediaCount.textContent = `${state.selectedMedia.size} selected${
    state.media.length ? ` of ${state.media.length}` : ''
  }`;
}

function renderBrowsers() {
  el.browserList.replaceChildren();

  if (!state.browsers.length) {
    const empty = document.createElement('div');
    empty.className = 'browser-empty';
    empty.textContent = state.ordinaryChrome
      ? 'Chrome is open, but Chrome does not allow tools to attach to a normal tab. Use "Open TikTok browser" for your saved profile, or close Chrome and click "Use my Chrome profile" to copy your normal Chrome login into the app\'s browser.'
      : 'No attachable Chrome window found. Use "Open TikTok browser" above. A normal Chrome window only appears here if it was started with remote debugging.';
    el.browserList.append(empty);
    return;
  }

  for (const endpoint of state.browsers) {
    const row = document.createElement('div');
    row.className = 'browser-row';
    if (state.endpoint === endpoint.url) row.classList.add('is-current');

    const info = document.createElement('div');
    info.className = 'browser-info';

    const name = document.createElement('div');
    name.className = 'browser-name';
    const nameText = document.createElement('span');
    nameText.textContent = endpoint.browser || 'Chrome';
    name.append(nameText);

    if (endpoint.appProfile) {
      const pill = document.createElement('span');
      pill.className = 'pill app';
      pill.textContent = 'App browser';
      name.append(pill);
    }

    if (endpoint.tabs?.some((tab) => /tiktok\.com/i.test(tab.url))) {
      const pill = document.createElement('span');
      pill.className = 'pill tiktok';
      pill.textContent = 'TikTok tab';
      name.append(pill);
    }

    const portPill = document.createElement('span');
    portPill.className = 'pill';
    try {
      portPill.textContent = `:${new URL(endpoint.url).port || '80'}`;
    } catch {
      portPill.textContent = endpoint.url;
    }
    name.append(portPill);

    const tabs = document.createElement('p');
    tabs.className = 'browser-tabs';
    if (endpoint.tabs?.length) {
      tabs.textContent = endpoint.tabs
        .slice(0, 3)
        .map((tab) => tab.title || tab.url)
        .join('  ·  ');
      if (endpoint.tabs.length > 3) tabs.textContent += `  ·  +${endpoint.tabs.length - 3} more`;
    } else {
      tabs.textContent = 'No open pages';
    }

    info.append(name, tabs);

    const button = document.createElement('button');
    button.className = 'btn small primary browser-use';
    button.textContent = state.endpoint === endpoint.url ? 'Connected' : 'Use this window';
    button.disabled = state.busy || state.endpoint === endpoint.url;
    button.addEventListener('click', () => useBrowser(endpoint));

    row.append(info, button);
    el.browserList.append(row);
  }
}

async function refreshBrowsers({ autoConnect = false } = {}) {
  if (state.busy) return;

  el.browserList.replaceChildren();
  const loading = document.createElement('div');
  loading.className = 'browser-empty';
  loading.textContent = 'Looking for open Chrome windows…';
  el.browserList.append(loading);

  try {
    const [browsers, ordinaryChrome] = await Promise.all([
      call(bridge.listBrowsers()),
      call(bridge.ordinaryChrome()),
    ]);
    state.browsers = browsers;
    state.ordinaryChrome = ordinaryChrome;
    renderBrowsers();

    if (autoConnect && !state.connected) {
      const appBrowser = state.browsers.find((endpoint) => endpoint.appProfile);
      if (appBrowser) {
        await useBrowser(appBrowser, { focusIfNotReady: false });
      }
    }
  } catch (err) {
    el.browserList.replaceChildren();
    const error = document.createElement('div');
    error.className = 'browser-empty';
    error.textContent = `Could not list browsers: ${err.message}`;
    el.browserList.append(error);
    showToast(err.message, 'error');
  }
}

async function useBrowser(endpoint, { focusIfNotReady = true } = {}) {
  if (state.busy) return;

  startBusy('connect', `Connecting to ${endpoint.browser || 'Chrome'}…`);
  try {
    await call(bridge.connect(endpoint.url, endpoint.browser));
    state.connected = true;
    state.endpoint = endpoint.url;
    state.browserLabel = endpoint.browser || 'Chrome';
    state.ready = false;
    state.loggedIn = false;
    state.conversations = [];
    state.selectedUids.clear();
    state.media = [];
    state.mediaById.clear();
    state.selectedMedia.clear();
    resetConversationUi();
    resetMediaUi();
    renderBrowsers();
    updateConnectionUi();

    const status = await call(bridge.status());
    applyStatus(status);

    if (focusIfNotReady && !status.ready) {
      await call(bridge.focusBrowser()).catch(() => {});
    }

    startStatusPolling();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    endBusy();
  }
}

async function openAppBrowser() {
  if (state.busy) return;

  startBusy('connect', 'Opening the TikTok browser…');
  try {
    const info = await call(bridge.openAppBrowser());
    state.connected = true;
    state.endpoint = info.endpoint;
    state.browserLabel = info.browser || 'Chrome';
    state.ready = false;
    state.loggedIn = false;
    state.conversations = [];
    state.selectedUids.clear();
    state.media = [];
    state.mediaById.clear();
    state.selectedMedia.clear();
    resetConversationUi();
    resetMediaUi();
    renderBrowsers();
    updateConnectionUi();

    const status = await call(bridge.status());
    applyStatus(status);

    if (!status.ready) {
      await call(bridge.focusBrowser()).catch(() => {});
    }

    startStatusPolling();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    endBusy();
  }

  if (state.connected) {
    await refreshBrowsers();
  }
}

function applyStatus(status) {
  if (!status.connected) {
    state.connected = false;
    state.ready = false;
    state.loggedIn = false;
    state.rateLimited = false;
    state.rateLimitMessage = '';
    state.endpoint = null;
    state.browserLabel = '';
    stopStatusPolling();
    updateConnectionUi();
    resetConversationUi();
    resetMediaUi();
    if (status.error) showToast(status.error, 'error');
    return;
  }

  state.connected = true;
  state.ready = Boolean(status.ready);
  state.loggedIn = Boolean(status.loggedIn);
  state.rateLimited = Boolean(status.rateLimited);
  state.rateLimitMessage = status.rateLimitMessage || '';
  if (status.endpoint) state.endpoint = status.endpoint;
  if (status.browser) state.browserLabel = status.browser;

  if (state.ready) stopStatusPolling();
  updateConnectionUi();
}

async function refreshStatus({ quiet = false } = {}) {
  if (!state.connected || state.statusInFlight) return;
  state.statusInFlight = true;

  try {
    const status = await call(bridge.status());
    applyStatus(status);
    if (!quiet && status.connected && status.ready && !status.loggedIn) {
      el.loginText.textContent = 'Your message list is visible, but TikTok does not report a session.';
    }
  } catch (err) {
    if (!quiet) showToast(err.message, 'error');
  } finally {
    state.statusInFlight = false;
  }
}

function startStatusPolling() {
  stopStatusPolling();
  state.pollTimer = setInterval(() => {
    if (!state.connected || state.ready || state.busy) return;
    refreshStatus({ quiet: true });
  }, 2000);
}

function stopStatusPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

async function retrySession() {
  if (state.busy) return;
  startBusy('session', 'Checking TikTok…');
  try {
    const status = await call(bridge.retrySession());
    applyStatus(status);
    startStatusPolling();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    endBusy();
  }
}

async function focusBrowser() {
  try {
    await call(bridge.focusBrowser());
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

function resetConversationUi() {
  state.conversations = [];
  state.selectedUids.clear();
  state.search = '';
  el.conversationSearch.value = '';
  el.conversationList.className = 'conversation-list placeholder';
  el.conversationList.textContent = 'Load your conversations to choose who to download from.';
  el.conversationsStatus.textContent = 'Not loaded';
  el.conversationsStatus.className = 'status muted';
  updateControls();
}

function filteredConversations() {
  const needle = state.search.trim().toLowerCase();
  if (!needle) return state.conversations;
  return state.conversations.filter((conversation) =>
    conversation.label.toLowerCase().includes(needle),
  );
}

function renderConversations() {
  el.conversationList.replaceChildren();
  const visible = filteredConversations();

  if (!state.conversations.length) {
    el.conversationList.className = 'conversation-list placeholder';
    el.conversationList.textContent = 'No conversations found.';
    updateControls();
    return;
  }

  if (!visible.length) {
    el.conversationList.className = 'conversation-list placeholder';
    el.conversationList.textContent = 'No conversations match your search.';
    updateControls();
    return;
  }

  el.conversationList.className = 'conversation-list';

  for (const conversation of visible) {
    const row = document.createElement('label');
    row.className = 'conv-row';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = state.selectedUids.has(conversation.uid);
    input.dataset.uid = conversation.uid;

    const name = document.createElement('span');
    name.className = 'conv-name';
    name.textContent = conversation.label;
    name.title = conversation.label;

    row.append(input, name);
    el.conversationList.append(row);
  }

  updateControls();
}

async function loadConversations() {
  if (state.busy) return;
  if (!state.connected || !state.ready) {
    showToast('Wait until your TikTok messages are visible.', 'error');
    return;
  }

  startBusy('conversations', 'Loading conversations…');
  state.selectedUids.clear();
  state.conversations = [];
  state.media = [];
  state.mediaById.clear();
  state.selectedMedia.clear();
  resetMediaUi();
  updateControls();

  try {
    const data = await call(bridge.listConversations());
    state.conversations = data.conversations || [];
    state.ready = true;
    el.conversationsStatus.textContent = formatCount(state.conversations.length, 'conversation');
    el.conversationsStatus.className = 'status ok';
    renderConversations();
    updateConnectionUi();

    if (!state.conversations.length) {
      showToast('No conversations were found.', 'error');
    } else {
      logLine(`Loaded ${formatCount(state.conversations.length, 'conversation')}.`);
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    endBusy();
  }
}

function toggleAllConversations(select) {
  const visible = filteredConversations();
  for (const conversation of visible) {
    if (select) state.selectedUids.add(conversation.uid);
    else state.selectedUids.delete(conversation.uid);
  }
  renderConversations();
  updateControls();
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

function mediaMatchesFilter(item) {
  if (state.mediaFilter === 'all') return true;
  if (state.mediaFilter === 'gif') return item.kind === 'gif' || item.kind === 'webp';
  return item.kind === state.mediaFilter;
}

function visibleMedia() {
  return state.media.filter(mediaMatchesFilter);
}

function resetMediaUi() {
  state.media = [];
  state.mediaById.clear();
  state.selectedMedia.clear();
  el.mediaList.className = 'media-grid placeholder';
  el.mediaList.textContent = 'Choose conversations, then click “Find media”.';
  el.mediaStatus.textContent = 'Not scanned';
  el.mediaStatus.className = 'status muted';
  hideProgress(el.mediaProgress);
  updateControls();
}

function kindLabel(kind) {
  if (kind === 'video') return 'Video';
  if (kind === 'gif') return 'GIF';
  if (kind === 'webp') return 'WebP / GIF';
  return 'Image';
}

function createMediaCard(item) {
  const card = document.createElement('label');
  card.className = 'media-card';
  card.dataset.id = item.id;
  if (state.selectedMedia.has(item.id)) card.classList.add('selected');

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.dataset.mediaId = item.id;
  input.checked = state.selectedMedia.has(item.id);

  const thumb = document.createElement('div');
  thumb.className = 'media-thumb';

  const img = document.createElement('img');
  img.loading = 'lazy';
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.src = item.url;
  img.addEventListener('error', () => {
    thumb.classList.add('missing');
    thumb.textContent = 'Preview unavailable';
    img.remove();
  });

  thumb.append(img);

  const meta = document.createElement('div');
  meta.className = 'media-meta';
  const conversation = document.createElement('span');
  conversation.className = 'media-conv';
  conversation.textContent = item.conversationLabel;
  conversation.title = item.conversationLabel;
  const kind = document.createElement('span');
  kind.className = 'media-kind';
  kind.textContent = kindLabel(item.kind);
  meta.append(conversation, kind);

  card.append(input, thumb, meta);
  return card;
}

function renderMedia({ keepScroll = false } = {}) {
  const scrollTop = keepScroll ? el.mediaList.scrollTop : 0;
  el.mediaList.replaceChildren();

  if (!state.media.length) {
    el.mediaList.className = 'media-grid placeholder';
    el.mediaList.textContent = 'No media found in the selected conversations.';
    updateControls();
    return;
  }

  const visible = visibleMedia();
  if (!visible.length) {
    el.mediaList.className = 'media-grid placeholder';
    el.mediaList.textContent = 'No items match this filter.';
    updateControls();
    return;
  }

  el.mediaList.className = 'media-grid';
  const fragment = document.createDocumentFragment();
  for (const item of visible) fragment.append(createMediaCard(item));
  el.mediaList.append(fragment);
  el.mediaList.scrollTop = scrollTop;

  updateControls();
}

function mediaKindCounts() {
  const counts = { image: 0, gif: 0, webp: 0, video: 0 };
  for (const item of state.media) counts[item.kind] = (counts[item.kind] || 0) + 1;
  return counts;
}

async function scanMedia() {
  if (state.busy) return;
  if (!state.selectedUids.size) {
    showToast('Select at least one conversation.', 'error');
    return;
  }

  startBusy('scan', 'Finding media…');
  state.media = [];
  state.mediaById.clear();
  state.selectedMedia.clear();
  el.mediaList.className = 'media-grid placeholder';
  el.mediaList.textContent = 'Scanning…';
  el.mediaStatus.textContent = 'Scanning';
  el.mediaStatus.className = 'status warn';
  setIndeterminateProgress(el.mediaProgress, 'Preparing conversations…');
  updateControls();

  try {
    const data = await call(bridge.scanMedia([...state.selectedUids]));

    state.media = [];
    state.mediaById.clear();
    for (const item of data.items || []) {
      if (state.mediaById.has(item.id)) continue;
      state.mediaById.set(item.id, item);
      state.media.push(item);
    }

    renderMedia();

    const counts = mediaKindCounts();
    el.mediaStatus.textContent = formatCount(state.media.length, 'file');
    el.mediaStatus.className = `status ${state.media.length ? 'ok' : 'muted'}`;
    hideProgress(el.mediaProgress);

    if (!state.media.length) {
      showToast('No media was found in the selected conversations.', 'error');
    } else {
      logLine(
        `Found ${formatCount(state.media.length, 'media file')} (${counts.image} images, ` +
          `${counts.gif + counts.webp} GIFs/WebP, ${counts.video} videos).`,
      );
    }

    if (data.missing?.length) {
      logLine(
        `${formatCount(data.missing.length, 'selected conversation')} could not be found in the list.`,
        'warn',
      );
    }
    if (data.canceled) logLine('Scan canceled; showing partial results.', 'warn');
  } catch (err) {
    hideProgress(el.mediaProgress);
    el.mediaList.className = 'media-grid placeholder';
    el.mediaList.textContent = 'Scan failed.';
    showToast(err.message, 'error');
  } finally {
    endBusy();
  }
}

function setMediaFilter(filter) {
  state.mediaFilter = filter;
  el.mediaFilters.forEach((button) => {
    button.classList.toggle('active', button.dataset.filter === filter);
  });
  renderMedia();
}

function applyMediaSelectionUi() {
  for (const card of el.mediaList.querySelectorAll('.media-card')) {
    const id = card.dataset.id;
    const selected = state.selectedMedia.has(id);
    card.classList.toggle('selected', selected);
    const input = card.querySelector('input');
    if (input) input.checked = selected;
  }
  updateControls();
}

function selectVisibleMedia(select) {
  const visible = visibleMedia();
  for (const item of visible) {
    if (select) state.selectedMedia.add(item.id);
    else state.selectedMedia.delete(item.id);
  }
  applyMediaSelectionUi();
  updateControls();
}

// ---------------------------------------------------------------------------
// Save / download
// ---------------------------------------------------------------------------

function renderSavePath() {
  el.savePath.textContent = state.saveDir || 'No folder selected';
  el.savePath.title = state.saveDir || 'No folder selected';
  updateControls();
}

async function chooseFolder() {
  if (state.busy) return;
  try {
    const folder = await call(bridge.chooseFolder(state.saveDir || undefined));
    if (!folder) return;
    state.saveDir = folder;
    rememberSavedDir(folder);
    renderSavePath();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function downloadSelected() {
  if (state.busy) return;
  if (!state.selectedMedia.size) {
    showToast('Select at least one file.', 'error');
    return;
  }
  if (!state.saveDir) {
    showToast('Choose a save folder first.', 'error');
    return;
  }

  startBusy('download', 'Downloading selected media…');
  clearLog();
  setProgress(el.downloadProgress, 0, `0 / ${state.selectedMedia.size}`);
  let lastConversation = '';

  try {
    const data = await call(bridge.download([...state.selectedMedia], state.saveDir));
    state.downloadedOnce = true;
    state.saveDir = data.destination || state.saveDir;
    rememberSavedDir(state.saveDir);
    renderSavePath();

    const totals = data.totals || {};
    setProgress(
      el.downloadProgress,
      100,
      `${totals.total || state.selectedMedia.size} / ${totals.total || state.selectedMedia.size}`,
    );

    logLine(
      `Done: ${totals.downloaded || 0} new, ${totals.copied || 0} copied locally, ` +
        `${totals.skipped || 0} already existed, ${totals.failed || 0} failed.`,
      totals.failed ? 'warn' : 'ok',
    );
    el.downloadStatus.textContent = 'Download complete';
    el.downloadStatus.className = 'status ok';

    if (data.canceled) {
      showToast('Download canceled. Files already saved were kept.');
    } else {
      showToast('Download complete.', 'success');
    }

    if (!totals.downloaded && !totals.copied && !totals.failed) {
      logLine('All selected files were already saved; nothing was downloaded again.');
    }
  } catch (err) {
    hideProgress(el.downloadProgress);
    el.downloadStatus.textContent = 'Download failed';
    el.downloadStatus.className = 'status warn';
    logLine(err.message, 'error');
    showToast(err.message, 'error');
  } finally {
    endBusy();
  }
}

async function openFolder() {
  if (!state.saveDir) return;
  try {
    await call(bridge.openFolder(state.saveDir));
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// WhatsApp sticker maker
// ---------------------------------------------------------------------------

function switchTab(name) {
  for (const button of el.appTabs) {
    const active = button.dataset.tab === name;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  }
  for (const panel of el.tabPanels) {
    panel.classList.toggle('active', panel.id === `tab-${name}`);
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function stickerLogLine(message, tone = '') {
  const line = document.createElement('div');
  if (tone) line.className = tone;
  line.textContent = message;
  el.stickerLog.append(line);
  while (el.stickerLog.childElementCount > 200) {
    el.stickerLog.firstElementChild.remove();
  }
  el.stickerLog.scrollTop = el.stickerLog.scrollHeight;
}

function renderStickerDestination() {
  el.stickerSavePath.textContent = state.stickerDest || 'No folder selected';
  el.stickerSavePath.title = state.stickerDest || 'No folder selected';
}

function updateStickerControls() {
  const busy = state.stickerBusy;
  const valid = state.stickerResults.filter((result) => !result.error);
  const selected = state.selectedStickers.size;

  el.stickerAddFiles.disabled = busy;
  el.stickerAddFolder.disabled = busy;
  el.stickerAddDownloaded.disabled = busy;
  el.stickerClear.disabled = busy || !state.stickerFiles.length;
  el.stickerPackName.disabled = busy;
  el.stickerAuthor.disabled = busy;
  el.stickerFit.disabled = busy;
  el.stickerChooseFolder.disabled = busy;

  el.stickerConvert.disabled = busy || !state.stickerFiles.length;
  el.stickerCancel.classList.toggle('hidden', !busy);
  el.stickerCancel.disabled = !busy;

  el.stickerSelectAll.disabled = busy || !valid.length;
  el.stickerSelectNone.disabled = busy || !valid.length;

  el.stickerExport.disabled = busy || !selected || !state.stickerDest || !valid.length;
  el.stickerOpenFolder.disabled = busy || !state.stickerLastFolder;

  el.stickerSourceStatus.textContent = state.stickerFiles.length
    ? formatCount(state.stickerFiles.length, 'file')
    : 'No files';
  el.stickerPackStatus.textContent = busy
    ? 'Working…'
    : state.stickerResults.length
      ? formatCount(valid.length, 'sticker')
      : 'Not converted';

  const failed = state.stickerResults.filter((result) => result.error).length;
  el.stickerResultsStatus.textContent = state.stickerResults.length
    ? `${valid.length} ready${failed ? ` · ${failed} failed` : ''} · ${selected} selected`
    : '—';

  el.stickerExportStatus.textContent = state.stickerLastFolder
    ? 'Pack exported'
    : state.stickerDest
      ? 'Ready to export'
      : 'Choose a folder';
  el.stickerExportStatus.className = `status ${
    state.stickerLastFolder ? 'ok' : state.stickerDest ? 'muted' : 'muted'
  }`;

  updateDownloadedPickerControls();
}

function renderStickerFiles() {
  el.stickerFileList.replaceChildren();

  if (!state.stickerFiles.length) {
    el.stickerFileList.className = 'sticker-file-list placeholder';
    el.stickerFileList.textContent = 'No source files selected.';
    updateStickerControls();
    return;
  }

  el.stickerFileList.className = 'sticker-file-list';

  for (const file of state.stickerFiles) {
    const row = document.createElement('div');
    row.className = 'sticker-file-row';

    const icon = document.createElement('span');
    icon.className = 'sticker-file-icon';
    icon.textContent = (file.ext || '').replace('.', '').slice(0, 4) || 'IMG';

    const name = document.createElement('span');
    name.className = 'sticker-file-name';
    name.textContent = file.conversation
      ? `${file.conversation} · ${file.name}`
      : file.name;
    name.title = file.path;

    const meta = document.createElement('span');
    meta.className = 'sticker-file-meta';
    meta.textContent = formatBytes(file.bytes);

    const remove = document.createElement('button');
    remove.className = 'sticker-remove';
    remove.type = 'button';
    remove.title = 'Remove';
    remove.setAttribute('aria-label', `Remove ${file.name}`);
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      if (state.stickerBusy) return;
      state.stickerFiles = state.stickerFiles.filter((entry) => entry.path !== file.path);
      renderStickerFiles();
    });

    row.append(icon, name, meta, remove);
    el.stickerFileList.append(row);
  }

  updateStickerControls();
}

function renderStickerResults() {
  el.stickerResults.replaceChildren();

  if (!state.stickerResults.length) {
    el.stickerResults.className = 'sticker-grid placeholder';
    el.stickerResults.textContent = 'Convert images to preview stickers here.';
    updateStickerControls();
    return;
  }

  el.stickerResults.className = 'sticker-grid';

  for (const result of state.stickerResults) {
    const card = document.createElement('label');
    card.className = 'sticker-card';
    card.dataset.id = result.id;
    if (result.error) card.classList.add('error');
    if (state.selectedStickers.has(result.id)) card.classList.add('selected');

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.stickerId = result.id;
    input.checked = state.selectedStickers.has(result.id);
    input.disabled = Boolean(result.error);

    const thumb = document.createElement('div');
    thumb.className = 'sticker-thumb';

    if (result.error || !result.previewUrl) {
      thumb.classList.add('missing');
      thumb.textContent = result.error ? shortText(result.error, 90) : 'No preview';
    } else {
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = result.previewUrl;
      img.addEventListener('error', () => {
        thumb.classList.add('missing');
        thumb.textContent = 'Preview unavailable';
        img.remove();
      });
      thumb.append(img);
    }

    const meta = document.createElement('div');
    meta.className = 'sticker-meta';

    const name = document.createElement('span');
    name.className = 'sticker-name';
    name.textContent = result.sourceName;
    name.title = result.sourceName;

    const size = document.createElement('span');
    size.className = 'sticker-size';
    if (result.error) {
      size.textContent = 'Not converted';
    } else {
      size.append(
        document.createTextNode(formatBytes(result.bytes)),
        document.createTextNode(' · '),
      );
      const badge = document.createElement('span');
      badge.className = 'pill';
      badge.textContent = result.animated ? 'Animated' : 'Static';
      size.append(badge);
    }

    meta.append(name, size);
    card.append(input, thumb, meta);
    el.stickerResults.append(card);
  }

  updateStickerControls();
}

function addStickerFiles(files) {
  if (!Array.isArray(files) || !files.length) return;
  const existing = new Set(state.stickerFiles.map((file) => file.path));
  let added = 0;

  for (const file of files) {
    if (!file?.path || existing.has(file.path)) continue;
    if (state.stickerFiles.length + added >= 300) break;
    existing.add(file.path);
    state.stickerFiles.push(file);
    added++;
  }

  renderStickerFiles();
  if (added) stickerLogLine(`Added ${formatCount(added, 'file')}.`);
  if (files.length && added === 0) showToast('Those files are already in the list.');
}

async function addStickerFilesFromDialog() {
  if (state.stickerBusy) return;
  try {
    const data = await call(bridge.pickStickerFiles());
    addStickerFiles(data.files);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function addStickerFolder() {
  if (state.stickerBusy) return;
  try {
    const data = await call(bridge.pickStickerFolder());
    addStickerFiles(data.files);
    if (data.truncated) {
      showToast('The folder had more than 300 files; only the first 300 were added.', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function filteredDownloadedFiles() {
  const needle = state.downloadedSearch.trim().toLowerCase();
  if (!needle) return state.downloadedFiles;
  return state.downloadedFiles.filter(
    (file) =>
      file.conversation.toLowerCase().includes(needle) ||
      file.name.toLowerCase().includes(needle),
  );
}

function updateDownloadedPickerControls() {
  const busy = state.stickerBusy;
  const visible = filteredDownloadedFiles();
  el.downloadedSelectAll.disabled = busy || !visible.length;
  el.downloadedSelectNone.disabled = busy || !state.downloadedSelected.size;
  el.downloadedAdd.disabled = busy || !state.downloadedSelected.size;
  el.downloadedCount.textContent = state.downloadedFiles.length
    ? `${state.downloadedSelected.size} selected · ${visible.length} shown`
    : '';
}

function renderDownloadedPicker() {
  el.downloadedList.replaceChildren();
  const visible = filteredDownloadedFiles();

  if (!state.downloadedFiles.length) {
    el.downloadedList.className = 'downloaded-list placeholder';
    el.downloadedList.textContent =
      'No downloaded TikTok media with a manifest was found in this folder. Use "Add files" or "Add folder" instead.';
    updateDownloadedPickerControls();
    return;
  }

  if (!visible.length) {
    el.downloadedList.className = 'downloaded-list placeholder';
    el.downloadedList.textContent = 'No downloaded media matches this search.';
    updateDownloadedPickerControls();
    return;
  }

  el.downloadedList.className = 'downloaded-list';

  for (const file of visible) {
    const row = document.createElement('label');
    row.className = 'downloaded-row';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.path = file.path;
    input.checked = state.downloadedSelected.has(file.path);

    const thumb = document.createElement('img');
    thumb.className = 'downloaded-thumb';
    thumb.alt = '';
    thumb.loading = 'lazy';
    thumb.src = file.previewUrl;
    thumb.addEventListener('error', () => {
      thumb.style.visibility = 'hidden';
    });

    const info = document.createElement('div');
    info.className = 'downloaded-info';
    const name = document.createElement('span');
    name.className = 'downloaded-name';
    name.textContent = file.conversation;
    name.title = file.conversation;
    const detail = document.createElement('span');
    detail.className = 'downloaded-file';
    detail.textContent = `${file.name} · ${formatBytes(file.bytes)}`;
    detail.title = file.path;
    info.append(name, detail);

    row.append(input, thumb, info);
    el.downloadedList.append(row);
  }

  updateDownloadedPickerControls();
}

async function openDownloadedPicker() {
  if (state.stickerBusy) return;

  state.downloadedSelected.clear();
  state.downloadedSearch = '';
  el.downloadedSearch.value = '';
  el.downloadedPicker.classList.remove('hidden');
  el.downloadedList.className = 'downloaded-list placeholder';
  el.downloadedList.textContent = 'Looking for downloaded TikTok media…';
  el.downloadedSummary.textContent = '';
  updateDownloadedPickerControls();

  try {
    const data = await call(bridge.listDownloadedStickerMedia());
    state.downloadedFiles = data.files || [];
    el.downloadedSummary.textContent = data.folder ? `from ${data.folder}` : '';
    if (data.truncated) {
      showToast('Showing the first 300 downloaded media files.', 'error');
    }
    renderDownloadedPicker();
  } catch (err) {
    el.downloadedList.className = 'downloaded-list placeholder';
    el.downloadedList.textContent = err.message;
    showToast(err.message, 'error');
  }
}

function closeDownloadedPicker() {
  el.downloadedPicker.classList.add('hidden');
}

function addSelectedDownloaded() {
  const selected = state.downloadedFiles.filter((file) =>
    state.downloadedSelected.has(file.path),
  );
  if (!selected.length) return;

  addStickerFiles(
    selected.map((file) => ({
      path: file.path,
      name: file.name,
      ext: file.ext,
      bytes: file.bytes,
      conversation: file.conversation,
    })),
  );

  state.downloadedSelected.clear();
  closeDownloadedPicker();
  updateDownloadedPickerControls();
}

function clearStickers() {
  if (state.stickerBusy) return;
  state.stickerFiles = [];
  state.stickerResults = [];
  state.selectedStickers.clear();
  state.stickerLastFolder = '';
  el.stickerProgress.classList.add('hidden');
  el.stickerExportStatus.textContent = 'Choose a folder';
  renderStickerFiles();
  renderStickerResults();
  updateStickerControls();
}

async function convertStickers() {
  if (state.stickerBusy || !state.stickerFiles.length) return;

  state.stickerBusy = true;
  state.stickerResults = [];
  state.selectedStickers.clear();
  state.stickerLastFolder = '';
  closeDownloadedPicker();
  renderStickerResults();
  setProgress(el.stickerProgress, 0, 'Preparing…');
  updateStickerControls();

  try {
    const data = await call(
      bridge.convertStickers(
        state.stickerFiles.map((file) => file.path),
        { fit: el.stickerFit.value },
      ),
    );

    state.stickerResults = data.results || [];
    state.selectedStickers = new Set(
      state.stickerResults.filter((result) => !result.error).map((result) => result.id),
    );
    renderStickerResults();

    const valid = state.stickerResults.filter((result) => !result.error).length;
    const failed = state.stickerResults.length - valid;
    setProgress(
      el.stickerProgress,
      100,
      `${valid} ready${failed ? `, ${failed} failed` : ''}`,
    );

    if (valid) {
      showToast(`${formatCount(valid, 'sticker')} ready.`, 'success');
      stickerLogLine(`Converted ${formatCount(valid, 'sticker')}.`);
    } else {
      showToast('No stickers could be made from these files.', 'error');
    }
    if (data.canceled) stickerLogLine('Conversion canceled; showing partial results.', 'warn');
  } catch (err) {
    el.stickerProgress.classList.add('hidden');
    showToast(err.message, 'error');
    stickerLogLine(err.message, 'error');
  } finally {
    state.stickerBusy = false;
    updateStickerControls();
  }
}

async function cancelStickers() {
  try {
    await call(bridge.cancelStickers());
    stickerLogLine('Cancelling after the current file…', 'warn');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function chooseStickerDestination() {
  if (state.stickerBusy) return;
  try {
    const folder = await call(bridge.chooseStickerFolder());
    if (!folder) return;
    state.stickerDest = folder;
    state.stickerLastFolder = '';
    renderStickerDestination();
    updateStickerControls();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function exportStickerPack() {
  if (state.stickerBusy) return;
  if (!state.selectedStickers.size) {
    showToast('Select at least one sticker.', 'error');
    return;
  }
  if (!state.stickerDest) {
    showToast('Choose an export folder first.', 'error');
    return;
  }

  state.stickerBusy = true;
  updateStickerControls();

  try {
    const data = await call(
      bridge.exportStickers({
        destination: state.stickerDest,
        packName: el.stickerPackName.value,
        author: el.stickerAuthor.value,
        ids: [...state.selectedStickers],
      }),
    );

    state.stickerLastFolder = data.folder;
    stickerLogLine(
      `Saved ${formatCount(data.count, 'sticker')}${
        data.animated ? ` (${formatCount(data.animated, 'animated')})` : ''
      }.`,
      'ok',
    );
    stickerLogLine(`Pack: ${data.packPath}`);
    showToast('Sticker pack saved.', 'success');
    updateStickerControls();
  } catch (err) {
    showToast(err.message, 'error');
    stickerLogLine(err.message, 'error');
  } finally {
    state.stickerBusy = false;
    updateStickerControls();
  }
}

async function openStickerFolder() {
  if (!state.stickerLastFolder) return;
  try {
    await call(bridge.openFolder(state.stickerLastFolder));
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Progress events
// ---------------------------------------------------------------------------

function handleProgress(event) {
  if (!event || !event.phase) return;

  switch (event.phase) {
    case 'conversations':
      el.conversationsStatus.textContent = `Found ${formatCount(event.count, 'conversation')}…`;
      el.conversationsStatus.className = 'status warn';
      break;

    case 'scan-chat':
      setIndeterminateProgress(
        el.mediaProgress,
        `Scanning ${event.scanned}/${event.total}: ${event.conversation}`,
      );
      break;

    case 'scan-items': {
      const fresh = [];
      for (const item of event.items || []) {
        if (state.mediaById.has(item.id)) continue;
        state.mediaById.set(item.id, item);
        state.media.push(item);
        fresh.push(item);
      }
      if (fresh.length) {
        if (el.mediaList.classList.contains('placeholder')) {
          el.mediaList.className = 'media-grid';
          el.mediaList.replaceChildren();
        }
        const fragment = document.createDocumentFragment();
        for (const item of fresh) {
          if (mediaMatchesFilter(item)) fragment.append(createMediaCard(item));
        }
        el.mediaList.append(fragment);
        updateControls();
      }
      el.mediaStatus.textContent = formatCount(state.media.length, 'file');
      el.mediaStatus.className = 'status ok';
      break;
    }

    case 'scan-error':
      logLine(`${event.conversation}: ${event.message}`, 'warn');
      break;

    case 'download-chat':
      lastConversation = event.conversation || '';
      setProgress(
        el.downloadProgress,
        event.total ? (event.completed / event.total) * 100 : 0,
        `${event.completed || 0} / ${event.total || 0} · ${event.conversation || ''}`,
      );
      logLine(
        `Downloading from ${event.conversation} (${event.groupIndex}/${event.groups})…`,
      );
      break;

    case 'download-file':
      setProgress(
        el.downloadProgress,
        event.total ? (event.completed / event.total) * 100 : 0,
        `${event.completed} / ${event.total} · ${lastConversation}`,
      );
      if (event.status === 'failed') {
        logLine(`${event.conversation}: one file failed.`, 'warn');
      }
      break;

    case 'download-chat-done': {
      const stats = event.stats || {};
      logLine(
        `${event.conversation}: ${stats.downloaded || 0} new, ${stats.copied || 0} copied, ` +
          `${stats.skipped || 0} existed, ${stats.failed || 0} failed.`,
        stats.failed ? 'warn' : '',
      );
      break;
    }

    case 'metadata':
      logLine(
        `Metadata saved in ${event.destination} (metadata.json / metadata.csv).`,
      );
      break;

    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Events / init
// ---------------------------------------------------------------------------

async function importChromeProfile() {
  if (state.busy) return;

  startBusy('import', 'Copying your Chrome profile…');
  let copied = false;
  try {
    const result = await call(bridge.importChromeProfile());
    const folder = typeof result === 'string' ? result : result?.folder;
    if (!folder) throw new Error('The Chrome profile could not be copied.');
    el.profileLine.textContent = result?.profile
      ? `Browser profile: ${folder} (${result.profile})`
      : `Browser profile: ${folder}`;
    el.profileLine.title = folder;
    copied = true;
    showToast(
      result?.profile
        ? `Copied the "${result.profile}" Chrome profile. Opening it…`
        : 'Chrome profile copied. Opening it…',
      'success',
    );
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    endBusy();
  }

  if (copied) await openAppBrowser();
}

async function chooseProfile() {
  if (state.busy) return;
  try {
    const folder = await call(bridge.chooseProfile());
    if (!folder) return;
    el.profileLine.textContent = `Browser profile: ${folder}`;
    el.profileLine.title = folder;
    showToast('Profile set. Use "Open TikTok browser" to launch it.');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openCookieDialog() {
  if (!state.connected) {
    showToast('Open the TikTok browser first, then paste cookies.', 'error');
    return;
  }
  el.cookieInput.value = '';
  el.cookieDialog.showModal();
  el.cookieInput.focus();
}

async function importCookiesFromDialog() {
  const raw = el.cookieInput.value.trim();
  if (!raw) {
    showToast('Paste the Cookie header or a JSON export first.', 'error');
    return;
  }

  el.cookieImport.disabled = true;
  el.cookieImport.textContent = 'Importing…';
  try {
    const status = await call(bridge.importCookies(raw));
    el.cookieInput.value = '';
    el.cookieDialog.close();
    applyStatus(status);
    startStatusPolling();
    if (status.ready) {
      showToast('Cookies imported — your messages are loaded.', 'success');
    } else if (status.loggedIn) {
      showToast('Cookies imported. Waiting for the message list…');
    } else {
      showToast('Cookies were added, but TikTok did not accept the session.', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    el.cookieImport.disabled = false;
    el.cookieImport.textContent = 'Import cookies';
  }
}

function handleStickerProgress(event) {
  if (!event) return;

  if (event.phase === 'start') {
    const percent = event.total ? ((event.index - 1) / event.total) * 100 : 0;
    setProgress(
      el.stickerProgress,
      percent,
      `Converting ${event.index}/${event.total}: ${event.name}`,
    );
    return;
  }

  if (event.phase === 'result' && event.result) {
    const result = event.result;
    if (!state.stickerResults.some((entry) => entry.id === result.id)) {
      state.stickerResults.push(result);
    }
    if (!result.error) state.selectedStickers.add(result.id);
    renderStickerResults();
    const percent = event.total ? (event.index / event.total) * 100 : 0;
    setProgress(el.stickerProgress, percent, `${event.index}/${event.total} processed`);
  }
}

function wireEvents() {
  for (const button of el.appTabs) {
    button.addEventListener('click', () => switchTab(button.dataset.tab));
  }

  el.refreshBrowsers.addEventListener('click', () => refreshBrowsers());
  el.openAppBrowser.addEventListener('click', openAppBrowser);
  el.importChrome.addEventListener('click', importChromeProfile);
  el.pasteCookies.addEventListener('click', openCookieDialog);
  el.cookieCancel.addEventListener('click', () => el.cookieDialog.close());
  el.cookieImport.addEventListener('click', importCookiesFromDialog);
  el.chooseProfile.addEventListener('click', chooseProfile);
  el.focusBrowser.addEventListener('click', focusBrowser);
  el.loginImportChrome.addEventListener('click', importChromeProfile);
  el.loginPasteCookies.addEventListener('click', openCookieDialog);
  el.retrySession.addEventListener('click', retrySession);

  el.loadConversations.addEventListener('click', loadConversations);
  el.selectAllConversations.addEventListener('click', () => toggleAllConversations(true));
  el.clearConversations.addEventListener('click', () => {
    state.selectedUids.clear();
    renderConversations();
  });
  el.conversationSearch.addEventListener('input', () => {
    state.search = el.conversationSearch.value;
    renderConversations();
  });
  el.conversationList.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-uid]');
    if (!input) return;
    if (input.checked) state.selectedUids.add(input.dataset.uid);
    else state.selectedUids.delete(input.dataset.uid);
    updateControls();
  });

  el.scanMedia.addEventListener('click', scanMedia);
  el.mediaFilters.forEach((button) => {
    button.addEventListener('click', () => setMediaFilter(button.dataset.filter));
  });
  el.selectAllMedia.addEventListener('click', () => selectVisibleMedia(true));
  el.clearMedia.addEventListener('click', () => {
    state.selectedMedia.clear();
    applyMediaSelectionUi();
  });
  el.mediaList.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-media-id]');
    if (!input) return;
    if (input.checked) state.selectedMedia.add(input.dataset.mediaId);
    else state.selectedMedia.delete(input.dataset.mediaId);
    const card = input.closest('.media-card');
    if (card) card.classList.toggle('selected', input.checked);
    updateControls();
  });

  el.chooseFolder.addEventListener('click', chooseFolder);
  el.downloadSelected.addEventListener('click', downloadSelected);
  el.openFolder.addEventListener('click', openFolder);

  el.cancelJob.addEventListener('click', async () => {
    try {
      await call(bridge.cancelJob());
      showToast('Cancelling after the current item…');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  el.stickerAddFiles.addEventListener('click', addStickerFilesFromDialog);
  el.stickerAddFolder.addEventListener('click', addStickerFolder);
  el.stickerAddDownloaded.addEventListener('click', openDownloadedPicker);
  el.downloadedClose.addEventListener('click', closeDownloadedPicker);
  el.downloadedSearch.addEventListener('input', () => {
    state.downloadedSearch = el.downloadedSearch.value;
    renderDownloadedPicker();
  });
  el.downloadedList.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-path]');
    if (!input) return;
    if (input.checked) state.downloadedSelected.add(input.dataset.path);
    else state.downloadedSelected.delete(input.dataset.path);
    updateDownloadedPickerControls();
  });
  el.downloadedSelectAll.addEventListener('click', () => {
    for (const file of filteredDownloadedFiles()) {
      state.downloadedSelected.add(file.path);
    }
    renderDownloadedPicker();
  });
  el.downloadedSelectNone.addEventListener('click', () => {
    state.downloadedSelected.clear();
    renderDownloadedPicker();
  });
  el.downloadedAdd.addEventListener('click', addSelectedDownloaded);
  el.stickerClear.addEventListener('click', clearStickers);
  el.stickerConvert.addEventListener('click', convertStickers);
  el.stickerCancel.addEventListener('click', cancelStickers);
  el.stickerChooseFolder.addEventListener('click', chooseStickerDestination);
  el.stickerExport.addEventListener('click', exportStickerPack);
  el.stickerOpenFolder.addEventListener('click', openStickerFolder);

  el.stickerSelectAll.addEventListener('click', () => {
    state.selectedStickers = new Set(
      state.stickerResults.filter((result) => !result.error).map((result) => result.id),
    );
    renderStickerResults();
  });
  el.stickerSelectNone.addEventListener('click', () => {
    state.selectedStickers.clear();
    renderStickerResults();
  });
  el.stickerResults.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-sticker-id]');
    if (!input) return;
    if (input.checked) state.selectedStickers.add(input.dataset.stickerId);
    else state.selectedStickers.delete(input.dataset.stickerId);
    const card = input.closest('.sticker-card');
    if (card) card.classList.toggle('selected', input.checked);
    updateStickerControls();
  });

  bridge.onProgress(handleProgress);
  bridge.onStickerProgress(handleStickerProgress);
}

async function init() {
  wireEvents();

  try {
    const info = await call(bridge.init());
    state.saveDir = readSavedDir() || info.saveDir || '';
    renderSavePath();
    state.stickerDest = info.stickerDestination || '';
    renderStickerDestination();
    renderStickerFiles();
    renderStickerResults();
    updateStickerControls();
    el.version.textContent = info.version ? `v${info.version}` : '';
    el.footerStatus.textContent = 'Not connected';
    if (info.profileDir) {
      el.profileLine.textContent = `Browser profile: ${info.profileDir}`;
      el.profileLine.title = info.profileDir;
    }

    if (!info.chromeFound) {
      showToast(
        'Chrome/Edge was not found. Install Google Chrome to open the TikTok browser.',
        'error',
      );
    }

    await refreshBrowsers({ autoConnect: true });
    updateConnectionUi();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

document.addEventListener('DOMContentLoaded', init);
