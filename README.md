# TikTok DM Downloader

A desktop app and CLI that download the **images, GIFs, stickers and videos** from your own TikTok direct messages. One folder per conversation, with a picker for exactly which chats and files to keep, and a folder picker for where to save.

The desktop app is a control panel. It drives a real Chrome window through Playwright, so your normal TikTok login works, and it never puts passwords or cookies in the app itself.

> Use this only with your own account and media you are allowed to keep. It is not affiliated with TikTok.

---

## Desktop app

### Run it

```bash
npm install
npm start
```

The control panel opens:

1. **Browser** — choose an already open debuggable Chrome window, or click **Open TikTok browser**.
2. If TikTok asks you to log in, do it in the Chrome window. The app waits and continues automatically when your Messages list appears. It remembers that browser profile, so the next launch does not ask again.
3. **Conversations** — click **Load conversations**, then tick the people you want.
4. **Media** — click **Find media**. The app opens each selected chat, scrolls its history and lists the images/GIFs/videos it found. Tick the files you want, or use **Select visible** / the filters.
5. **Save** — choose a folder with **Browse…**, then click **Download selected**.

The app can be left open while it works; the Chrome window is the TikTok browser and the Electron window is the control panel. Opening a chat to scan it may mark messages as read.

### Reusing a login or an existing window

- **Already-open Chrome window:** it appears in the Browser list **only if Chrome was started with remote debugging**. Select it and click **Use this window**; the app reuses that window and its login.
- **Existing profile folder:** click **Profile folder…** and choose the Chrome user-data folder you already use. When the app later launches **Open TikTok browser**, it uses that profile, including its TikTok login. The project's existing `.tiktok-profile/` is chosen automatically when the app is started from this folder.
- **The app's own browser:** if no existing profile is chosen, the app creates a persistent profile in its app-data folder. Sign in once; later launches reuse it.
- **Use my Chrome profile:** click this button. If Chrome is open, the app asks to close it, then copies the essential files of the Chrome profile that is signed in to TikTok. If several Chrome profiles are signed in, it asks which one to use by name and account (for example **Navegante (Profile 5)**); the profile you last used in Chrome is preselected. Your original Chrome profile is untouched, and you can reopen Chrome afterwards. This is the way to use your normal Chrome **user/session** without a login; Chrome still does not allow attaching to the already-open tab itself.
- **Paste cookies:** click **Paste cookies…** and paste a `Cookie` request header copied from a signed-in `tiktok.com` request (DevTools → Network → any `tiktok.com` request → Headers → Request Headers), or a JSON export from a cookie extension. Only TikTok cookies are kept, and the text must contain `sessionid`, `sessionid_ss` or `sid_tt`. This makes no login request, so it is not affected by TikTok's password rate limit. Treat cookies like a password: they are stored only in the app's browser profile.
- The portable exe also looks for `.tiktok-profile/` next to itself and one level up. Keeping the exe in `dist/` (inside this project) therefore reuses the existing CLI login automatically.

A normally launched Chrome window cannot be attached to. That is a Chrome limitation, not an app setting — the browser has to expose a debugging port for Playwright. The app's **Open TikTok browser** and **Profile folder…** options cover the normal cases without needing to launch Chrome yourself.

> If Chrome is already running with the profile you select, the app may not be able to open it. Close that Chrome window first, or select the already-open debuggable window from the Browser list instead.

### Build the Windows exe

```bash
npm run dist
```

This produces a portable app:

```
dist/TikTok-DM-Downloader-1.1.1.exe
```

Run it directly; no installer is required. It uses the Chrome or Edge installed on the machine (set `CHROME_BIN` if neither is found in the usual place).

- The exe is **not code-signed**, so Windows SmartScreen may show a warning. Use **More info → Run anyway** if you built it yourself.
- The `dist/win-unpacked/` folder is the same app in unpacked form, useful for troubleshooting.
- For an installer instead: `npm run dist:installer`.

The app's own persistent profile is stored under `%APPDATA%/TikTok DM Downloader/` when it is run as an installed/portable app. The save folder is remembered separately.

The default save folder is your normal **Downloads** folder. Use **Browse…** to choose a different folder.

---

## Output and de-duplication

```
Downloads/
├── metadata.json
├── metadata.csv
├── media-index.json
├── Alice [1a2b3c]/
│   ├── 3f8c9d2a1b4e6f70.webp
│   ├── 8a1c0f5d2e9b7c34.gif
│   ├── manifest.json
│   └── metadata.json
└── Bob [9d0e1f]/
    ├── 4b7a2c9e0d1f3a56.webp
    ├── manifest.json
    └── metadata.json
```

