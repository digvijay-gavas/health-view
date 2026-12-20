---
name: app-development
description: How health-view is planned, decided and built. Use for any feature, fix, refactor or review in this repository. Points to the private app-development skill in view-back, which holds the roadmap (epics, plan items, tasks), the ARCs and the rules for every *-view app.
---

# App development (health-view)

This repository is public: it holds only the website, its View Back module and tests.
The plans, decisions and rules live privately in **view-back**, next to this repo.

Read first, from the local clone `../view-back`:

- `../view-back/.claude/skills/app-development/SKILL.md` (how a change is made, house style)
- `../view-back/.claude/skills/app-development/rules.md`
- `../view-back/roadmap/` (the task you are working on, its plan item and epic)
- `../view-back/arc/health-view/` (the decisions for this app; code names them as `(ARC-nnnn)`)

If `../view-back` is missing, clone it (`git clone https://github.com/digvijay-gavas/view-back.git ../view-back`);
if that fails (private repo, no access), tell the user instead of guessing.

Never copy ARC, task or plan content into this repository (rule R1): name an ARC by its id only.
