/**
 * Local end-to-end check: serves a fake TikTok DM page with the same
 * data-e2e hooks and a lazy-loading message history, then runs the real
 * downloader against it in headless Chrome.
 *
 * Run with: npm run test:mock
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import process from 'node:process';

const root = process.cwd();
const outDir = path.join(root, 'test', '.tmp-mock-out');
const profileDir = path.join(root, 'test', '.tmp-mock-profile');

const svg = (color) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="${color}"/></svg>`;

const conversationNames = [
  'Alice Example',
  'Bob Example',
  'Carol Example',
  'Dave Example',
  'Erin Example',
  'Frank Example',
  'Grace Example',
  'Heidi Example',
  'Ivan Example',
  'Judy Example',
];

const rows = conversationNames
  .map(
    (name, i) => `
      <div data-e2e="dm-conversation-item" data-id="c${i}" style="display:flex;gap:8px;align-items:center;height:64px;padding:8px;box-sizing:border-box;cursor:pointer;border-bottom:1px solid #ddd">
        <img src="/images/avatar-${i}.png" style="width:40px;height:40px;border-radius:50%">
        <div><strong>${name}</strong><div style="font-size:12px;color:#777">last message</div></div>
      </div>`,
  )
  .join('\n');

const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Mock TikTok DMs</title></head>
<body style="margin:0;font-family:sans-serif">
  <div style="display:flex;height:100vh">
    <div data-e2e="dm-conversation-list" id="conversations" style="width:280px;height:300px;overflow-y:auto;border-right:1px solid #ddd">
      ${rows}
    </div>
    <div data-e2e="dm-chat-room" style="flex:1;padding:16px">
      <h2 id="heading">Pick a chat</h2>
      <div data-e2e="dm-message-list" id="messages" style="height:340px;overflow-y:auto;border:1px solid #ddd"></div>
    </div>
  </div>
  <script>
    const names = ${JSON.stringify(conversationNames)};
    const messages = document.getElementById('messages');
    let currentId = null;

    function message(prefix, id, suffix) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;align-items:flex-end;margin:10px 0';
      row.innerHTML =
        '<img src="/images/avatar-' + id + '.png" style="width:32px;height:32px;border-radius:50%">' +
        '<img src="/images/' + prefix + '-' + id + '-' + suffix + '.png" style="width:100px;height:100px;object-fit:cover">';
      return row;
    }

    function openConversation(index) {
      currentId = index;
      document.getElementById('heading').textContent = names[index];
      messages.innerHTML = '';
      messages.dataset.batch = '0';
      for (let i = 0; i < 4; i++) messages.append(message('new', index, i));
      messages.append(message('new', index, 0)); // duplicate URL: should be downloaded once
      messages.append(message('shared', 0, 0)); // same URL in every chat: reused, not re-downloaded
      messages.scrollTop = 0;

      // Simulate the DM API response the real page fetches when a conversation
      // opens, so the network interception path is exercised too.
      fetch('/api/im/message/list/?thread=' + index)
        .then((response) => response.json())
        .catch(() => {});
    }

    document.querySelectorAll('[data-e2e="dm-conversation-item"]').forEach((row) => {
      row.addEventListener('click', () => openConversation(Number(row.dataset.id.slice(1))));
    });

    messages.addEventListener('scroll', () => {
      if (currentId === null || messages.scrollTop > 2) return;
      const batch = Number(messages.dataset.batch || 0);
      if (batch >= 2) return;
      messages.dataset.batch = String(batch + 1);

      const frag = document.createDocumentFragment();
      for (let i = 0; i < 4; i++) {
        frag.append(message('old', currentId, batch + '-' + i));
      }
      messages.prepend(frag);
    });
  </script>
</body>
</html>`;

let downloaderImageRequests = 0;

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/images/') && req.headers.referer === 'https://www.tiktok.com/') {
    downloaderImageRequests++;
  }

  if (req.url === '/' || req.url.startsWith('/?')) {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(html);
    return;
  }
  if (req.url.startsWith('/images/')) {
    res.setHeader('content-type', 'image/svg+xml');
    res.end(svg(req.url.includes('avatar') ? '#94a3b8' : '#0ea5e9'));
    return;
  }
  if (req.url.startsWith('/api/im/message/list')) {
    const threadId = new URL(req.url, 'http://localhost').searchParams.get('thread') || '0';
    const payload = {
      data: {
        messages: [
          {
            id: 'm1',
            create_time: 1700000000,
            type: 2,
            content: JSON.stringify({
              text: 'mock caption',
              width: 100,
              height: 100,
              url: {
                url_list: [
                  `http://127.0.0.1:${port}/images/api-${threadId}.png?x-expires=1&x-signature=abc`,
                ],
              },
            }),
            sender: {
              user_id: 'u1',
              nickname: 'Mock Sender',
              unique_id: 'mock_sender',
              avatar_thumb: {
                url_list: [`http://127.0.0.1:${port}/images/avatar-${threadId}.png`],
              },
            },
          },
        ],
      },
    };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(payload));
    return;
  }
  res.statusCode = 404;
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/`;

await fs.rm(outDir, { recursive: true, force: true });
await fs.rm(profileDir, { recursive: true, force: true });

console.log(`Mock DMs at ${baseUrl}`);

async function runDownloader() {
  console.log('\nRunning downloader (headless)…');
  const child = spawn(
    process.execPath,
    [
      'download-dms.js',
      '--headless',
      '--no-auto-connect',
      '--out',
      outDir,
      '--profile',
      profileDir,
      '--limit',
      '2',
      '--scroll-delay',
      '200',
      '--thread-delay',
      '500',
      '--max-scrolls',
      '40',
    ],
    {
      cwd: root,
      env: { ...process.env, TIKTOK_DM_URL: baseUrl },
      stdio: 'inherit',
    },
  );
  return new Promise((resolve) => child.on('exit', resolve));
}

const firstExit = await runDownloader();
const requestsAfterFirstRun = downloaderImageRequests;

const secondExit = await runDownloader();
const requestsAfterSecondRun = downloaderImageRequests;

server.close();
await fs.rm(profileDir, { recursive: true, force: true });

let failures = 0;
if (firstExit !== 0) {
  console.error(`\nFAIL: first downloader run exited with ${firstExit}`);
  failures++;
}
if (secondExit !== 0) {
  console.error(`\nFAIL: second downloader run exited with ${secondExit}`);
  failures++;
}

if (!failures) {
  const entries = await fs.readdir(outDir, { withFileTypes: true });
  const threads = entries.filter((entry) => entry.isDirectory() && entry.name !== 'debug');
  console.log(`\nThread folders: ${threads.length}`);
  if (threads.length !== 2) {
    console.error('FAIL: expected 2 thread folders');
    failures++;
  }

  let copied = 0;
  for (const thread of threads) {
    const folder = path.join(outDir, thread.name);
    const files = await fs.readdir(folder);
    const media = files.filter(
      (file) => file !== 'manifest.json' && file !== 'urls.txt' && file !== 'metadata.json',
    );
    console.log(`  ${thread.name}: ${media.length} media file(s)`);
    if (media.length < 14) {
      console.error(`FAIL: expected at least 14 media files in ${thread.name}`);
      failures++;
    }

    if (!existsSync(path.join(folder, 'metadata.json'))) {
      console.error(`FAIL: missing metadata.json in ${thread.name}`);
      failures++;
    }

    const manifest = JSON.parse(await fs.readFile(path.join(folder, 'manifest.json'), 'utf8'));
    copied += (manifest.files || []).filter((file) => file.copiedFrom).length;
  }

  const rootMetadataPath = path.join(outDir, 'metadata.json');
  const rootCsvPath = path.join(outDir, 'metadata.csv');
  if (!existsSync(rootMetadataPath) || !existsSync(rootCsvPath)) {
    console.error('FAIL: root metadata.json/metadata.csv missing');
    failures++;
  } else {
    const rootMetadata = JSON.parse(await fs.readFile(rootMetadataPath, 'utf8'));
    const apiRows = (rootMetadata.files || []).filter((row) =>
      String(row.sourceUrl || '').includes('/images/api-'),
    );
    if (
      !apiRows.some(
        (row) =>
          row.senderName === 'Mock Sender' &&
          row.text === 'mock caption' &&
          Boolean(row.sentAt),
      )
    ) {
      console.error('FAIL: message metadata (sender/text/time) was not written');
      failures++;
    }

    const csv = await fs.readFile(rootCsvPath, 'utf8');
    if (!csv.includes('Mock Sender') || !csv.includes('mock caption')) {
      console.error('FAIL: metadata.csv does not contain the message metadata');
      failures++;
    }
  }

  console.log(`  copied from another chat: ${copied}`);
  if (copied < 1) {
    console.error('FAIL: expected the shared image to be copied into the second chat');
    failures++;
  }

  console.log(`  downloader image requests, first run:  ${requestsAfterFirstRun}`);
  console.log(`  downloader image requests, second run: ${requestsAfterSecondRun}`);
  if (requestsAfterSecondRun !== requestsAfterFirstRun) {
    console.error('FAIL: the second run re-downloaded media that already existed');
    failures++;
  }
}

if (failures) {
  console.error(`\n${failures} integration check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nIntegration check passed.');
  await fs.rm(outDir, { recursive: true, force: true });
}
