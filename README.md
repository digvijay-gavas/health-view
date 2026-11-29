# Health View

A personal health journal on a single proportional timeline. It runs horizontally
in landscape and vertically in portrait. Drag or scroll to move through time.
Pinch, Control-scroll, or use plus and minus with the timeline focused to zoom. Dots that would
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
JSON and can be imported again. Unsynced changes stay in the current
browser session unless exported.

The legacy `npm run ingest` command can still prepare a local version-1
snapshot. Use `npm run dev -- --history "C:\private\history.md"` to enable the
keyed preview of a private Markdown source. After sign-in, use **Import local preview** in the timeline menu to add it. The preview key stays in the private
runtime directory and is passed to the browser in the URL fragment as before.

## Google Drive

1. Enter your Market View PIN on the first screen. Health View bundles the
   same encrypted OAuth web client configuration.
2. Choose **Sign in with Google** and select the account for your journal. Health View creates
   its `health-data` folder in My Drive on first connection and reuses it on
   later connections. The timeline menu links to the folder and contains **Sign out**.
3. For setup, enable Drive API and register the exact Health View origin with
   the existing OAuth client in Google Cloud.

Health View requests `drive.file` and `drive.appdata` access. Journal files in
`health-data` are encrypted before upload. The browser derives the encryption
key from the PIN and random account-specific key material kept separately in
the application's hidden Drive data. Use the same Google account and Market
View PIN on each device. OAuth tokens, the PIN and decrypted facts stay in the
browser session.

If you saved changes with the earlier passphrase-based version, export its
journal and import that JSON into this version to move your data to the new
folder.

## PC publisher

Run the publisher on the PC holding your private Markdown history.

```powershell
npm run publish -- "C:\private\medical_history.md" --dry-run
npm run publish -- "C:\private\medical_history.md" --client "C:\private\google-desktop-client.json"
```

Use a Desktop OAuth client from the same Google Cloud project as the Health
View web client. Open the local setup URL printed by the publisher, enter your
Market View PIN there, and choose your Health View Google account. This grants
the PC publisher separate Google authorization. The publisher uses the same
Drive adapter and encryption as the timeline, skips existing journal changes,
and reads the uploaded encrypted changes back to verify the result.

On Windows, the setup page can remember the publisher for later commands
without `--client`. The saved PIN and refresh credentials are encrypted using
Windows DPAPI for the current Windows user outside the repository. The dry run
works without Google authorization and prints only counts.

## Admin page and local viewer with your data

Double-click **Health View Admin.vbs** (or run `npm run admin`) to open a page on
this PC at http://127.0.0.1:5189/. It connects Google once using the publisher's
setup flow and saves the PIN and refresh credentials in the same DPAPI vault.
**Check account** confirms that the saved account can unlock and read the journal,
and reports only a count. **Open timeline** starts the local viewer. **Disconnect**
removes the saved credentials. The journal in Drive is not changed.

The local viewer (`npm run dev:local`, http://127.0.0.1:5188/) serves `src/`
directly, so you only need to reload to see edits. It fills the saved PIN and
skips the Google popup. Drive calls go through the local server with the saved
credentials, so the browser never holds a real Google token. Drive is read-only by default, so dev code
cannot change the journal, and edits made there fail to sync. Set `HV_DEV_WRITE=1`
to allow writes. Both servers listen on 127.0.0.1 only and check the Host header.
The admin page needs the session key from its launcher. Neither one is copied
into `dist/`. The local viewer hands the saved PIN to any same-origin page on
its port, so run it only on your own Windows account.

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
