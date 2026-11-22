# Google Play store assets

| File | What |
|---|---|
| `listing/en-US/title.txt` | App name (max 30 characters) |
| `listing/en-US/short-description.txt` | Short description (max 80) |
| `listing/en-US/full-description.txt` | Full description (max 4000) |
| `icon-512.png` | Store icon, 512×512 (copy of `design/icon-512.png`) |
| `feature-graphic.png` | Feature graphic, 1024×500, opaque |
| `screenshots/*.png` | Phone screenshots, 1080×1920, upload in file-name order |

The listing folder follows the `fastlane supply` layout (`listing/<locale>/…`), like Dustwise's. Keep the text to what the app does, keep "Anki" out of the title (trademark: the description only says the app opens decks exported from it, and that it is not affiliated), and market walking and commuting, never driving.

## Regenerating

`npm run store` builds the web app, then `scripts/store-graphics.mjs` opens it in Chromium at 360×640 CSS px (×3 = 1080×1920), shows the ready-made decks from the local pack build (`build/packs/index.json`: run `scripts/build-packs` first, so the shot lists what the next upload will), plays the Japanese smart deck (`build/smart-japanese.apkg`, gitignored: build it with `tools/smart-deck/build-tatoeba` first) with romaji on, and puts a caption above each shot. Scenes and captions are at the top of the script; commit the PNGs.

Notes:
- The shots come from the web build, so no ad banner shows; the Android app has one at the bottom. The web build's ready-made decks say Open where the app says Download and shows the size. Headless Chromium has no voices, so the script fakes Japanese and English ones; the voice names in the settings shot are those fakes.
- Keep captions literal: Play rejects screenshots that promise features the app doesn't have, and never show or mention ads as something to tap.
- The captions use Inter from Google Fonts (the container's `system-ui` falls back to DejaVu), so generating needs the network.
