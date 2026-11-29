# Health View

A personal health journal on a single proportional timeline. It runs horizontally
in landscape and vertically in portrait. Drag or scroll to move through time.
Pinch, Control-scroll, or use the slider to zoom continuously. Dots that would
overlap become clusters with category names and counts. Select a cluster to see
each fact or zoom to its dates.

## Run locally

Requires Node 22 or later.

```powershell
npm ci
npm run build
npm run dev
```

Open http://127.0.0.1:5187/. Use **Add fact** for weight, exercise, doses taken,
prescriptions, meals (including missed meals), fasts, tests, symptoms, and other
notes. The journal keeps dated facts, approximate date windows, and undated
facts. A prescription and a reported dose are separate categories.

## Import and export

Import legacy Health View snapshots, Markdown histories, plain text, or an
exported journal. For simple dated facts, use one line per fact.

```markdown
- 2026-11-12 | weight | 72.4 kg
- 2026-11-13 | dose taken | Example tablet | With breakfast
- 2026-11-14 | meal | Missed lunch
- 2026-11-14 .. 2026-11-15 | fast | Overnight fast
```

**Visible timeline** exports the facts represented by the current dots and
clusters. **Selected date range** exports every current fact that overlaps
the chosen days. **Change history** exports additions, edits, and deletions,
optionally limited by change time and event date range. Exports are readable
JSON and can be imported again. Without Drive, changes stay in the current
browser session unless exported.

The legacy `npm run ingest` command can still prepare a local version-1
snapshot. Use `npm run dev -- --history "C:\private\history.md"` to enable the
keyed preview of a private Markdown source. The preview key stays in the private
runtime directory and is passed to the browser in the URL fragment as before.

## Google Drive

1. In the **Google Drive** dialog, choose Market View's `src/config.js` or a JSON
   file containing its encrypted OAuth configuration. Enter the same Market View
   PIN to unlock the same web OAuth client ID.
2. Choose a separate journal passphrase of at least 12 characters. Use the same
   journal passphrase on each device.
3. Sign in to the Google account where you want the journal. Enable Drive API and
   register the exact Health View origin with the OAuth client in Google Cloud.

Health View requests a fresh `drive.appdata` token. Journal files use a
Health View prefix in the signed-in account's private Drive application-data
space. The browser encrypts new changes with AES-256-GCM and a
PBKDF2-SHA-256-derived key before uploading. The app downloads and merges change
files on connect and sync. OAuth tokens, passphrases and unencrypted facts stay
in browser memory.

## Report and photo extraction

Report extraction is opt-in on the loopback server. Install Claude Code, configure
the CLI account permitted to process the data, and start the server with
`HEALTH_CLAUDE_EXECUTABLE` set to the absolute path to the native Claude
executable or its JavaScript entry point.

```powershell
$env:HEALTH_CLAUDE_EXECUTABLE = 'C:\path\to\claude.exe'
npm run dev
```

In **Import**, enter a description, add a PDF/JPEG/PNG/WebP file under 8 MB, or
do both. **Send for extraction** submits the chosen material to Claude. Review
the dates, values and statuses before checking the facts you want to add.
Extraction returns transcribed facts for review. The source file stays out of the
journal and Google Drive sync.

## Verification

Run `npm test` for function and service tests. Set `HEALTH_BROWSER_TESTS=1`
to also run the Playwright browser test. `npm run build` packages only public
app assets.
