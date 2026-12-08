#!/usr/bin/env node
/**
 * TikTok DM media downloader.
 *
 * Opens TikTok's web messages page in a real browser (Playwright), walks every
 * conversation, scrolls the history back to the beginning, and saves images,
 * GIFs and stickers into one folder per conversation.
 *
 * You must be logged in to TikTok in the browser it opens. The session is kept
 * in a local profile directory (./.tiktok-profile) so you only log in once.
 *
 * Usage: node download-dms.js --help
 */

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import process from 'node:process';
import readline from 'node:readline/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const execFileAsync = promisify(execFile);

// Overridable for local integration tests only.
const MESSAGES_URL = process.env.TIKTOK_DM_URL || 'https://www.tiktok.com/messages';

// TikTok changes its markup from time to time. If the script cannot find your
// conversations or messages, these are the lists to update. The first selector
// that matches something wins.
const THREAD_ITEM_SELECTORS = [
  '[data-e2e="dm-new-conversation-item"]',
  '[data-e2e="dm-conversation-item"]',
  '[data-e2e="conversation-item"]',
  '[data-e2e*="conversation-item"]',
  '[data-e2e="dm-new-conversation-list"] [role="button"]',
  '[data-e2e="dm-conversation-list"] [role="button"]',
  '[data-e2e*="conversation"] a[href]',
  'a[href*="/messages/"]',
];

const CONVERSATION_LIST_SELECTORS = [
  '[data-e2e="dm-new-conversation-list"]',
  '[data-e2e="dm-conversation-list"]',
  '[data-e2e="conversation-list"]',
  '[data-e2e="dm-conversation-panel"]',
];

const MESSAGE_LIST_SELECTORS = [
  '[data-e2e="dm-new-message-list"]',
  '[data-e2e="dm-message-list"]',
  '[data-e2e="message-list"]',
  '[data-e2e="dm-chat-room"] [role="log"]',
  '[data-e2e="dm-chat-room"]',
  '[role="log"]',
];

const IM_API_RE = /\/api\/im\/|im-api\.tiktok\.com|\/api\/(chat|dm|message)\//i;
const THREAD_LIST_RE = /\/api\/im\/(thread|conversation)s?\/list|\/(thread|conversation)s?\/list/i;
const BLOCKED_MEDIA_URL_RE = /(avatar|avt-|emoji|profile_?pic|\/icon\/|favicon|sprite)/i;
const SKIP_KEY_RE = /avatar|profile_?pic|emoji|icon|badge|cover/i;

// A tab that has not loaded anything yet. Reusing it avoids opening a second
// TikTok tab next to the one the browser was started with.
const BLANK_PAGE_RE =
  /^(?:about:blank|chrome:\/\/newtab|chrome:\/\/new-tab-page\/?|edge:\/\/newtab|edge:\/\/new-tab-page\/?)/i;

// TikTok blocks sign-in after a burst of failed attempts. The wording changes
// per language, so match the specific phrases instead of a bare "try later".
const RATE_LIMIT_MARKERS = [
  { source: 'n[uú]mero m[aá]ximo de tentativas', flags: 'i' },
  { source: 'm[aá]ximo de tentativas atingido', flags: 'i' },
  { source: 'demasiados intentos', flags: 'i' },
  { source: 'n[uú]mero m[aá]ximo de intentos', flags: 'i' },
  { source: 'too many (?:login|sign[- ]?in)? ?attempts', flags: 'i' },
  { source: 'maximum number of (?:login|sign[- ]?in)? ?attempts', flags: 'i' },
  { source: 'too many attempts', flags: 'i' },
  { source: 'trop de tentatives', flags: 'i' },
  { source: 'zu viele versuche', flags: 'i' },
  { source: '尝试次数过多|操作过于频繁', flags: 'i' },
];

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'heic']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v']);
const CONTENT_TYPE_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/heic': 'heic',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

