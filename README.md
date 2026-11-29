# Health View

A private health timeline with a static frontend and a Google Drive folder as its
store. Landscape screens use a horizontal timeline; portrait screens use a vertical
timeline. Month, week and day zoom levels group facts into progressively smaller
periods. Search, event-type filters, source details and laboratory trends run in
the browser. Prescriptions are distinguished from confirmed use; approximate and
unknown dates remain visibly uncertain.

## Run locally

Requires Node 22 or later. Run `npm install`, `npm run build`, then `npm run dev`.
Open http://127.0.0.1:5187/ and import a Markdown record or prepared JSON snapshot.
The default page contains no personal records. The demo is fictional.

For an authenticated loopback preview of an existing private Markdown file:

```powershell
npm run dev -- --history "C:\private\medical_history.md"
```

The preview key is written outside Git in `%LOCALAPPDATA%\HealthView\preview-instance.json`.
Open the URL with `#<key>` once; the frontend removes the fragment immediately and
keeps it in memory. An unkeyed browser cannot read the private preview endpoint.

## Drive store and PC worker

Use a private/shared **health-data** folder. Share that folder only with the people
who should read these records. Do not publish records through GitHub Pages.

The browser's Sources & connection dialog accepts a Google OAuth **Web** client ID
and folder link. Enable Drive API, configure consent/test users, and authorize the
exact frontend origin in Google Cloud. Google Identity Services requests read-only
Drive access. Access tokens and medical records stay in memory, not localStorage,
sessionStorage or IndexedDB. Refresh reuses unchanged file revisions in this tab.
Reconnect after a reload or token expiry.

The viewer reads `health-timeline.json` from the selected folder, or Markdown files
if no prepared snapshot exists. A prepared snapshot takes precedence to avoid
counting derived events twice. Preparation time and source text remain available.

The PC does deterministic parsing, validation and source fingerprinting:

```powershell
npm run ingest -- --input "C:\private\history.md" --out "G:\My Drive\health-data"
npm run ingest -- --input "C:\private\history.md" --out "G:\My Drive\health-data" --watch
```

Use your actual private or Drive Desktop synced directory. The watcher checks once
a minute and writes atomically only when the source changes. Google Drive Desktop
handles cloud upload; this worker needs no OAuth tokens. Browser-side file import
and snapshot export also work entirely offline after loading the app.

This version supports Markdown history and prepared JSON. OCR/PDF extraction,
automatic clinical interpretation and prescription management are not implemented.
Source text is displayed as text and is never executed as instructions or HTML.

## Validation

`npm test` verifies source dates, unknown adherence, lab bounds, filtering, grouping,
Drive revisions and private output boundaries. `npm run build` copies only the
explicit public asset allowlist. Do not place real records in source/test fixtures.

