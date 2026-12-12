## Why

The footer carries the 1998 page furniture (visitor counter, webring, badges, fine print) but never says which build you are looking at, and nothing leads back to the source. A small colophon — the running version next to a link to the repository — fixes both and matches the era's footer habit of a small "site info" line.

## What Changes

- Add a version/repository colophon to the home footer: the running app version (e.g. `v0.5.0`) frozen from `package.json` at build time via a Vite `define` constant (`__APP_VERSION__`), next to a link to https://github.com/nyancol/Brick-Master-Tracker (new tab, `rel="noopener noreferrer"`).
- Link label ("Source" / "Code source") added to both the en and fr dictionaries; rendered with the existing era-default footer link styling so both Day and Dungeon themes stay correct.
- No motion is introduced, so `prefers-reduced-motion` needs no new handling.

## Capabilities

### New Capabilities
- None.

### Modified Capabilities
- `medieval-theme`: ADDED "Version and Source Colophon" requirement alongside the existing footer page furniture.

## Impact

- Affected code: `vite.config.ts` (build-time version constant), `src/vite-env.d.ts` (type declaration, new), `src/components/kitsch/VersionColophon.tsx` (new), `src/pages/home.tsx` (render it in the footer), `src/locales/en.ts` + `src/locales/fr.ts` (one label).
- No API, data, or server changes; no new dependencies; no version bump (release prep happens separately).