const HELP = `
TikTok DM media downloader

Opens TikTok's web messages page, scrolls every conversation to the top and
downloads the images, GIFs and stickers it finds. Your login is stored in a
local browser profile, never in this script.

Usage:
  node download-dms.js [options]

Options:
  --out <dir>              Output folder (default: ./downloads)
  --profile <dir>          Browser profile folder (default: ./.tiktok-profile)
  --channel <name>         Browser: chrome (default), msedge, chromium
  --connect <url>          Attach to a specific Chrome over CDP, e.g.
                           http://127.0.0.1:9222 (then --profile is ignored)
  --no-auto-connect        Do not look for an already-open Chrome; always start
                           the dedicated profile
  --headless               Run without a window (only if already logged in;
                           ignored when attaching to an open Chrome)
  --include-videos         Also save MP4/WebM media (some GIFs arrive as video)
  --only <regex>           Only conversations whose name matches the regex
  --limit <n>              Only process the first n conversations
  --max-scrolls <n>        Max scroll attempts per conversation (default: 300)
  --max-list-scrolls <n>   Max scroll attempts for the conversation list (60)
  --scroll-delay <ms>      Wait after each message-list scroll (default: 700)
  --thread-delay <ms>      Wait after opening a conversation (default: 1600)
  --concurrency <n>        Parallel downloads (default: 4)
  --dry-run                Collect URLs only, do not download
  --list-threads           List conversations and exit
  --debug                  Save HTML/screenshot dumps and per-thread URLs
  -h, --help               Show this help

Examples:
  npm run chrome            # once: open a reusable Chrome window and log in
  node download-dms.js      # attach to it and download
  node download-dms.js --only "alice|bob" --include-videos
  node download-dms.js --out D:\\TikTokBackup --limit 10
`.trim();

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = {
    out: path.resolve(process.cwd(), 'downloads'),
    profile: path.resolve(process.cwd(), '.tiktok-profile'),
    channel: 'chrome',
    connect: null,
    autoConnect: true,
    headless: false,
    includeVideos: false,
    only: null,
    limit: null,
    maxScrolls: 300,
    maxListScrolls: 60,
    scrollDelay: 700,
    threadDelay: 1600,
    concurrency: 4,
    dryRun: false,
    listThreads: false,
    debug: false,
    help: false,
  };

  const needValue = (name, inline, i) => {
    if (inline !== undefined) return inline;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new UsageError(`${name} needs a value`);
    }
    return next;
  };

  const positiveInt = (name, raw) => {
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 1) throw new UsageError(`${name} must be a positive integer`);
    return n;
  };

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline;
    const eq = arg.indexOf('=');
    if (eq > 0) {
      inline = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }

    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--headless':
        opts.headless = true;
        break;
      case '--no-auto-connect':
        opts.autoConnect = false;
        break;
      case '--include-videos':
        opts.includeVideos = true;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--list-threads':
        opts.listThreads = true;
        break;
      case '--debug':
        opts.debug = true;
        break;
      case '--out': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.out = path.resolve(raw);
        break;
      }
      case '--profile': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.profile = path.resolve(raw);
        break;
      }
      case '--channel': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.channel = raw;
        break;
      }
      case '--connect': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.connect = raw;
        break;
      }
      case '--only': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        try {
          opts.only = new RegExp(raw, 'i');
        } catch (err) {
          throw new UsageError(`Invalid --only regex: ${err.message}`);
        }
        break;
      }
      case '--limit': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.limit = positiveInt(arg, raw);
        break;
      }
      case '--max-scrolls': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.maxScrolls = positiveInt(arg, raw);
        break;
      }
      case '--max-list-scrolls': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.maxListScrolls = positiveInt(arg, raw);
        break;
      }
      case '--scroll-delay': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.scrollDelay = positiveInt(arg, raw);
        break;
      }
      case '--thread-delay': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.threadDelay = positiveInt(arg, raw);
        break;
      }
      case '--concurrency': {
        const raw = needValue(arg, inline, i);
        if (inline === undefined) i++;
        opts.concurrency = positiveInt(arg, raw);
        break;
      }
      default:
        throw new UsageError(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

// ---------------------------------------------------------------------------
// URL / payload helpers
// ---------------------------------------------------------------------------

function normalizeUrl(value) {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (url.startsWith('//')) return `https:${url}`;
  if (/^https?:\/\//i.test(url)) return url;
  return '';
}

/** Identity of a media file, ignoring rotating signature query params. */
function mediaKey(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return `${url.host}${url.pathname}`;
  } catch {
    return String(rawUrl).split('?')[0];
  }
}

function isLikelyMediaUrl(rawUrl, includeVideos = false) {
  const url = normalizeUrl(rawUrl);
  if (!url) return false;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  if (BLOCKED_MEDIA_URL_RE.test(url)) return false;

  if (/\.(jpe?g|png|gif|webp|avif|bmp|heic)(?:[?#]|$)/i.test(url)) return true;
  // TikTok CDN images usually end in "~tplv-something.image?..." with no file
  // extension. Tenor/Giphy GIFs and sticker assets are also covered here.
  if (/~tplv-|\.image(?:[?#]|$)|image\//i.test(url)) return true;
  if (/(?:^|\.)(?:tenor|giphy)\.com$/i.test(parsed.hostname)) return true;
  if (/sticker/i.test(url)) return true;
  if (includeVideos && /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.test(url)) return true;

  return false;
}

/**
 * Walk a decoded JSON payload and collect media URLs.
 * `content` fields are often JSON encoded as a string, so those are decoded too.
 */
function collectMediaUrls(value, out, includeVideos = false, pathParts = [], depth = 0) {
  if (value == null || depth > 40 || out.length > 4000) return;

  if (typeof value === 'string') {
    const url = normalizeUrl(value);
    if (url) {
      if (!pathParts.some((part) => SKIP_KEY_RE.test(part)) && isLikelyMediaUrl(url, includeVideos)) {
        out.push(url);
      }
      return;
    }

    const trimmed = value.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        collectMediaUrls(JSON.parse(trimmed), out, includeVideos, pathParts, depth + 1);
      } catch {
        // Not JSON; ignore.
      }
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectMediaUrls(item, out, includeVideos, pathParts, depth + 1);
    }
    return;
  }

  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      collectMediaUrls(child, out, includeVideos, [...pathParts, key], depth + 1);
    }
  }
}

function classifyMediaUrl(rawUrl) {
  const url = normalizeUrl(rawUrl) || String(rawUrl || '');
  if (/\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.test(url)) return 'video';
  if (/\.gif(?:[?#]|$)/i.test(url)) return 'gif';
  if (/\.webp(?:[?#]|$)/i.test(url)) return 'webp';
  return 'image';
}

function parseMaybeJson(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function timestampToIso(value) {
  if (value == null) return null;

  let numeric = NaN;
  if (typeof value === 'number') numeric = value;
  else if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    numeric = Number(value);
  }

  if (Number.isFinite(numeric) && numeric > 0) {
    let ms = numeric;
    if (numeric > 1e15) ms = numeric / 1000;
    else if (numeric < 1e12) ms = numeric * 1000;

    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }

  if (typeof value === 'string') {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }

  return null;
}

function findDimensions(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 12) return null;

  const width = Number(value.width);
  const height = Number(value.height);
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return { width, height };
  }

  for (const [key, child] of Object.entries(value)) {
    if (/avatar|emoji|icon|badge/i.test(key)) continue;
    const found = findDimensions(child, depth + 1);
    if (found) return found;
  }

  return null;
}

function toIdString(value) {
  return value == null ? null : String(value);
}

function messageMetadata(obj) {
  const content = parseMaybeJson(obj.content);
  const sender = obj.sender ?? obj.from ?? obj.from_user ?? obj.user ?? null;
  const senderObj = sender && typeof sender === 'object' ? sender : {};
  const profile = senderObj.user || senderObj.profile || senderObj;

  const textRaw =
    (typeof obj.text === 'string' && obj.text) ||
    (content && typeof content === 'object'
      ? content.text || content.desc || content.caption
      : null) ||
    (typeof obj.content === 'string' && !content ? obj.content : null);

  const dimensions =
    findDimensions(content) ||
    findDimensions(obj.sticker) ||
    findDimensions(obj.image) ||
    findDimensions(obj.media);

  const messageId = obj.id ?? obj.msg_id ?? obj.message_id ?? null;

  return {
    id: toIdString(messageId),
    type: obj.type ?? obj.message_type ?? obj.msg_type ?? null,
    senderId: toIdString(profile.user_id ?? profile.uid ?? profile.id),
    senderName: profile.nickname ?? profile.display_name ?? profile.name ?? null,
    senderUsername: profile.unique_id ?? profile.username ?? null,
    sentAt: timestampToIso(
      obj.create_time ?? obj.created_at ?? obj.timestamp ?? obj.sent_at ?? obj.time,
    ),
    text: textRaw ? String(textRaw).slice(0, 4000) : null,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    isSticker: Boolean(obj.sticker || content?.sticker),
  };
}

function isMessageLike(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;

  const hasContent =
    typeof obj.content === 'string' || (obj.content && typeof obj.content === 'object');
  const hasId = obj.id != null || obj.msg_id != null || obj.message_id != null;
  const hasSender = obj.sender != null || obj.from != null || obj.from_user != null;

  return hasContent || (hasId && hasSender);
}

/**
 * Collect media URLs together with the message they belonged to. The DM API
 * shape is not guaranteed, so this walks for message-like objects, extracts
 * their media and keeps a best-effort message context (sender, time, text).
 */
function collectMediaEntries(value, includeVideos = false) {
  const entries = new Map();
  let visited = 0;

  const visit = (node, depth = 0) => {
    if (node == null || depth > 40 || visited > 10000) return;
    visited++;

    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    if (isMessageLike(node)) {
      const urls = [];
      collectMediaUrls(node, urls, includeVideos);
      if (urls.length) {
        const meta = messageMetadata(node);
        for (const url of urls) {
          if (!entries.has(url)) entries.set(url, meta);
        }
      }
    }

    for (const child of Object.values(node)) visit(child, depth + 1);
  };

  visit(value);

  // Media URLs outside a recognizable message object still get saved; they
  // simply have no message-level context.
  const all = [];
  collectMediaUrls(value, all, includeVideos);
  for (const url of all) {
    if (!entries.has(url)) entries.set(url, {});
  }

  return entries;
}

/** Detect common image signatures so we still save a file if the CDN omits Content-Type. */
function sniffImageExt(buffer) {
  if (!buffer || buffer.length < 16) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1');
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1') return 'heic';
  }
  return null;
}

function extensionFromUrl(url) {
  try {
    const ext = path.extname(new URL(url).pathname).slice(1).toLowerCase();
    return IMAGE_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext) ? ext : '';
  } catch {
    return '';
  }
}

function extFromContentType(contentType) {
  return CONTENT_TYPE_EXT[String(contentType).toLowerCase().split(';')[0].trim()] || '';
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * Index of every media file already saved under the output directory. It lets
 * a rerun skip downloads without trusting a single per-chat manifest, and lets
 * a GIF that appears in several chats be copied locally instead of downloaded
 * again.
 */
async function loadMediaIndex(outDir) {
  const indexPath = path.join(outDir, 'media-index.json');
  const media = new Map();

  const stored = await readJson(indexPath, null);
  if (
    stored &&
    stored.media &&
    typeof stored.media === 'object' &&
    Object.keys(stored.media).length > 0
  ) {
    for (const [key, value] of Object.entries(stored.media)) {
      if (value && typeof value.file === 'string') media.set(key, value);
    }
    return { path: indexPath, map: media };
  }

  // First run against an existing downloads folder: rebuild from chat manifests.
  try {
    const entries = await fs.readdir(outDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'debug') continue;
      const folder = path.join(outDir, entry.name);
      const manifest = await readJson(path.join(folder, 'manifest.json'), null);
      if (!manifest || !Array.isArray(manifest.files)) continue;

      for (const file of manifest.files) {
        if (!file || typeof file.key !== 'string' || typeof file.file !== 'string') continue;
        if (!existsSync(path.join(folder, file.file))) continue;
        media.set(file.key, {
          file: `${entry.name}/${file.file}`,
          bytes: file.bytes || null,
          contentType: file.contentType || null,
        });
      }
    }
  } catch {
    // Empty or unreadable output folder; start with an empty index.
  }

  return { path: indexPath, map: media };
}

async function saveMediaIndex(mediaIndex) {
  if (!mediaIndex) return;
  const media = {};
  for (const [key, value] of mediaIndex.map) media[key] = value;

  try {
    await writeJson(mediaIndex.path, {
      version: 1,
      updatedAt: new Date().toISOString(),
      media,
    });
  } catch (err) {
    console.warn(`  (Could not update ${mediaIndex.path}: ${err.message})`);
  }
}

function resolveIndexedFile(outDir, relative) {
  const clean = String(relative).replace(/\\/g, '/');
  return path.join(outDir, ...clean.split('/'));
}

function metadataRowsFor(target, manifest) {
  return manifest.files.map((entry) => {
    const message = entry.message || {};
    return {
      conversation: target.label,
      conversationUid: target.uid,
      file: entry.file,
      kind: entry.kind || classifyMediaUrl(entry.source || ''),
      contentType: entry.contentType || null,
      bytes: entry.bytes ?? null,
      downloadedAt: entry.downloadedAt || null,
      copiedFrom: entry.copiedFrom || null,
      sourceUrl: entry.source || null,
      messageId: message.id || null,
      messageType: message.type ?? null,
      senderId: message.senderId || null,
      senderName: message.senderName || null,
      senderUsername: message.senderUsername || null,
      sentAt: message.sentAt || null,
      text: message.text || null,
      width: message.width ?? null,
      height: message.height ?? null,
      isSticker: Boolean(message.isSticker),
    };
  });
}

function csvCell(value) {
  if (value == null) return '';
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

async function writeThreadMetadata(target, folder, manifest) {
  const files = metadataRowsFor(target, manifest);
  await writeJson(path.join(folder, 'metadata.json'), {
    conversation: { label: target.label, uid: target.uid },
    files,
  });
  return files;
}

const METADATA_CSV_HEADERS = [
  'conversation',
  'conversationUid',
  'file',
  'kind',
  'contentType',
  'bytes',
  'downloadedAt',
  'copiedFrom',
  'sourceUrl',
  'messageId',
  'messageType',
  'senderId',
  'senderName',
  'senderUsername',
  'sentAt',
  'text',
  'width',
  'height',
  'isSticker',
];

/** Rebuild per-chat metadata.json plus root metadata.json and metadata.csv. */
async function writeOutputMetadata(outDir) {
  const conversations = [];
  const rows = [];

  let entries = [];
  try {
    entries = await fs.readdir(outDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'debug') continue;

    const folder = path.join(outDir, entry.name);
    const manifest = await readJson(path.join(folder, 'manifest.json'), null);
    if (!manifest || !Array.isArray(manifest.files)) continue;

    const target = {
      label: manifest.thread?.label || entry.name,
      uid: manifest.thread?.uid || '',
    };
    const threadRows = await writeThreadMetadata(target, folder, manifest);
    rows.push(...threadRows);
    conversations.push({
      label: target.label,
      uid: target.uid,
      folder: entry.name,
      files: threadRows.length,
    });
  }

  rows.sort(
    (a, b) =>
      String(a.conversation).localeCompare(String(b.conversation)) ||
      String(a.file).localeCompare(String(b.file)),
  );

  try {
    await writeJson(path.join(outDir, 'metadata.json'), {
      generatedAt: new Date().toISOString(),
      conversations,
      files: rows,
    });

    const lines = [METADATA_CSV_HEADERS.join(',')];
    for (const row of rows) {
      lines.push(METADATA_CSV_HEADERS.map((header) => csvCell(row[header])).join(','));
    }
    await fs.writeFile(
      path.join(outDir, 'metadata.csv'),
      `\uFEFF${lines.join('\r\n')}\r\n`,
      'utf8',
    );
  } catch (err) {
    console.warn(`  (Could not write metadata files: ${err.message})`);
  }
}

function sanitizeName(name) {
  return String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 70);
}

function threadFolderName(target) {
  const hash = crypto.createHash('sha1').update(target.uid).digest('hex').slice(0, 6);
  return `${sanitizeName(target.label) || 'chat'} [${hash}]`;
}

function shorten(url, max = 110) {
  const clean = String(url).split('?')[0];
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

async function waitForEnter(message) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    await rl.question(message);
  } finally {
    rl.close();
  }
}

async function runPool(items, concurrency, worker) {
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------

async function readDevToolsPort(dir) {
  try {
    const raw = await fs.readFile(path.join(dir, 'DevToolsActivePort'), 'utf8');
    const port = Number.parseInt(raw.split(/\r?\n/)[0], 10);
    return port > 0 ? port : null;
  } catch {
    return null;
  }
}

function defaultChromeDataDirs() {
  const home = os.homedir();
  const dirs = [];

  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data'));
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data'));
    }
  } else if (process.platform === 'darwin') {
    dirs.push(path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'));
    dirs.push(path.join(home, 'Library', 'Application Support', 'Microsoft Edge'));
  } else {
    dirs.push(path.join(home, '.config', 'google-chrome'));
    dirs.push(path.join(home, '.config', 'chromium'));
    dirs.push(path.join(home, '.config', 'microsoft-edge'));
  }

  return dirs;
}

async function readChromeCommandLines() {
  try {
    if (process.platform === 'win32') {
      const command =
        "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | Select-Object -ExpandProperty CommandLine";
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', command],
        { timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      );
      return stdout;
    }

    const { stdout } = await execFileAsync('ps', ['-ax', '-o', 'command='], {
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout
      .split(/\r?\n/)
      .filter((line) => /chrome|chromium|msedge/i.test(line))
      .join('\n');
  } catch {
    return '';
  }
}

async function probeCdpPort(port) {
  const endpoint = `http://127.0.0.1:${port}`;
  try {
    const response = await fetch(`${endpoint}/json/version`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!response.ok) return null;

    const info = await response.json();
    if (!info.webSocketDebuggerUrl) return null;
    if (!/chrome|chromium|edge/i.test(String(info.Browser || ''))) return null;

    return { url: endpoint, browser: String(info.Browser || 'Chrome') };
  } catch {
    return null;
  }
}

async function findCdpPorts(opts) {
  const ports = new Set([9222, 9223, 9224]);
  const dataDirs = new Set(defaultChromeDataDirs());
  dataDirs.add(path.resolve(opts.profile));

  for (const dir of dataDirs) {
    const port = await readDevToolsPort(dir);
    if (port) ports.add(port);
  }

  const lines = (await readChromeCommandLines()).split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;

    const portMatch = line.match(/--remote-debugging-port(?:=|\s+)(\d+)/);
    const dirMatch = line.match(/--user-data-dir=(?:"([^"]+)"|(\S+))/);
    const dataDir = dirMatch ? (dirMatch[1] || dirMatch[2] || '') : '';

    if (dataDir) {
      const cleanDir = dataDir.replace(/^"|"$/g, '');
      const port = await readDevToolsPort(cleanDir);
      if (port) ports.add(port);
    }
    if (portMatch) {
      const port = Number(portMatch[1]);
      if (port > 0) ports.add(port);
    }
  }

  return [...ports];
}

/** List every reachable Chrome/Edge with remote debugging, plus its tabs. */
async function listCdpEndpoints(opts) {
  const endpoints = [];

  for (const port of await findCdpPorts(opts)) {
    const info = await probeCdpPort(port);
    if (!info) continue;

    let tabs = [];
    try {
      const response = await fetch(`${info.url}/json/list`, {
        signal: AbortSignal.timeout(1200),
      });
      if (response.ok) {
        const targets = await response.json();
        tabs = targets
          .filter(
            (target) =>
              target.type === 'page' && !String(target.url || '').startsWith('devtools://'),
          )
          .map((target) => ({
            id: target.id,
            title: target.title || '',
            url: target.url || '',
          }));
      }
    } catch {
      // Tab information is optional.
    }

    endpoints.push({ ...info, tabs });
  }

  return endpoints;
}

/** Look for an already-running Chrome/Edge that was started with remote debugging. */
async function discoverCdpEndpoint(opts) {
  const endpoints = await listCdpEndpoints(opts);
  return endpoints[0] || null;
}

async function attachToCdp(endpoint) {
  const browser = await chromium.connectOverCDP(endpoint.url);
  const context = browser.contexts()[0];
  if (!context) {
    await browser.close().catch(() => {});
    throw new Error('The browser exposed no default context.');
  }
  return { browser, context, owned: false, newTab: true };
}

async function openBrowser(opts) {
  if (opts.connect) {
    try {
      const result = await attachToCdp({ url: opts.connect, browser: 'Chrome' });
      console.log(`\nReusing the Chrome at ${opts.connect}.`);
      return result;
    } catch (err) {
      throw new Error(`Could not connect to ${opts.connect}: ${err.message}`);
    }
  }

  if (opts.autoConnect) {
    const endpoint = await discoverCdpEndpoint(opts);
    if (endpoint) {
      try {
        const result = await attachToCdp(endpoint);
        console.log(`\nReusing the already-open ${endpoint.browser} at ${endpoint.url}.`);
        return result;
      } catch (err) {
        console.warn(
          `  Found ${endpoint.browser} at ${endpoint.url}, but could not attach: ${err.message}`,
        );
        console.warn('  Starting the dedicated browser profile instead.');
      }
    } else {
      console.log('\nNo already-open Chrome with remote debugging found; using the dedicated profile.');
      if (!opts.headless) {
        console.log(
          'Tip: run "npm run chrome" once and leave that window open to reuse your session next time.',
        );
      }
    }
  }

  const launchOptions = {
    headless: opts.headless,
    viewport: { width: 1440, height: 960 },
    locale: 'en-US',
    args: ['--disable-blink-features=AutomationControlled'],
  };
  if (opts.channel && opts.channel !== 'chromium') {
    launchOptions.channel = opts.channel;
  }

  try {
    const context = await chromium.launchPersistentContext(opts.profile, launchOptions);
    return { browser: null, context, owned: true, newTab: false };
  } catch (err) {
    const profileLocked = /ProcessSingleton|SingletonLock|user data directory is already in use/i.test(
      err.message,
    );
    const hint = profileLocked
      ? `Close the browser window that is already using ${opts.profile}, then try again.`
      : opts.channel === 'chromium'
        ? 'Run "npx playwright install chromium" first.'
        : 'Try --channel msedge, or --channel chromium after "npx playwright install chromium".';
    throw new Error(`Could not launch ${opts.channel}: ${err.message}\n${hint}`);
  }
}

async function hasTikTokSession(context) {
  try {
    const cookies = await context.cookies('https://www.tiktok.com');
    return cookies.some(
      (cookie) =>
        ['sessionid', 'sessionid_ss', 'sid_tt'].includes(cookie.name) &&
        typeof cookie.value === 'string' &&
        cookie.value.length > 10,
    );
  } catch {
    return false;
  }
}

function isBlankPageUrl(value) {
  return BLANK_PAGE_RE.test(String(value || ''));
}

/**
 * Detect TikTok's "too many login attempts" block. The page shows it in a
 * toast or dialog whose wording depends on the account's language, so this
 * looks at visible alert/dialog text plus the page body.
 */
async function detectLoginRateLimit(page) {
  if (!page || page.isClosed?.()) return { limited: false };

  let found = null;
  try {
    found = await page.evaluate((markers) => {
      const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
      const bodyText = document.body ? normalize(document.body.innerText) : '';
      const chunks = bodyText ? [bodyText] : [];

      // A toast or dialog may live outside the main text on some layouts.
      for (const el of document.querySelectorAll(
        '[role="alert"], [role="dialog"], [data-e2e*="toast"], [data-e2e*="error"], [class*="toast"]',
      )) {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (rect.width < 2 || rect.height < 2) continue;

        const chunk = normalize(el.innerText);
        if (chunk && !bodyText.includes(chunk)) chunks.push(chunk);
      }

      const text = normalize(chunks.join(' '));
      if (!text) return null;

      for (const marker of markers) {
        const match = new RegExp(marker.source, marker.flags).exec(text);
        if (!match) continue;
        const start = Math.max(0, match.index - 80);
        return {
          marker: match[0],
          message: normalize(text.slice(start, match.index + match[0].length + 120)),
        };
      }
      return null;
    }, RATE_LIMIT_MARKERS);
  } catch {
    return { limited: false };
  }

  if (!found) return { limited: false };
  return { limited: true, marker: found.marker, message: found.message };
}

function loginRateLimitError(rateLimit) {
  const detail = rateLimit?.message || rateLimit?.marker || 'too many attempts';
  return new Error(
    `TikTok is blocking new login attempts: "${detail}".\n` +
      'Retrying now makes the block longer. Alternatives:\n' +
      '  • Reuse a signed-in profile (no phone needed): run "npm run chrome" on a\n' +
      '    profile that is already logged in, or copy your normal Chrome login in\n' +
      '    the desktop app (Use my Chrome profile).\n' +
      '  • QR code sign-in (needs a working camera): on TikTok\'s login screen choose\n' +
      '    "Use QR code" and scan it with the TikTok app on your phone.\n' +
      '  • Wait 30–60 minutes (sometimes longer), then sign in once from the same network.\n' +
      '  • If you must try now, switch networks (a phone hotspot) — TikTok limits are\n' +
      '    often tied to both the account and the IP address.',
  );
}

async function getPage(context, preferNewTab = false) {
  const pages = context.pages();
  const existing = pages.find(
    (page) => page.url().includes('tiktok.com/messages') || page.url().startsWith(MESSAGES_URL),
  );
  if (existing) {
    await existing.bringToFront();
    return existing;
  }

  // A blank/new-tab page is never something the user is working in, so reuse
  // it even when a fresh tab was requested. This is what prevents the second
  // TikTok tab when Chrome was launched with the messages URL.
  const blank = pages.find((page) => !page.isClosed() && isBlankPageUrl(page.url()));
  if (blank) {
    await blank.bringToFront();
    return blank;
  }

  // Anything else is treated as user content. Only open a new tab when the
  // caller asked for one, or when there is no usable page at all.
  if (!preferNewTab) {
    const reusable = pages.find((page) => !page.isClosed());
    if (reusable && pages.length === 1) {
      await reusable.bringToFront();
      return reusable;
    }
  }

  const page = await context.newPage();
  await page.bringToFront();
  return page;
}

async function dumpDebug(page, opts, tag) {
  try {
    const dir = path.join(opts.out, 'debug');
    await fs.mkdir(dir, { recursive: true });
    const base = path.join(dir, `${tag}-${Date.now()}`);
    await fs.writeFile(`${base}.html`, await page.content(), 'utf8');
    await page.screenshot({ path: `${base}.png`, fullPage: false }).catch(() => {});

    // Selector diagnostics (names/counts only, no message text).
    const domInfo = await page.evaluate(() => {
      const dataE2e = {};
      for (const el of document.querySelectorAll('[data-e2e]')) {
        const key = el.getAttribute('data-e2e');
        dataE2e[key] = (dataE2e[key] || 0) + 1;
      }
      return {
        url: location.href,
        title: document.title,
        dataE2e,
        imagesOnScreen: [...document.images].filter(
          (img) => img.getBoundingClientRect().width >= 40,
        ).length,
      };
    });
    await fs.writeFile(`${base}-dom.json`, `${JSON.stringify(domInfo, null, 2)}\n`, 'utf8');

    console.warn(`  Debug dump: ${base}.html / .png / -dom.json`);
  } catch (err) {
    console.warn(`  (Could not write debug dump: ${err.message})`);
  }
}

// ---------------------------------------------------------------------------
// Page scraping
// ---------------------------------------------------------------------------

/**
 * Find conversation rows, tag them with a temporary data attribute and return
 * their labels and stable IDs. Playwright then clicks [data-dmdm-idx="n"].
 */
async function getConversationItems(page) {
  return page.evaluate((selectors) => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return (
        rect.width > 4 &&
        rect.height > 4 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none'
      );
    };

    const looksLikeRow = (el) => {
      const rect = el.getBoundingClientRect();
      return rect.height >= 32 && rect.height <= 200 && rect.width >= 120;
    };

    let nodes = [];
    for (const selector of selectors) {
      const found = [...document.querySelectorAll(selector)].filter(isVisible);
      if (!found.length) continue;
      const rows = found.filter(looksLikeRow);
      nodes = rows.length ? rows : found;
      break;
    }

    // Last-resort generic fallback: the left-hand scrollable panel's clickable
    // avatar rows. This keeps working if TikTok renames its data-e2e tags.
    if (!nodes.length) {
      const panels = [...document.querySelectorAll('div')]
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            rect.left < window.innerWidth * 0.5 &&
            rect.width > 180 &&
            rect.height > 250 &&
            /(auto|scroll)/.test(style.overflowY) &&
            el.scrollHeight > el.clientHeight + 40 &&
            isVisible(el)
          );
        })
        .sort((a, b) => b.scrollHeight - a.scrollHeight);

      for (const panel of panels) {
        const candidates = [...panel.querySelectorAll('a, [role="button"], [tabindex], li')].filter(
          (el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.width >= 120 &&
              rect.height >= 36 &&
              rect.height <= 180 &&
              isVisible(el) &&
              el.querySelector('img')
            );
          },
        );
        if (candidates.length >= 2) {
          const candidateSet = new Set(candidates);
          nodes = candidates.filter((el) => {
            let parent = el.parentElement;
            while (parent) {
              if (candidateSet.has(parent)) return false;
              parent = parent.parentElement;
            }
            return true;
          });
          break;
        }
      }
    }

    // Keep outermost elements only (some selectors match nested nodes).
    const nodeSet = new Set(nodes);
    nodes = nodes.filter((node) => {
      let parent = node.parentElement;
      while (parent) {
        if (nodeSet.has(parent)) return false;
        parent = parent.parentElement;
      }
      return true;
    });

    document.querySelectorAll('[data-dmdm-idx]').forEach((el) => el.removeAttribute('data-dmdm-idx'));

    const seenUids = new Map();
    return nodes.map((el, index) => {
      el.setAttribute('data-dmdm-idx', String(index));

      const nameEl =
        el.querySelector(
          '[data-e2e="dm-new-conversation-nickname"], [data-e2e*="conversation-name"], [data-e2e*="user-name"], [data-e2e*="nickname"], [data-e2e*="username"]',
        ) ||
        el.querySelector('h3, h4, strong');

      let label = '';
      if (nameEl && nameEl.innerText) {
        label = nameEl.innerText;
      } else {
        label = el.innerText || '';
      }
      label = label
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)[0] || '';
      label = label
        .replace(/\s+\d{1,2}:\d{2}(?:\s?[AP]M)?$/i, '')
        .replace(/\s+\d{1,2}\/\d{1,2}\/\d{2,4}$/i, '')
        .trim()
        .slice(0, 80);
      if (!label) label = `Chat ${index + 1}`;

      const href =
        el.getAttribute('href') ||
        el.closest('a')?.getAttribute('href') ||
        el.querySelector('a')?.getAttribute('href') ||
        '';
      const dataId =
        ['data-conversation-id', 'data-thread-id', 'data-id']
          .map((attr) => el.getAttribute(attr))
          .find(Boolean) ||
        el.querySelector('[data-conversation-id], [data-thread-id], [data-id]')?.getAttribute(
          'data-conversation-id',
        ) ||
        el.querySelector('[data-thread-id]')?.getAttribute('data-thread-id') ||
        el.querySelector('[data-id]')?.getAttribute('data-id') ||
        '';

      let uid = href || dataId || `name:${label.toLowerCase()}`;
      const occurrence = (seenUids.get(uid) || 0) + 1;
      seenUids.set(uid, occurrence);
      if (occurrence > 1) uid = `${uid}#${occurrence}`;

      return { index, label, uid };
    });
  }, THREAD_ITEM_SELECTORS);
}

