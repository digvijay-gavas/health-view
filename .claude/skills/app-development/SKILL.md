---
name: app-development
description: How to build and change health-view in the owner's house style and architecture. Use for any feature, fix, refactor or review in this repository (viewer, journal, import/extraction, PC publisher, docs, commits). Points to the shared app-development skill in the private skills repo and adds this repo's specifics.
---

# App development (health-view)

The canonical skill lives in the private repo
https://github.com/digvijay-gavas/skills (`app-development/`). This file only
points to it and lists what is specific to health-view.

## Load the shared skill first

Read these from the local clone (sibling of this repo):

- `../skills/app-development/SKILL.md`
- `../skills/app-development/references/architecture.md`
- `../skills/app-development/references/conventions.md`
- `../skills/app-development/references/arc-template.md` (only when writing an ARC)
- `../skills/app-development/references/protecting-live-calls.md` (only for relays or PC access)

If `../skills` is missing, clone it next to this repo
(`git clone https://github.com/digvijay-gavas/skills.git ../skills`); if it exists,
`git -C ../skills pull` when the content looks stale. If cloning fails (private repo,
no credentials), tell the user instead of guessing the conventions.

## How health-view maps onto the architecture

| Piece | Here |
| --- | --- |
| Static viewer | `index.html` + `src/` (`app.js` shell; pure modules `journal.js`, `timeline.js`, `model.js`) |
| Store | Google Drive `health-data`: plain JSON journal batches (`src/journal-drive.js`; ARC-0003) |
| Local helpers | `scripts/ingest.mjs` (loopback extraction API using Claude Code CLI), `scripts/publish.mjs` (encrypted PC publisher) |
| PC host | View Back (`../view-back`, private): Google login, admin page, dev bypass. This repo's part is `view-back.module.mjs` + `scripts/pc.mjs` (ARC-0002) |
| PIN / OAuth | Same PIN as market-view unlocks the encrypted client ID (`src/oauth-config.js`) |
| Decisions | `docs/ARC-0001.md` (private journal and proportional timeline), `docs/ARC-0002.md` (PC tools in View Back), `docs/ARC-0003.md` (plain journal) |

Health data is more sensitive than market data: the journal is plain JSON in Drive
for now (ARC-0003, the owner's choice until shared encryption is designed), so fixtures and demo data (`src/demo.js`) are synthetic only, and nothing
health-related goes into logs, commit messages or tests.

Dev server: `npm run dev` on 5187.
