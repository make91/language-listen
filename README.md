# Language Listen

Plays Anki decks hands-free, with the screen off: hear a card's front, a pause, then its back, card after card. For walks, runs and transit. Anki's own apps can auto-advance and read cards aloud, but only with the screen on and the app open.

- **Android app**: [Google Play](https://play.google.com/store/apps/details?id=com.marcuskivi.languagelisten) (`com.marcuskivi.languagelisten`). Capacitor 8. A native foreground service (`SessionService`) renders speech to files and plays the whole session, so it keeps going with the screen off. Free, with no ads.
- **Website**: https://marcuskivi.com/language-listen/ — the same page, but in the browser it only plays while the screen is on.
- **Ready-made decks**: a catalogue of sentence decks built from Tatoeba (`tools/smart-deck/`, `tools/packs/`), downloaded in the app.

## Develop

```sh
npm install
npm run dev     # the website at http://localhost:5173
npm test        # node --test over test/*.test.js
```

Capacitor 8's CLI needs Node 22. The scripts below run it through `npx node@22`.

## Build the app

- `scripts/build-apk` — debug APK in `build/`, signed with this machine's debug key.
- `scripts/build-release` — the signed `.aab` for Play and the matching `.apk`. Needs the upload key, which it fetches from `~/.config/language-listen` on the VPS. It fails if an ad SDK or the advertising ID permission is in the APK, since Play's Data safety form says the app collects no data.
- **GitHub Actions** (`.github/workflows/release.yml`) runs the same script:
  - push a tag `vX.Y.Z` (it must match `version` in `package.json`) to build the `.aab` and `.apk`. They appear as an artifact on the run's page.
  - **Run workflow** by hand to build the same from any branch, to try the APK first.
  - Secrets: `LL_KEYSTORE_BASE64` and `LL_KEYSTORE_PASS` (both set).

Play needs a higher `versionCode` for every upload. It comes from `version` in `package.json` (1.2.3 → 10203), so bump that first.

## Publish

- `scripts/deploy` — website to `/dev/language-listen/`, and with `public` to `/language-listen/`.
- `scripts/publish-packs` — the deck catalogue.

## More

- [DECK-CATALOGUE.md](DECK-CATALOGUE.md) — how the ready-made decks are built and served.
- [store/README.md](store/README.md) — store texts and graphics.

## License

The code is under the [MIT License](LICENSE).

The sentences in `tools/smart-deck/pairs/` and the card orders built from them in `tools/smart-deck/orders/` come from [Tatoeba](https://tatoeba.org) and are licensed [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/), as are the ready-made decks made from them. The app shows the same attribution.