async function waitForConversations(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const items = await getConversationItems(page);
      if (items.length > 0) return true;
    } catch (err) {
      lastError = err;
    }
    await sleep(1000);
  }
  if (lastError) console.warn(`  (Conversation check error: ${lastError.message})`);
  return false;
}

/**
 * Find the conversation-list scroll container and move it. `down` scrolls by
 * roughly one viewport so no rows get skipped on virtualized lists.
 */
async function conversationListAction(page, action) {
  return page.evaluate(
    ({ selectors, actionName }) => {
      const isVisible = (el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 4 && rect.height > 4 && style.visibility !== 'hidden' && style.display !== 'none';
      };

      let list = null;
      for (const selector of selectors) {
        const found = [...document.querySelectorAll(selector)].filter(isVisible);
        if (found.length) {
          list = found[0];
          break;
        }
      }

      if (!list) {
        const candidates = [...document.querySelectorAll('div')].filter((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            rect.left < window.innerWidth * 0.5 &&
            rect.width > 180 &&
            rect.height > 250 &&
            /(auto|scroll)/.test(style.overflowY) &&
            el.scrollHeight > el.clientHeight + 40 &&
            isVisible(el)
          );
        });
        const largest = candidates.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
        if (!largest) return { found: false, scrollTop: 0, scrollHeight: 0, clientHeight: 0 };
        list = largest;
      }

      const isScrollable = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        return (
          /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 10
        );
      };

      let scroller = isScrollable(list) ? list : null;
      if (!scroller) {
        const children = [...list.children];
        const inner = [...children, ...children.flatMap((child) => [...child.children])].find(
          isScrollable,
        );
        if (inner) scroller = inner;
      }
      if (!scroller) {
        let parent = list.parentElement;
        while (parent && parent !== document.body) {
          if (isScrollable(parent)) {
            scroller = parent;
            break;
          }
          parent = parent.parentElement;
        }
      }
      if (!scroller) scroller = list;

      const before = scroller.scrollTop;
      if (actionName === 'top') {
        scroller.scrollTop = 0;
      } else if (actionName === 'down') {
        scroller.scrollTop = Math.min(
          scroller.scrollHeight,
          scroller.scrollTop + Math.max(200, Math.floor(scroller.clientHeight * 0.8)),
        );
      }
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));

      return {
        found: true,
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        moved: scroller.scrollTop !== before,
      };
    },
    { selectors: CONVERSATION_LIST_SELECTORS, actionName: action },
  );
}

