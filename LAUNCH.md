# LAUNCH: what is left to publish Language Listen on Google Play

The app is free and has **no ads**: the AdMob banner, the "Show ads" switch and the consent form were removed on 2026-12-17, before the first release, so the app collects no data and needs no AdMob setup. The ad code is in git history if it is ever wanted back; bringing it back means a new privacy policy, Data safety form and "Contains ads" label. Policies change often, so check each rule below against Google's current help pages before acting. Each section starts with its status.

## Status at a glance (2026-12-17)

| | Step | Status |
|---|---|---|
| 0 | Play developer account | ✅ restored |
| 1 | Name and application ID | ✅ fixed: Language Listen, `com.marcuskivi.languagelisten` |
| 2 | Upload key and Play App Signing | ✅ key exists, also as GitHub secrets · ⬜ Play App Signing at first upload |
| 3 | Release build | ✅ `scripts/build-release` and the GitHub workflow · ⬜ choose the first version |
| 4 | Closed test | not required (legacy account), and no internal test either |
| 5 | Store listing | ✅ texts and graphics in `store/` · ⬜ paste and upload |
| 6 | App content forms | ⬜ fill in Play Console, incl. the foreground-service video |
| 7 | Phone test of the release APK | ⬜ |
| 7a | Deck catalogue (see DECK-CATALOGUE.md) | ✅ built, phone-tested and live 2026-11-19 |
| 8 | Release | ⬜ |

## 0. Play developer account
✅ The account is a *legacy* one (created before 13 Nov 2023), was under document review, and was restored by 2026-11-17.
- Check that the contact email, phone and developer details in Play Console are current, and complete any extra verification it asks for.
- **EU trader status (Digital Services Act):** the app is free with no ads, so it isn't trading: answer **No** for it, as for Sleep Button. Adding ads or paid features later would change that, and Finnish law would then also require your name and address on the listing.

## 1. Name and application ID
✅ **Language Listen**, application ID **`com.marcuskivi.languagelisten`**. The ID can't change after the first upload. "Anki" is a trademark: it never goes in the title or the icon. The description only says the app opens decks exported from Anki, and that it is not affiliated.

## 2. Upload key and Play App Signing
✅ The upload key exists: `upload.keystore` and `keystore-pass` in `~/.config/language-listen` on the VPS (alias `upload`, SHA-256 `F7:3D:1B:74:…:56:8C`). `scripts/build-release` fetches it into the same folder locally, and the GitHub secrets `LL_KEYSTORE_BASE64` and `LL_KEYSTORE_PASS` hold copies for the workflow. Neither is in git. Keep a copy in a password manager or offline as well: losing it means asking Google for an upload-key reset.
- ⬜ **At the first upload:** **Play App Signing** (the default, and required for new apps: Google holds the app signing key, you upload with the upload key). Same as Sleep Button.

## 3. Release build
✅ `scripts/build-release` builds `build/language-listen-<version>.aab` (upload this) and `build/language-listen-<version>.apk` (the same build, to install on the phone first), and checks the finished files: signed with the upload key, the native playback plugin kept by R8, and no ad SDK or advertising ID permission (the Data safety form says the app collects nothing).
- **GitHub Actions** (`.github/workflows/release.yml`) runs the same script. Push a tag `vX.Y.Z` matching `version` in `package.json`, and the `.aab` and `.apk` appear as an artifact on the run's page. **Run workflow** by hand builds the same from any branch.
- Gradle itself refuses any release task without the key, so Android Studio can't produce an unsigned bundle.
- **Version:** `versionName` is `version` in `package.json`, and `versionCode` comes from it (0.1.0 → 100, 1.2.3 → 10203). Play needs a higher versionCode for every upload, so bump `version` before each one. ⬜ The first release is 0.1.0; change it to 1.0.0 first if you prefer.
- The release APK is signed with the upload key and the debug APK with this machine's debug key, so switching between them on the phone needs an uninstall.

## 4. Closed test: not required
Google requires a closed test with 12 opted-in testers for 14 days only from **personal accounts created after 13 Nov 2023**. This account is older, and Sleep Button went straight to production on it in December 2026. No internal test either, by choice: leaving an internal test forces a reinstall, which wipes the app's data (§8 has the alternative).

## 5. Store listing
✅ Everything is in `store/` (see `store/README.md`). ⬜ Copy, paste and upload as is:
- App name: `store/listing/en-US/title.txt` ("Language Listen").
- Short description (max 80): `store/listing/en-US/short-description.txt`.
- Full description (max 4000): `store/listing/en-US/full-description.txt`. Re-read it before publishing: it must match what the release does.
- App icon 512×512: `store/icon-512.png` (upload as is; Play rounds the corners).
- Feature graphic 1024×500: `store/feature-graphic.png`.
- Phone screenshots, 1080×1920, in file-name order: `store/screenshots/1-player.png` … `4-deck.png`. Made by `npm run store` from the web build. Tablet screenshots are optional; skip them unless Play Console asks.
- **Category:** Education. **Tags:** language learning, flashcards, as Play offers them.
- **Contact email:** `make91+languagelisten@gmail.com` (the one in the privacy policy). **Website:** `https://marcuskivi.com/language-listen/`.
- **Privacy policy URL:** `https://marcuskivi.com/language-listen/privacy.html` (the source is `public/privacy.html`, deployed by `scripts/deploy public`). ⬜ Redeploy it before submitting: the live copy still describes the ads.
- **Price:** free. A free app can never become paid later on the same listing.

