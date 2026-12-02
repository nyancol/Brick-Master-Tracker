# PR phases — check the one that applies, delete the other

Closes #

## Phase 1 — Spec (Draft PR)

- [ ] Scope frozen from issue discussion (ambiguity resolved in the issue, wording refined here)
- [ ] `openspec/changes/<slug>/{proposal,design,tasks}.md` + `specs/` deltas committed
- [ ] Out-of-scope section explicit in `proposal.md`
- [ ] No `server/` / `src/` / `shared/` changes in this phase
- [ ] Reviewers approved scope; `spec-ready` label applied

Trigger implementation with a maintainer PR comment: `@orca-bots brick-operator implement` (spec is now frozen).

## Phase 2 — Implementation (Ready for Review)

- [ ] Implemented against the locked spec; spec changes (if any) re-approved in PR comments
- [ ] `mise run check` green (typecheck + format:check + build)
- [ ] `ci.yml` + `sast.yml` green
- [ ] i18n: every user-facing string exists in both `src/locales/en.ts` and `fr.ts` (if UI touched)
- [ ] PR marked Ready for Review; human merges (agent never merges, never claims preprod, never pushes tags)