/**
 * Walk the whole conversation list from top to bottom, calling `callback` once
 * per conversation. Returning false from the callback stops the sweep.
 */
async function sweepConversationList(page, opts, callback) {
  const seen = new Set();

  await conversationListAction(page, 'top');
  await sleep(800);

  for (let round = 0; round < opts.maxListScrolls; round++) {
    const items = await getConversationItems(page);
    let freshCount = 0;

    for (const target of items) {
      if (seen.has(target.uid)) continue;
      seen.add(target.uid);
      freshCount++;

      if (opts.only && !opts.only.test(target.label)) continue;
      const keepGoing = await callback(target);
      if (keepGoing === false) return;
    }

    await conversationListAction(page, 'down');
    await sleep(900);
    const after = await conversationListAction(page, 'measure');
    if (!after.found) return;

    const atBottom =
      after.clientHeight > 0 &&
      after.scrollTop + after.clientHeight >= after.scrollHeight - 8;

    if (freshCount === 0 && atBottom) {
      // Give lazy loading a chance, then check for rows that just appeared.
      await sleep(1200);
      const extra = await getConversationItems(page);
      const unseen = extra.filter((item) => !seen.has(item.uid));
      if (!unseen.length) return;
    }
  }
}

async function openConversation(page, target) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let items = [];
    try {
      items = await getConversationItems(page);
    } catch {
      await sleep(500);
      continue;
    }

    const item =
      items.find((entry) => entry.uid === target.uid) ||
      items.find((entry) => entry.label === target.label);
    if (!item) {
      await sleep(600);
      continue;
    }

    const row = page.locator(`[data-dmdm-idx="${item.index}"]`);
    try {
      await row.scrollIntoViewIfNeeded({ timeout: 5000 });
      await row.click({ timeout: 8000 });
      return true;
    } catch {
      await sleep(700);
    }
  }
  return false;
}