## 6. App content forms in Play Console
⬜ Play Console → Policy → App content:
- **Privacy policy:** the URL above.
- **Ads:** "No, my app does not contain ads".
- **App access:** everything works without an account; no login details needed.
- **Advertising ID:** no, the app doesn't use it (the build checks that the `AD_ID` permission isn't there).
- **Content rating (IARC questionnaire):** education/reference, no violence, no user-generated content shared with others, no purchases. Expect Everyone / PEGI 3. Decks are the user's own files and never shared.
- **Target audience:** the **13–15, 16–17 and 18+** groups (decided 2026-12-17). Kids can still install and use it, since the content rating is Everyone; leaving out the under-13 groups only keeps it out of the Families policy and its review. The privacy policy says the app is not directed at children under 13, which matches.
- **Data safety:** **no data collected, no data shared**, as for Sleep Button.
  - Decks, resume positions and settings stay on the phone, with no account.
  - The deck catalogue is downloaded from marcuskivi.com, whose access log sees the IP address only to serve the request; that isn't collection in Play's sense.
  - Text-to-speech is done by the phone's own engine; an online voice is the engine's business, not data the app collects.
  - Android Auto Backup is done by Android, not by the app, so it doesn't change the form.
- **Foreground service declaration:** the app targets SDK 36 and uses `FOREGROUND_SERVICE_MEDIA_PLAYBACK` for `SessionService`. Declare **Media playback**: "plays the user's flashcard deck as audio for the whole session, including with the screen off; the user starts it and can pause or stop it from the notification." Play wants a short video link: record a screen capture of starting a session, turning the screen off, and pausing from the lock screen, and upload it unlisted (for example to YouTube).
- **Permissions:** notifications (`POST_NOTIFICATIONS`, for the playback notification), `WAKE_LOCK` and `INTERNET`. No exact alarms, no location, no storage permission (decks come through the system file picker).
- News app: no. Government app: no. Financial features: none. Health: none.

## 7. Phone test of the release APK
⬜ Get the `.apk` from `scripts/build-release` or the workflow's artifact, uninstall any debug build, and install it from the host:
```
adb install -r ~/iclaude/repos/anki-stream/build/language-listen-0.1.0.apk
```
Things to check (they can't be tested in the container). The release build is shrunk by R8, which can break things the debug build doesn't:
- **Icon:** a white flashcard with a yellow play button on petrol, not the Capacitor default, and not cut off by your launcher's shape. With themed icons on (Android 13+), the one-colour version: the card and the button apart, lines and triangle cut out.
- **Opening decks:** open a deck from the file picker (a small one and the 10,000-card Japanese smart deck). Check the sound shows the right fields and "Sounds right, start" plays; the deck shows under Your decks after restarting the app.
- **Ready-made decks:** the list shows, the language sheet says whether the voice is there and "Add the voice" opens Android's settings, a deck downloads, opens straight on Listen and plays offline.
- **Screen off:** start a session, turn the screen off, pocket the phone for 10+ minutes. It keeps going without stalls.
- **Controls:** Replay, pause/resume, next and End from the notification and the lock screen, in that order, with the language tile as artwork; play/pause and "previous" (replay) from headphones.
- **Interruptions:** a phone call pauses it and it carries on after; unplugging headphones (or a Bluetooth disconnect) pauses it and Listen says why; another app's music pauses it. Left paused for 10 minutes, it ends by itself and the notification goes.
- **Sleep timer:** set 15 min; it stops after the card playing once the time is up, fading out when Settings → Fade out the last card is on, and not when it is off. Paused time doesn't count.
- **Resume:** End mid-deck, close the app, open it again: the docked Resume card continues from the same card in one tap, with that deck's own settings. A shuffled deck resumes in the same order. Removing a deck (⋯ on its row) takes its Resume away.
- **Swiped away:** swipe the app away while it plays: listening carries on, and opening the app again shows Now playing with Pause, and Listen behind it.
- **Tuning mid-session:** while a card plays, change the speed or the thinking time and tap Done: the card playing carries on without starting again, and the next card has the new speed and rhythm (also with the screen off after Done). Done with nothing changed changes nothing. Changing the order starts again at a card of the new order; the session's card count keeps counting either way.
- **End summary:** End shows the cards, minutes and where next time starts; Keep going carries on.
- **Theme:** Settings → Light, Dark and System; the status bar icons stay readable in each.
- **Audio:** a deck with its own recorded audio plays that; "Always use text-to-speech" switches to TTS; the voice, speed and pitch settings take effect.
- **No ads:** no banner and no consent form.
- **Back button / gesture:** closes the top sheet first; on Listen it goes to Decks with the session still playing; on Decks it leaves the app.

## 8. Release
⬜ Straight to production, without an internal test (§4):
1. Production → Create new release → upload the `.aab` → **Save**, without sending it for review yet.
2. App bundle explorer → that version → Downloads → **Signed, universal APK**: the build Google re-signs. Install it on the phone and run through §7 again briefly.
3. Send the release for review, with a staged rollout (for example 20%) at first if you like.

Every later upload needs a higher versionCode (§3).

## Later
- **iOS:** later, needs a Mac; the $99/yr Apple fee would be shared across several apps.
- **Other store languages:** add `store/listing/<locale>/` (Finnish, Swedish, Japanese…) and translate in Play Console → Main store listing → Manage translations. The app itself is English only.
