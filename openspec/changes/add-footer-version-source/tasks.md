## 1. Build-time version

- [x] 1.1 Read `package.json` in `vite.config.ts` and inject `__APP_VERSION__` via `define` (display form, e.g. `v0.5.0`)
- [x] 1.2 Declare `__APP_VERSION__` in `src/vite-env.d.ts` so typecheck passes

## 2. Footer colophon

- [x] 2.1 Add `footer.source` to en ("Source") and fr ("Code source")
- [x] 2.2 Add `src/components/kitsch/VersionColophon.tsx` (version + repo link, era-default footer link styling, no new motion) and render it in the home footer between the fine print and the construction badge

## 3. Verification

- [x] 3.1 `pnpm typecheck`, `pnpm format:check`, `pnpm build` pass; built bundle contains the frozen version and no raw `__APP_VERSION__` identifier
- [x] 3.2 Isolated prod server + Playwright: colophon renders in Day and Dungeon, en and fr ("Source" / "Code source"), link opens the repo in a new tab with `rel="noopener noreferrer"`; reduced-motion load unaffected
- [ ] 3.3 PR checks green on GitHub