/**
 * Find the scrollable message pane and either scroll it to the top or measure
 * it. Returns scrollHeight so the caller can detect when history stops loading.
 */
async function messageScrollerAction(page, action) {
  return page.evaluate(
    ({ selectors, actionName }) => {
      const isVisible = (el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 4 && rect.height > 4 && style.visibility !== 'hidden' && style.display !== 'none';
      };

      const findList = () => {
        for (const selector of selectors) {
          const found = [...document.querySelectorAll(selector)].filter(isVisible);
          if (found.length) return found[0];
        }
        const candidates = [...document.querySelectorAll('div')].filter((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            rect.left > window.innerWidth * 0.25 &&
            rect.width > window.innerWidth * 0.3 &&
            rect.height > 200 &&
            /(auto|scroll)/.test(style.overflowY) &&
            el.scrollHeight > el.clientHeight + 20 &&
            isVisible(el)
          );
        });
        return candidates.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
      };

      const list = findList();
      if (!list) return { found: false, scrollHeight: 0, clientHeight: 0, scrollTop: 0 };

      const isScrollable = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        return (
          /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 20
        );
      };

      let scroller = isScrollable(list) ? list : null;
      if (!scroller) {
        const children = [...list.children];
        const inner = [...children, ...children.flatMap((child) => [...child.children])].find(
          isScrollable,
        );
        if (inner) scroller = inner;
      }
      if (!scroller) {
        let parent = list.parentElement;
        while (parent && parent !== document.body) {
          if (isScrollable(parent)) {
            scroller = parent;
            break;
          }
          parent = parent.parentElement;
        }
      }
      if (!scroller) scroller = list;

      if (actionName === 'scroll') {
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      }

      return {
        found: true,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        scrollTop: scroller.scrollTop,
      };
    },
    { selectors: MESSAGE_LIST_SELECTORS, actionName: action },
  );
}