- Folder names use the conversation name plus a short stable hash.
- File names are hashes of the media URL path, so changing signed query parameters do not create duplicate files.
- `manifest.json` records the original URL, content type, size and download time for every file.
- `media-index.json` maps every media URL to a saved file across all chats.
- Before downloading, the app checks the manifest, the actual files on disk, and the global index. **Existing files are not downloaded again.**
- If the same GIF appears in two conversations, it is **copied locally** into the second folder instead of being downloaded a second time. Its manifest entry records `copiedFrom`.
- The app scans and downloads only selected chats and selected files; the CLI can still download everything.

### Metadata files

For every download, the app and CLI write:

- **`metadata.json`** — a root file with every file from every conversation.
- **`metadata.csv`** — the same rows in spreadsheet form (UTF-8 with BOM).
- **`<conversation>/metadata.json`** — the rows for that conversation.

Each row contains:

| Field | Meaning |
| --- | --- |
| `conversation`, `conversationUid` | The chat and its stable ID |
| `file` | Saved file name |
| `kind` | `image`, `gif`, `webp` or `video` |
| `contentType`, `bytes` | Response type and size |
| `sourceUrl` | Original media URL (signed URLs expire) |
| `downloadedAt`, `copiedFrom` | Download time and local-copy source, if reused |
| `messageId`, `messageType` | Source DM message, when the API exposed it |
| `senderId`, `senderName`, `senderUsername` | Sender, when available |
| `sentAt` | Message timestamp in ISO form |
| `text` | Message caption/text, when available and not media JSON |
| `width`, `height`, `isSticker` | Media hints from the message |

Message-level fields depend on what TikTok returns to the web app. Media found only through the page DOM still gets all file-level fields and the conversation. Metadata is written after every chat, so a partial run still leaves consistent files.

---

## WhatsApp stickers

The app has a **Sticker Maker** tab:

1. Add images, GIFs, or animated WebP files — either pick files, scan a folder, or click **Add from TikTok downloads** to select from the conversation folders the downloader saved (it reads their `manifest.json` files). It defaults to your Downloads folder.
2. Set a pack name and author, and choose **fit with transparent padding** or **crop to square**.
3. Click **Make stickers**. Each one is converted to a **512×512 WebP**:
   - static stickers are kept under **100 KB**
   - animated stickers are kept under **500 KB** and capped at **10 seconds**
4. Review the previews, untick anything you don't want, and click **Save sticker pack**.

It writes both:

- a folder of individual `sticker_001.webp` files plus `contents.json`
- a `.wastickers` file ready for a WhatsApp sticker import app

WhatsApp itself does not import sticker files directly on desktop. Use a trusted sticker app on your phone to open the `.wastickers` pack and add it to WhatsApp. Supported sources are images, GIFs and animated WebP; videos are not converted.

### WhatsApp Web and syncing

- WhatsApp Web **cannot** import a `.wastickers` file or a local folder of WebP files. There is no supported API or browser action for adding a sticker pack directly to WhatsApp Web.
- Add the pack on the **primary phone** using a sticker-import app. Once the pack is installed in WhatsApp on that phone, it appears in the sticker picker on linked devices, including WhatsApp Web and Desktop. Reload WhatsApp Web if it was already open.
- The sync is through WhatsApp's own linked-device system, not through a shared folder. Putting the `.wastickers` file in OneDrive, Google Drive or Downloads does not add it to WhatsApp Web.
- From WhatsApp Web you can still send an individual `.webp` as an image/document, but that does not put it in the sticker tray.
- Browser extensions or scripts that try to inject stickers into WhatsApp Web are unsupported; this app does not do that.

---

## CLI

`npm start` now opens the desktop app. The original command-line tool is still available:

```bash
npm run cli
```

or:

```bash
node download-dms.js --help
```

The CLI keeps its options, including `--only`, `--limit`, `--include-videos`, `--dry-run`, `--list-threads`, `--debug`, `--out`, `--profile`, `--connect` and `--no-auto-connect`. It shares the same browser discovery, de-duplication and media scanner as the app.

Useful CLI commands:

```bash
# Try two conversations with diagnostics
node download-dms.js --limit 2 --debug

# Only some people, including video-style stickers
node download-dms.js --only "alice|bob" --include-videos

# List conversations without downloading
node download-dms.js --list-threads
```

For a reusable Chrome window for the CLI:

```bash
npm run chrome   # one-time window, log in and leave it open
npm run cli      # attaches to it, no new login
```

The CLI's persistent profile is `.tiktok-profile/`. The desktop app uses that same profile automatically when started from this project folder.

---

## What gets downloaded

