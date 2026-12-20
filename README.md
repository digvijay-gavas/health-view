# Health View

A personal health journal on a single proportional timeline. It runs horizontally
in landscape and vertically in portrait. Drag or scroll to move through time.
Pinch, Control-scroll, or use plus and minus with the timeline focused to zoom. Dots that would
overlap become clusters with category names and counts. Select a cluster to see
each fact or zoom to its dates.

## Out-of-range lane

Two thin lines run beside the timeline (down the right edge in portrait, along the
bottom in landscape). They stand for the lower and upper bound of every measured
parameter at once. A reading inside its range draws nothing. A reading outside
pokes past the bound it crossed: left or down when low, right or up when high.
The spike's length uses one scale for every parameter, log2 of the value over the
bound, so half the lower bound or double the upper bound fills the lane. Select a
spike to open its report. The details list each value outside its range and give
the range used.

A reference range printed on the report wins. Extraction now records it as `low`
and `high` on each measurement. Without one, `src/ranges.js` supplies typical adult
ranges for about 100 parameters: blood count, iron and vitamins, sugar, kidney and
electrolytes, liver, lipids, thyroid and hormones, inflammation and clotting, and
vital signs. Where the ranges for men and women differ it uses the wider span.
Bounds convert into common alternative units. A name or unit it does not recognise
gets no range rather than a guessed one. Typical ranges are a prompt to look, not
a finding.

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

Health View requests full `drive` access (plus `drive.appdata`, only to move older
journals over). Journal changes are saved as plain JSON files in `health-data`, like
Market View's `market-data` (decision ARC-0003, kept privately in view-back): they are protected by
who can open your Google Drive, not by the PIN. The PIN only unlocks the sign-in
settings. OAuth tokens stay in the browser session.

Journals saved before ARC-0003 were encrypted. On the next sign-in with your PIN, the
website rewrites each encrypted file as a plain one and moves the encrypted file to
Drive trash; until then the PC tools say the website needs one sign-in.

## PC tools (through View Back)

The PC side of Health View runs inside **View Back**, the private host every *-view app
shares on this PC (`../view-back`; decision ARC-0002, kept privately there). View Back owns the
one Google login (the published "view-back" Desktop app, so it does not expire), the
admin page and the scheduled task; this repo brings only its module
(`view-back.module.mjs`). Its page in View Back Admin is described as data in
`scripts/pc.mjs` (`PAGE`); View Back draws it.

One-time setup on a PC:

1. Clone `view-back` next to this repo and run `npm run register` here.
2. Open **View Back Admin** (double-click `View Back Admin.vbs` in view-back, or
   `npm run admin`), connect Google and open **Health View**.
3. **Check account** reads the journal and reports only a count. For the developer
   viewer, also save your Market View PIN there (it fills the website's PIN screen).

The PC reads the same plain journal files in `health-data` and needs no PIN for them.
It never creates a journal: until the website has made one (or rewritten an older,
encrypted one) it asks for one sign-in on the website.

### Publisher

```powershell
npm run publish -- "C:\private\medical_history.md" --dry-run
npm run publish -- "C:\private\medical_history.md"
```

The publisher uses View Back's Google login and the same Drive adapter as the timeline,
skips existing journal changes, and reads the uploaded changes back to verify the
result. The dry run works
without Google and prints only counts.

### Local viewer with your data (developer only)

`npm run dev:local` (http://127.0.0.1:5188/, or **Open local viewer** on the Health View
page) serves `src/` directly, so a reload shows your edits. It fills the saved PIN and
skips Google sign-in: Drive calls go through View Back's proxy, so the browser never holds
a real Google token. Drive is read-only by default, so dev code cannot change the journal;
`npm run dev:local -- --write` allows writes. It listens on 127.0.0.1 only, checks the
Host header and is never copied into `dist/`. It hands the saved PIN to any same-origin
page on its port, so run it only on your own Windows account. It is a developer tool, not
part of what is shipped.

## Inbox: reports, prescriptions, receipts and notes

The round **+** opens the inbox: choose a photo or PDF (under 8 MB), add a note if you like,
and press **Send**. No date is asked; it comes from the photo, the PDF or your note. The
upload is saved in your Google Drive under `health-data/inbox/<upload>/`: the original file
as uploaded and a `note.json` with what you typed and when.

Your PC reads new uploads with Claude Code once a day (21:00 by default) or when you press
**Process inbox now** on Health View's page in View Back Admin. The model is a setting there
(Sonnet by default). Claude runs without tools and must answer in a fixed format. First it
names the kind of upload; each kind you have approved has a **skill**, the way that kind is
read. Then it reads the upload with that skill.

The facts go on the timeline straight away:

- **Trusted:** read with a skill you have accepted before, and every check passed (a date, a
  unit, not unclear, not already there that day, close to the last value). Shown like any
  other fact.
- **Not checked yet:** a new kind of upload, a failed check, or something hard to read.
  Shown with a hollow dot until you open it and tap **Looks right** (or **Fix**).

A note can also correct an earlier reading ("the 4 Dec weight was 68.8"): the PC fixes that
fact, and the old value stays in the journal's history. When an upload teaches something new,
the PC drafts a change to the skill. It appears in the inbox under **New ways of reading
uploads** for you to approve or reject with one tap. Only approved skills are used.

Every fact from an upload keeps a link to it, so its detail view opens the original in Drive
and shows your note. Read uploads move to `health-data/inbox/done/` with a `proposal.json`
saying what was read, with which skill and model, on which PC and when. An upload Claude
could not read shows why, and **Try again** sends it back.

Claude Code is found at `HEALTH_CLAUDE_EXECUTABLE`, or where it is usually installed on
Windows.

## Verification

Run `npm test` for function and service tests. Set `HEALTH_BROWSER_TESTS=1`
to also run the Playwright browser test. `npm run build` packages only public
app assets.