async function collectDomMedia(page, sink, opts) {
  let urls = [];
  try {
    urls = await page.evaluate(
      ({ selectors, includeVideos }) => {
        const isVisible = (el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return rect.width > 4 && rect.height > 4 && style.visibility !== 'hidden' && style.display !== 'none';
        };

        let root = null;
        for (const selector of selectors) {
          const found = [...document.querySelectorAll(selector)].filter(isVisible);
          if (found.length) {
            root = found[0];
            break;
          }
        }

        if (!root) {
          // Fallback: pick the busiest image container in the right-hand pane.
          const candidates = [...document.querySelectorAll('div')].filter((el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.left > window.innerWidth * 0.3 &&
              rect.width > window.innerWidth * 0.4 &&
              rect.height > 300 &&
              isVisible(el)
            );
          });
          root =
            candidates.sort(
              (a, b) => b.querySelectorAll('img').length - a.querySelectorAll('img').length,
            )[0] || document.body;
        }

        const found = new Set();
        const blocked = /(avatar|avt-|emoji|profile_?pic|\/icon\/|favicon|sprite)/i;

        for (const img of root.querySelectorAll('img')) {
          const src = img.currentSrc || img.src;
          if (!src || /^(data|blob):/i.test(src) || blocked.test(src)) continue;

          const rect = img.getBoundingClientRect();
          if (rect.width < 48 || rect.height < 48) continue;
          if (img.naturalWidth && img.naturalWidth < 48) continue;
          if (img.naturalHeight && img.naturalHeight < 48) continue;

          found.add(src);
        }

        for (const el of root.querySelectorAll('[style*="background"]')) {
          const background = getComputedStyle(el).backgroundImage || '';
          for (const match of background.matchAll(/url\(["']?(.*?)["']?\)/g)) {
            const src = match[1];
            if (src && !/^(data|blob):/i.test(src) && !blocked.test(src)) found.add(src);
          }
        }

        if (includeVideos) {
          for (const video of root.querySelectorAll('video')) {
            const src = video.currentSrc || video.src;
            if (src && !blocked.test(src)) found.add(src);
          }
        }

        return [...found];
      },
      { selectors: MESSAGE_LIST_SELECTORS, includeVideos: opts.includeVideos },
    );
  } catch {
    return;
  }

  for (const raw of urls) {
    const url = normalizeUrl(raw);
    if (url) sink.add(url);
  }
}

async function scrapeOpenThread(page, sink, opts) {
  let lastHeight = 0;
  let stableRounds = 0;
  let missingRounds = 0;
  let foundScroller = false;

  for (let i = 0; i < opts.maxScrolls; i++) {
    await collectDomMedia(page, sink, opts);

    const scrollState = await messageScrollerAction(page, 'scroll');
    if (!scrollState.found) {
      if (missingRounds < 5) {
        missingRounds++;
        await sleep(1000);
        continue;
      }
      break;
    }
    foundScroller = true;

    await sleep(opts.scrollDelay);
    const measured = await messageScrollerAction(page, 'measure');
    const height = measured.found ? measured.scrollHeight : 0;

    if (height <= lastHeight + 20) {
      stableRounds++;
    } else {
      stableRounds = 0;
      lastHeight = height;
    }

    if (stableRounds >= 4) break;
  }

  await collectDomMedia(page, sink, opts);
  return foundScroller;
}

// ---------------------------------------------------------------------------
// Downloading
// ---------------------------------------------------------------------------

async function downloadOne(context, url, folder, manifest, opts, existingByHash, metadata = null) {
  const key = mediaKey(url);
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  const kind = classifyMediaUrl(url);
  const message =
    metadata && typeof metadata === 'object' && Object.keys(metadata).length ? metadata : null;

  // 1. A file with this deterministic name is already in this chat folder.
  const onDisk = existingByHash?.get(hash);
  if (onDisk) {
    const existing = manifest.files.find((file) => file.key === key);
    if (existing) {
      existing.kind = kind;
      if (message) existing.message = message;
    } else {
      let bytes = null;
      try {
        bytes = (await fs.stat(path.join(folder, onDisk))).size;
      } catch {
        // The size is informational only.
      }
      manifest.files.push({
        key,
        hash,
        file: onDisk,
        source: url,
        kind,
        contentType: null,
        bytes,
        message,
        downloadedAt: new Date().toISOString(),
        foundOnDisk: true,
      });
    }
    return { status: 'skipped', reason: 'already on disk' };
  }

  // 2. The manifest points at an existing file.
  const known = manifest.files.find((file) => file.key === key);
  if (known && existsSync(path.join(folder, known.file))) {
    existingByHash?.set(hash, known.file);
    known.kind = kind;
    if (message) known.message = message;
    return { status: 'skipped', reason: 'already downloaded' };
  }
  if (known) {
    manifest.files = manifest.files.filter((file) => file.key !== key);
  }

  // 3. The same media was already saved in another chat: reuse it locally.
  const indexed = opts.mediaIndex?.map.get(key);
  if (indexed) {
    const sourcePath = resolveIndexedFile(opts.out, indexed.file);
    if (existsSync(sourcePath)) {
      const ext = path.extname(sourcePath).slice(1).toLowerCase() || 'bin';
      const fileName = `${hash}.${ext}`;
      const destination = path.join(folder, fileName);

      try {
        if (path.resolve(sourcePath) !== path.resolve(destination)) {
          await fs.copyFile(sourcePath, destination);
        }
        existingByHash?.set(hash, fileName);
        manifest.files.push({
          key,
          hash,
          file: fileName,
          source: url,
          kind,
          contentType: indexed.contentType || null,
          bytes: indexed.bytes || null,
          message,
          copiedFrom: indexed.file,
          downloadedAt: new Date().toISOString(),
        });
        return { status: 'copied', file: fileName };
      } catch {
        // Copy failed (permissions, disk full, …); fall through to a download.
      }
    } else {
      opts.mediaIndex.map.delete(key);
    }
  }

  const headers = {
    referer: 'https://www.tiktok.com/',
    accept: opts.includeVideos
      ? 'video/*,image/avif,image/webp,image/*,*/*;q=0.8'
      : 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  };
  if (opts.userAgent) headers['user-agent'] = opts.userAgent;

  let response;
  try {
    response = await context.request.get(url, {
      timeout: 45000,
      headers,
    });
  } catch (err) {
    return { status: 'failed', reason: err.message };
  }

  if (!response.ok()) {
    return { status: 'failed', reason: `HTTP ${response.status()}` };
  }

  const contentType = String(response.headers()['content-type'] || '')
    .toLowerCase()
    .split(';')[0]
    .trim();

  let body;
  try {
    body = await response.body();
  } catch (err) {
    return { status: 'failed', reason: `Could not read body: ${err.message}` };
  }

  const sniffed = sniffImageExt(body);
  const isImage = contentType.startsWith('image/') || Boolean(sniffed);
  const isVideo = contentType.startsWith('video/');

  if (!isImage && !(opts.includeVideos && isVideo)) {
    return { status: 'skipped', reason: `not media (${contentType || 'unknown type'})` };
  }
  if (body.length === 0) {
    return { status: 'failed', reason: 'empty response' };
  }

  let ext =
    extFromContentType(contentType) ||
    sniffed ||
    extensionFromUrl(url) ||
    (isVideo ? 'mp4' : 'bin');
  if (isVideo && !VIDEO_EXTENSIONS.has(ext)) ext = 'mp4';
  if (!isVideo && !IMAGE_EXTENSIONS.has(ext)) ext = 'bin';

  const file = `${hash}.${ext}`;
  await fs.writeFile(path.join(folder, file), body);
  existingByHash?.set(hash, file);

  if (opts.mediaIndex) {
    const relative = path
      .relative(opts.out, path.join(folder, file))
      .split(path.sep)
      .join('/');
    opts.mediaIndex.map.set(key, {
      file: relative,
      bytes: body.length,
      contentType: contentType || null,
    });
  }

  const entry = {
    key,
    hash,
    file,
    source: url,
    kind,
    contentType: contentType || null,
    bytes: body.length,
    message,
    downloadedAt: new Date().toISOString(),
  };

  const existingIndex = manifest.files.findIndex((item) => item.key === key);
  if (existingIndex >= 0) manifest.files[existingIndex] = entry;
  else manifest.files.push(entry);

  return { status: 'downloaded', file, bytes: body.length };
}

async function buildExistingHashes(folder) {
  const existingByHash = new Map();
  try {
    for (const name of await fs.readdir(folder)) {
      const match = /^([0-9a-f]{8,64})\.[a-z0-9]+$/i.exec(name);
      if (match) existingByHash.set(match[1], name);
    }
  } catch {
    // Empty folder.
  }
  return existingByHash;
}

function syncIndexFromManifest(manifest, folder, opts) {
  if (!opts.mediaIndex) return;

  for (const file of manifest.files) {
    if (!file || typeof file.key !== 'string' || typeof file.file !== 'string') continue;
    if (!existsSync(path.join(folder, file.file))) continue;
    if (!opts.mediaIndex.map.has(file.key)) {
      opts.mediaIndex.map.set(file.key, {
        file: path.relative(opts.out, path.join(folder, file.file)).split(path.sep).join('/'),
        bytes: file.bytes || null,
        contentType: file.contentType || null,
      });
    }
  }
}

async function prepareThreadFolder(target, opts) {
  const folder = path.join(opts.out, threadFolderName(target));
  await fs.mkdir(folder, { recursive: true });

  const manifestPath = path.join(folder, 'manifest.json');
  const manifest = await readJson(manifestPath, { files: [] });
  if (!Array.isArray(manifest.files)) manifest.files = [];
  manifest.thread = { label: target.label, uid: target.uid, folder: path.basename(folder) };

  const existingByHash = await buildExistingHashes(folder);
  syncIndexFromManifest(manifest, folder, opts);

  return { folder, manifestPath, manifest, existingByHash };
}

async function scanThreadMedia(page, target, opts) {
  const sink = new Set();
  const metadata = new Map();
  const previousSink = activeSink;
  const previousMeta = activeSinkMeta;
  activeSink = sink;
  activeSinkMeta = metadata;

  try {
    const opened = await openConversation(page, target);
    if (!opened) return { opened: false, urls: [], metadata };

    await sleep(opts.threadDelay);
    await scrapeOpenThread(page, sink, opts);
    await sleep(600);

    const urls = [...new Map([...sink].map((url) => [mediaKey(url), url])).values()];
    return { opened: true, urls, metadata };
  } finally {
    activeSink = previousSink;
    activeSinkMeta = previousMeta;
  }
}

async function downloadUrlsForThread(
  context,
  target,
  urls,
  opts,
  onProgress,
  shouldStop,
  metadataByKey = null,
) {
  const { folder, manifestPath, manifest, existingByHash } = await prepareThreadFolder(
    target,
    opts,
  );
  const unique = [...new Map(urls.map((url) => [mediaKey(url), url])).values()];

  const stats = {
    total: unique.length,
    downloaded: 0,
    copied: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
    folder,
  };

  let done = 0;
  await runPool(unique, opts.concurrency, async (url) => {
    if (shouldStop?.()) {
      stats.cancelled++;
      return;
    }

    const result = await downloadOne(
      context,
      url,
      folder,
      manifest,
      opts,
      existingByHash,
      metadataByKey?.get(mediaKey(url)) || null,
    );
    if (result.status === 'downloaded') stats.downloaded++;
    else if (result.status === 'copied') stats.copied++;
    else if (result.status === 'skipped') stats.skipped++;
    else stats.failed++;

    done++;
    try {
      onProgress?.({ done, total: unique.length, status: result.status, url, folder });
    } catch {
      // Progress reporting must never break a download.
    }
  });

  await writeJson(manifestPath, manifest);
  await saveMediaIndex(opts.mediaIndex);
  await writeOutputMetadata(opts.out);
  return stats;
}

async function processThread(page, context, target, opts, threadNumber) {
  const stats = { media: 0, downloaded: 0, copied: 0, skipped: 0, failed: 0 };

  console.log(`\n[${threadNumber}] ${target.label}`);

  const sink = new Set();
  const metadata = new Map();
  const previousMeta = activeSinkMeta;
  activeSink = sink;
  activeSinkMeta = metadata;

  const opened = await openConversation(page, target);
  if (!opened) {
    console.warn('  ! Could not open this conversation (markup changed?). Skipping.');
    activeSink = null;
    activeSinkMeta = previousMeta;
    return stats;
  }

  await sleep(opts.threadDelay);
  const foundScroller = await scrapeOpenThread(page, sink, opts);
  if (!foundScroller) {
    console.warn('  ! Could not find the message pane; using whatever media is on screen.');
  }

  // Allow in-flight JSON responses to finish before harvesting.
  await sleep(600);
  activeSink = null;
  activeSinkMeta = previousMeta;

  const urls = [...new Map([...sink].map((url) => [mediaKey(url), url])).values()];
  stats.media = urls.length;

  const { folder, manifestPath, manifest, existingByHash } = await prepareThreadFolder(
    target,
    opts,
  );

  if (opts.debug || opts.dryRun) {
    await fs.writeFile(
      path.join(folder, 'urls.txt'),
      urls.length ? `${urls.join('\n')}\n` : '',
      'utf8',
    );
  }

  if (!urls.length) {
    console.log('  No images or GIFs found.');
    await writeJson(manifestPath, manifest);
    await writeOutputMetadata(opts.out);
    return stats;
  }

  console.log(`  Found ${urls.length} unique media URL(s).`);

  if (opts.dryRun) {
    console.log('  Dry run: URLs collected, nothing downloaded.');
    await writeJson(manifestPath, manifest);
    await writeOutputMetadata(opts.out);
    return stats;
  }

  let done = 0;
  await runPool(urls, opts.concurrency, async (url) => {
    const result = await downloadOne(
      context,
      url,
      folder,
      manifest,
      opts,
      existingByHash,
      metadata.get(mediaKey(url)) || null,
    );
    if (result.status === 'downloaded') {
      stats.downloaded++;
    } else if (result.status === 'copied') {
      stats.copied++;
    } else if (result.status === 'skipped') {
      stats.skipped++;
      if (opts.debug) console.log(`  - skipped ${shorten(url)} (${result.reason})`);
    } else {
      stats.failed++;
      if (opts.debug || stats.failed <= 3) {
        console.warn(`  ! ${shorten(url)} -> ${result.reason}`);
      }
    }

    done++;
    if (urls.length >= 10 && (done % 10 === 0 || done === urls.length)) {
      process.stdout.write(`  ${done}/${urls.length}\r`);
    }
  });
  if (urls.length >= 10) process.stdout.write('\n');

  await writeJson(manifestPath, manifest);
  await saveMediaIndex(opts.mediaIndex);
  await writeOutputMetadata(opts.out);

  console.log(
    `  Saved ${stats.downloaded} new file(s)` +
      `${stats.copied ? `, copied ${stats.copied} local duplicate(s)` : ''}` +
      `${stats.skipped ? `, skipped ${stats.skipped}` : ''}` +
      `${stats.failed ? `, ${stats.failed} failed` : ''}.`,
  );

  return stats;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

let activeSink = null;
let activeSinkMeta = null;

/**
 * Capture media URLs from TikTok's DM JSON responses while a scan is running.
 * Attach this before navigating the page. Returns a cleanup function.
 */
function attachMediaResponseListener(page, opts) {
  const handler = (response) => {
    try {
      const url = response.url();
      if (!IM_API_RE.test(url) || THREAD_LIST_RE.test(url)) return;

      const contentType = String(response.headers()['content-type'] || '');
      if (!/json/i.test(contentType)) return;

      response
        .json()
        .then((payload) => {
          const found = collectMediaEntries(payload, opts.includeVideos);
          for (const [mediaUrl, meta] of found) {
            activeSink?.add(mediaUrl);
            if (activeSinkMeta) activeSinkMeta.set(mediaKey(mediaUrl), meta);
          }
        })
        .catch(() => {
          // Body already consumed or not JSON.
        });
    } catch {
      // Ignore individual response failures.
    }
  };

  page.on('response', handler);
  return () => {
    try {
      page.off('response', handler);
    } catch {
      // Page may already be closed.
    }
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  await fs.mkdir(opts.out, { recursive: true });
  opts.mediaIndex = await loadMediaIndex(opts.out);

  console.log('TikTok DM media downloader');
  console.log(`Output: ${opts.out}`);
  if (opts.mediaIndex.map.size) {
    console.log(`Already saved: ${opts.mediaIndex.map.size} indexed media file(s)`);
  }

  let browser = null;
  let context = null;
  let owned = false;

  try {
    const browserInfo = await openBrowser(opts);
    browser = browserInfo.browser;
    context = browserInfo.context;
    owned = browserInfo.owned;

    const page = await getPage(context, browserInfo.newTab);

    attachMediaResponseListener(page, opts);

    console.log(`\nOpening ${MESSAGES_URL} …`);
    await page.goto(MESSAGES_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(2500);

    opts.userAgent = await page.evaluate(() => navigator.userAgent).catch(() => undefined);

    const hadSession = await hasTikTokSession(context);
    let ready = await waitForConversations(page, hadSession ? 15000 : 8000);

    if (!ready && hadSession) {
      console.log(
        '\nA TikTok session is already saved. Waiting for the message list to finish loading…',
      );
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await sleep(2500);
      ready = await waitForConversations(page, 25000);
    }

    if (!ready) {
      const rateLimit = await detectLoginRateLimit(page);
      if (rateLimit.limited) {
        await dumpDebug(page, opts, 'login-rate-limit');
        throw loginRateLimitError(rateLimit);
      }

      if (opts.headless) {
        await dumpDebug(page, opts, 'dm-list-missing');
        throw new Error(
          hadSession
            ? 'TikTok is signed in, but the DM list did not load. Re-run without --headless to inspect the window.'
            : 'The DM list did not appear. Log in first without --headless, then retry.',
        );
      }

      if (hadSession) {
        console.log('\nTikTok is signed in, but your message list is not showing.');
        console.log(
          'Check the browser window: dismiss any captcha, notification banner or region prompt.',
        );
        await waitForEnter('\nPress Enter once your DM list is visible: ');
      } else {
        console.log('\n=== Sign in to TikTok ===');
        console.log('Use the browser window that just opened. Log in however you normally do');
        console.log('(QR code, email, phone, …). Then make sure your messages list is visible.');
        await waitForEnter('\nPress Enter here when the DM list is visible: ');
      }

      await page.goto(MESSAGES_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await sleep(2500);
      ready = await waitForConversations(page, 45000);
    }

    if (!ready) {
      const rateLimit = await detectLoginRateLimit(page);
      if (rateLimit.limited) {
        await dumpDebug(page, opts, 'login-rate-limit');
        throw loginRateLimitError(rateLimit);
      }

      await dumpDebug(page, opts, 'dm-list-missing');
      throw new Error(
        'Could not find your TikTok DM list. Check that you are logged in, that the URL is ' +
          `${MESSAGES_URL}, and that this account can use DMs. A debug screenshot was saved under ` +
          `${path.join(opts.out, 'debug')}.`,
      );
    }

    if (opts.listThreads) {
      console.log('\nConversations:');
      let listed = 0;
      await sweepConversationList(page, opts, async (target) => {
        if (opts.limit && listed >= opts.limit) return false;
        listed++;
        console.log(`  ${listed}. ${target.label}`);
        return true;
      });
      console.log(`\n${listed} conversation(s) listed.`);
      return;
    }

    console.log('\nWalking conversations (Ctrl+C stops) …');

    const totals = {
      media: 0,
      downloaded: 0,
      copied: 0,
      skipped: 0,
      failed: 0,
      threads: 0,
    };
    let processed = 0;

    await sweepConversationList(page, opts, async (target) => {
      if (opts.limit && processed >= opts.limit) return false;
      processed++;

      try {
        const stats = await processThread(page, context, target, opts, processed);
        totals.media += stats.media;
        totals.downloaded += stats.downloaded;
        totals.copied += stats.copied;
        totals.skipped += stats.skipped;
        totals.failed += stats.failed;
        totals.threads++;
      } catch (err) {
        console.error(`\n  ! Conversation failed: ${err.message}`);
        if (opts.debug) await dumpDebug(page, opts, `thread-${processed}`);
      }
      return true;
    });

    await saveMediaIndex(opts.mediaIndex);

    console.log('\n=== Done ===');
    console.log(`Conversations processed: ${totals.threads}`);
    console.log(`Media URLs found:        ${totals.media}`);
    console.log(`New files saved:         ${totals.downloaded}`);
    if (totals.copied) console.log(`Copied from other chats: ${totals.copied}`);
    console.log(`Skipped duplicates:      ${totals.skipped}`);
    if (totals.failed) console.log(`Failed downloads:        ${totals.failed}`);
    if (opts.dryRun) console.log('Dry run:                 no files were written');
    console.log(`Output:                  ${opts.out}`);
  } finally {
    activeSink = null;
    if (owned) {
      await context?.close().catch(() => {});
    } else {
      await browser?.close().catch(() => {});
    }
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((err) => {
    if (err instanceof UsageError) {
      console.error(`\n${err.message}\n\nRun "node download-dms.js --help" for usage.`);
    } else {
      console.error(`\nError: ${err.message}`);
      if (process.env.DEBUG) console.error(err.stack);
    }
    process.exitCode = 1;
  });
}

export {
  attachMediaResponseListener,
  attachToCdp,
  classifyMediaUrl,
  collectMediaEntries,
  collectMediaUrls,
  detectLoginRateLimit,
  discoverCdpEndpoint,
  downloadUrlsForThread,
  extFromContentType,
  extensionFromUrl,
  getConversationItems,
  getPage,
  hasTikTokSession,
  isBlankPageUrl,
  isLikelyMediaUrl,
  listCdpEndpoints,
  loadMediaIndex,
  mediaKey,
  MESSAGES_URL,
  normalizeUrl,
  openBrowser,
  openConversation,
  probeCdpPort,
  saveMediaIndex,
  scanThreadMedia,
  sleep,
  sniffImageExt,
  sweepConversationList,
  threadFolderName,
  waitForConversations,
};