- Images and photos sent in DMs
- Animated GIFs and stickers (TikTok's picker often serves them as animated **WebP** — they still animate in browsers)
- Custom stickers where they are images
- Optional videos and video-style stickers with `--include-videos` (CLI) or the **Videos** filter (app)

Avatars, profile pictures, icons, emoji fonts and small UI images are filtered out. Shared-post or link-preview thumbnails may appear in the media list; deselect them if you do not want them.

## Troubleshooting

**The app opened a new Chrome window instead of my normal one**

Chrome does not allow external tools to attach to a **normal, already-open tab**. That is a Chrome security restriction, not an app setting. The app shows a note in the Browser section when it detects an ordinary Chrome window.

The app's **Open TikTok browser** window uses your existing saved TikTok profile (`.tiktok-profile/` when present), so it does not ask you to sign in again. Keep that window open and future app launches reconnect to it. To reuse a different profile, choose **Profile folder…**; the app can then launch its own controllable window with that profile. **Use my Chrome profile** offers to close Chrome, lets you pick which signed-in Chrome profile to copy (for example **Navegante**), and opens that copy with your login. An already-open normal tab still cannot be attached to without a companion browser extension.

To use an existing window directly, it must have been started with remote debugging; such windows appear in the Browser list.

**"Could not list browsers" / no window appears**

- Start Chrome/Edge normally first, or use **Open TikTok browser**.
- Only local debugging endpoints are accepted.
- If Chrome is using the chosen profile, close that Chrome window and try again.

**The app is waiting for login**

- Find the Chrome window the app opened, sign in, and leave the DM list open.
- The app checks every couple of seconds. You can click **Retry** at any time.
- A captcha, notification prompt or region dialog can block the list; handle it in Chrome.
- The app reuses the tab it opened. If an older run left several TikTok tabs in that window, closing the browser once and using **Open TikTok browser** again leaves a single tab.

**TikTok says “Número máximo de tentativas atingido. Tente mais tarde.”**

That is TikTok's own login rate limit, usually raised after a burst of failed attempts. It is tied to the account and often the network, and clicking Retry repeatedly makes it longer. The app detects the message and shows these alternatives:

1. **Reuse a login you already have (no phone needed).** Close Chrome and click **Use my Chrome profile**. If more than one Chrome profile is signed in to TikTok, the app lists them by name (for example **Lucas**, **Navegante**, **Urbaly**) and copies the one you pick, so no new login attempt happens. A debuggable window that is already logged in works too (**Use this window**). When the app is showing the login banner, the same action is available there as **Copy my Chrome login**.
2. **Sign in with a QR code** if you have a working camera. On TikTok's login screen choose **Use QR code** and scan it with the TikTok app on your phone. It is a different sign-in path and is not counted as a password attempt.
3. **Paste cookies.** Click **Paste cookies…** and paste the `Cookie` request header from a logged-in `tiktok.com` request (DevTools → Network → any request → Headers), or a JSON cookie-extension export. The text must contain `sessionid`, `sessionid_ss` or `sid_tt`. Cookies are secrets; they are stored only in the app's browser profile.
4. **Wait 30–60 minutes** (sometimes a few hours), then sign in once with your password or phone number from the same network.
5. **Change network.** If waiting is not an option, a phone hotspot gives TikTok a different IP address.

In the CLI, the same message stops the run with these alternatives instead of waiting for a login that cannot succeed.

**No media was found**

- Open the selected chat manually in the browser and check that images render.
- Run the CLI with `--debug` to save a page dump and a per-chat URL list.
- TikTok changes its DOM occasionally. The selector arrays at the top of `download-dms.js` (`THREAD_ITEM_SELECTORS`, `MESSAGE_LIST_SELECTORS`, `CONVERSATION_LIST_SELECTORS`) are the first place to adjust.

**Downloads fail with 403 or an expired URL**

TikTok media URLs are signed and expire. The app downloads immediately after scanning, but a very long scan can outlive a URL. Re-scan and download again; existing files are skipped.

**The GIF looks static**

It is likely an animated WebP. Chrome/Edge/Firefox animate it; some older viewers do not. Convert with:

```bash
ffmpeg -i image.webp image.gif
```

**The exe is blocked by SmartScreen**

It is unsigned. Choose **More info → Run anyway**, or run the unpacked app from `dist/win-unpacked/`.

---

## Privacy and safety

- `.tiktok-profile/` and the app's browser profile contain your TikTok session cookies. **Never share them.** Delete the profile to sign the automation browser out.
- Downloads and metadata files are private. Metadata can include sender names, message timestamps and message text. `--debug` HTML dumps can contain message text; keep all of these private too.
- The app opens every selected conversation to load its history. TikTok may mark those messages as read, and the other participant may see a read receipt. It sends nothing.
- Only use this with your own account and media you have permission to keep.

## Development

```bash
npm test          # URL/payload parser tests
npm run test:mock # end-to-end CLI test against a local fake DM page
```

The mock test starts a local HTTP server with TikTok-shaped markup, lazy-loading messages and a fake DM API response, then runs the real downloader in headless Chrome. It runs twice to confirm the second pass makes **zero** media download requests, and checks that media shared between chats is copied locally. It uses a temporary profile and never touches your real login.

Project layout:

```
download-dms.js    shared core + CLI
app/               Electron main, preload and renderer
scripts/           mock integration test and Chrome helper
test/              parser tests
dist/              built Windows exe (gitignored)
```
