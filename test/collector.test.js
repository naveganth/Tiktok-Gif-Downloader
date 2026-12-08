import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyMediaUrl,
  collectMediaEntries,
  collectMediaUrls,
  getPage,
  isBlankPageUrl,
  isLikelyMediaUrl,
  mediaKey,
  normalizeUrl,
  sniffImageExt,
} from '../download-dms.js';

const IMG = 'https://p16-sign-va.tiktokcdn.com/tos-maliva-p-0068/abc~tplv-noop.image?x-expires=1&x-signature=abc';
const AVATAR = 'https://p16-sign-va.tiktokcdn.com/tos-maliva-avt-0068/me~tplv-noop.image?x-expires=1';

test('collects image, sticker and Tenor GIF URLs but not avatars', () => {
  const payload = {
    data: {
      messages: [
        {
          id: '1',
          content: JSON.stringify({ url: { url_list: [IMG] } }),
          sender: { avatar_thumb: { url_list: [AVATAR] } },
        },
        {
          id: '2',
          content: JSON.stringify({
            sticker: {
              url_list: ['https://p16-sign-va.tiktokcdn.com/obj/sticker-cat.webp'],
            },
          }),
        },
        { id: '3', content: 'https://media.tenor.com/abc/cat.gif' },
        { id: '4', content: 'https://example.com/article.html' },
      ],
    },
  };

  const found = [];
  collectMediaUrls(payload, found);

  assert.equal(found.length, 3);
  assert.ok(found.includes(IMG));
  assert.ok(found.includes('https://p16-sign-va.tiktokcdn.com/obj/sticker-cat.webp'));
  assert.ok(found.includes('https://media.tenor.com/abc/cat.gif'));
  assert.ok(!found.some((url) => url.includes('avt-0068')));
});

test('videos are opt-in', () => {
  const payload = {
    content: JSON.stringify({
      play_addr: { url_list: ['https://v16-webapp.tiktokcdn.com/video/abc.mp4'] },
    }),
  };

  const withoutVideos = [];
  collectMediaUrls(payload, withoutVideos);
  assert.equal(withoutVideos.length, 0);

  const withVideos = [];
  collectMediaUrls(payload, withVideos, true);
  assert.deepEqual(withVideos, ['https://v16-webapp.tiktokcdn.com/video/abc.mp4']);
});

test('rejects profile/emoji art and ordinary web pages', () => {
  assert.equal(isLikelyMediaUrl(AVATAR), false);
  assert.equal(isLikelyMediaUrl('https://p16-sign-va.tiktokcdn.com/obj/emoji-hi.png'), false);
  assert.equal(isLikelyMediaUrl('https://www.tiktok.com/@someone/video/123'), false);
  assert.equal(isLikelyMediaUrl(IMG), true);
});

test('collects message-level metadata for media', () => {
  const payload = {
    data: {
      messages: [
        {
          id: 'm1',
          create_time: 1700000000,
          type: 2,
          sender: { user_id: 'u1', nickname: 'Alice', unique_id: 'alice' },
          content: JSON.stringify({
            text: 'look at this',
            width: 720,
            height: 1280,
            url: { url_list: [IMG] },
          }),
        },
      ],
    },
  };

  const entries = collectMediaEntries(payload);
  const meta = entries.get(IMG);

  assert.ok(meta);
  assert.equal(meta.id, 'm1');
  assert.equal(meta.senderId, 'u1');
  assert.equal(meta.senderName, 'Alice');
  assert.equal(meta.senderUsername, 'alice');
  assert.equal(meta.text, 'look at this');
  assert.equal(meta.width, 720);
  assert.equal(meta.height, 1280);
  assert.equal(meta.sentAt, new Date(1700000000 * 1000).toISOString());
});

test('classifies media by URL', () => {
  assert.equal(classifyMediaUrl('https://cdn.example/a.gif'), 'gif');
  assert.equal(classifyMediaUrl('https://cdn.example/a.webp'), 'webp');
  assert.equal(classifyMediaUrl('https://cdn.example/a.mp4'), 'video');
  assert.equal(classifyMediaUrl('https://p16.tiktokcdn.com/a~tplv-noop.image'), 'image');
});

test('normalizes protocol-relative URLs and media keys ignore signatures', () => {
  assert.equal(normalizeUrl('//p16-sign.tiktokcdn.com/a.webp'), 'https://p16-sign.tiktokcdn.com/a.webp');
  assert.equal(normalizeUrl('not a url'), '');

  assert.equal(
    mediaKey('https://p16-sign-va.tiktokcdn.com/a/b~tplv-noop.image?x-expires=123&x-signature=one'),
    mediaKey('https://p16-sign-va.tiktokcdn.com/a/b~tplv-noop.image?x-expires=999&x-signature=two'),
  );
});

test('detects image signatures', () => {
  const pad = (buffer, length = 16) => Buffer.concat([buffer, Buffer.alloc(Math.max(0, length - buffer.length))]);

  assert.equal(sniffImageExt(pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))), 'jpg');
  assert.equal(sniffImageExt(pad(Buffer.from([0x89, 0x50, 0x4e, 0x47]))), 'png');
  assert.equal(sniffImageExt(pad(Buffer.from('GIF89a'))), 'gif');
  assert.equal(
    sniffImageExt(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)])),
    'webp',
  );
  assert.equal(
    sniffImageExt(Buffer.concat([Buffer.alloc(4), Buffer.from('ftyp'), Buffer.from('avif'), Buffer.alloc(4)])),
    'avif',
  );
  assert.equal(sniffImageExt(Buffer.from('definitely not an image')), null);
});

test('recognises blank and new-tab pages', () => {
  assert.equal(isBlankPageUrl('about:blank'), true);
  assert.equal(isBlankPageUrl('chrome://newtab/'), true);
  assert.equal(isBlankPageUrl('edge://new-tab-page'), true);
  assert.equal(isBlankPageUrl('https://www.tiktok.com/messages'), false);
});

test('getPage reuses a blank tab even when a new tab was requested', async () => {
  let fronted = false;
  const blank = {
    url: () => 'about:blank',
    isClosed: () => false,
    bringToFront: async () => {
      fronted = true;
    },
  };
  const context = {
    pages: () => [blank],
    newPage: async () => {
      throw new Error('a second tab should not be opened');
    },
  };

  assert.equal(await getPage(context, true), blank);
  assert.equal(fronted, true);
});

test('getPage prefers an open TikTok messages tab', async () => {
  const messages = {
    url: () => 'https://www.tiktok.com/messages?lang=en',
    isClosed: () => false,
    bringToFront: async () => {},
  };
  const blank = {
    url: () => 'about:blank',
    isClosed: () => false,
    bringToFront: async () => {},
  };
  const context = {
    pages: () => [blank, messages],
    newPage: async () => {
      throw new Error('a second tab should not be opened');
    },
  };

  assert.equal(await getPage(context, true), messages);
});
