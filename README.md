# Language Listen

Plays Anki decks hands-free, with the screen off: hear a card's front, a pause, then its back, card after card. For walks, runs and transit. Anki itself won't do this.

- **Android app** (`com.marcuskivi.languagelisten`): Capacitor 8. A native foreground service (`SessionService`) renders speech to files and plays the whole session, so it keeps going with the screen off. A bottom ad banner can be switched off.
- **Website**: https://marcuskivi.com/language-listen/ — the same page, but in the browser it only plays while the screen is on.
- **Ready-made decks**: a catalogue of sentence decks built from Tatoeba (`tools/smart-deck/`, `tools/packs/`), downloaded in the app.

"Anki" is a trademark, so it stays out of the app's name. The folder is still called `anki-stream`.

## Develop

```sh
npm install
npm run dev     # the website at http://localhost:5173
npm test        # node --test over test/*.test.js
```

Capacitor 8's CLI needs Node 22. The scripts below run it through `npx node@22`.

## Build the app

- `scripts/build-apk` — debug APK in `build/`, signed with this machine's debug key.
- `scripts/build-release` — the signed `.aab` for Play and the matching `.apk`. Needs the upload key and the real AdMob IDs, which it fetches from `~/.config/language-listen` on the VPS. `--test-ads` builds only the APK, with Google's test ads.
- **GitHub Actions** (`.github/workflows/release.yml`) runs the same script:
  - push a tag `vX.Y.Z` (it must match `version` in `package.json`) to build the `.aab` and `.apk`. They appear as an artifact on the run's page.
  - **Run workflow** by hand, with "test ads", to get only a test-ads APK.
  - Secrets: `LL_KEYSTORE_BASE64` and `LL_KEYSTORE_PASS` (set), plus `ADMOB_APP_ID` and `VITE_ADMOB_BANNER_ID` (needed for a Play build).

Play needs a higher `versionCode` for every upload. It comes from `version` in `package.json` (1.2.3 → 10203), so bump that first.

## Publish

- `scripts/deploy` — website to `/dev/language-listen/`, and with `public` to `/language-listen/`.
- `scripts/publish-packs` — the deck catalogue.
- Google Play: see [LAUNCH.md](LAUNCH.md) for what's left and how.

## More

- [LAUNCH.md](LAUNCH.md) — the Play release checklist.
- [DECK-CATALOGUE.md](DECK-CATALOGUE.md) — how the ready-made decks are built and served.
- [store/README.md](store/README.md) — store texts and graphics.
- [project-plan.md](project-plan.md) — the original plan.
