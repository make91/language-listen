# LAUNCH: what is left to publish Language Listen on Google Play and turn ads on

The repo only ever contains Google's **test** AdMob IDs. Policies change often, so check each rule below against Google's current help pages before acting. Each section starts with its status.

## Status at a glance (2026-11-19)

| | Step | Status |
|---|---|---|
| 0 | Play developer account | ✅ restored |
| 1 | Name and application ID | ✅ fixed: Language Listen, `com.marcuskivi.languagelisten` |
| 2 | Upload key and Play App Signing | ✅ key exists · ⬜ decide on Play App Signing at first upload |
| 3 | Release build | ✅ script ready · ⬜ needs the AdMob IDs (§7) |
| 4 | Closed test | probably not required (legacy account) · ⬜ confirm in Play Console |
| 5 | Store listing | ✅ texts and graphics in `store/` · ⬜ paste and upload |
| 6 | App content forms | ⬜ fill in Play Console |
| 7 | AdMob account, app and banner unit | ⬜ |
| 8 | Link the app in AdMob, app review | ⬜ after going live |
| 9 | app-ads.txt | ⬜ undecided where (see §9) |
| 10 | UMP consent message | ⬜ |
| 11 | Phone test of the release APK | ⬜ |
| 11a | Deck catalogue (see DECK-CATALOGUE.md) | ✅ built, phone-tested and live 2026-11-19 · ⬜ the ad before a download waits for §7 |
| 12 | Release | ⬜ |

## 0. Play developer account
✅ The account is a *legacy* one (created before 13 Nov 2023), was under document review, and was restored by 2026-11-17.
- After restoring, check that the contact email, phone and developer details in Play Console are current, and complete any extra verification it asks for.
- **EU trader status (Digital Services Act):** an ad-supported app counts as trading, so Play shows the developer's name, address, phone and email on the listing. Finnish law says the same for a paid or ad-funded service. Use a business address or phone if you don't want home details public. The answer is per account, so it is the same as for Dustwise and Perillä.

## 1. Name and application ID
✅ **Language Listen**, application ID **`com.marcuskivi.languagelisten`**. The ID can't change after the first upload. "Anki" is a trademark: it never goes in the title or the icon. The description only says the app opens decks exported from Anki, and that it is not affiliated.

## 2. Upload key and Play App Signing
✅ The upload key exists: `upload.keystore` and `keystore-pass` in `~/.config/language-listen` on the VPS (alias `upload`, SHA-256 `F7:3D:1B:74:…:56:8C`). `scripts/build-release` fetches it into the same folder locally. Neither is in git. Keep a copy in a password manager or offline as well: losing it means asking Google for an upload-key reset.
- ⬜ **Decide at the first upload:** **Play App Signing** (the default, and required for new apps: Google holds the app signing key, you upload with the upload key). Same decision as Sleep Button's.

## 3. Release build
✅ `scripts/build-release` builds `build/language-listen-<version>.aab` (upload this) and `build/language-listen-<version>.apk` (the same build, to install on the phone first). It refuses to build without the real AdMob IDs (§7), with Google's test IDs, or with IDs from two different AdMob accounts, and it checks the finished files.
- `scripts/build-release --test-ads` builds only the APK, with Google's test ads. Use it to try the shrunk (R8) release build on the phone before the real IDs exist (§11).
- Gradle itself refuses `bundleRelease` with the test app ID, and any release task without the key, so Android Studio can't produce a bad bundle either.
- **Version:** `versionName` is `version` in `package.json`, and `versionCode` comes from it (0.1.0 → 100, 1.2.3 → 10203). Play needs a higher versionCode for every upload, so bump `version` before each one. ⬜ The first release is 0.1.0; change it to 1.0.0 first if you prefer.
- The release APK is signed with the upload key and the debug APK with this machine's debug key, so switching between them on the phone needs an uninstall.

## 4. Closed test: probably not required
Google requires a closed test with 12 opted-in testers for 14 days only from **personal accounts created after 13 Nov 2023**. This account is older. ⬜ Confirm it in Play Console: if production access shows no "closed testing required" step, you're exempt. It is not certain how Google treats an account that was removed and then reinstated. An internal test with your own phone first is still worth doing (§12).

## 5. Store listing
✅ Everything is in `store/` (see `store/README.md`). ⬜ Copy, paste and upload as is:
- App name: `store/listing/en-US/title.txt` ("Language Listen").
- Short description (max 80): `store/listing/en-US/short-description.txt`.
- Full description (max 4000): `store/listing/en-US/full-description.txt`. Re-read it before publishing: it must match what the release does, and "Show ads" being on by default.
- App icon 512×512: `store/icon-512.png` (upload as is; Play rounds the corners).
- Feature graphic 1024×500: `store/feature-graphic.png`.
- Phone screenshots, 1080×1920, in file-name order: `store/screenshots/1-player.png` … `4-deck.png`. Made by `npm run store` from the web build. Tablet screenshots are optional; skip them unless Play Console asks.
- **Category:** Education. **Tags:** language learning, flashcards, as Play offers them.
- **Contact email:** `make91+languagelisten@gmail.com` (the one in the privacy policy). **Website:** `https://marcuskivi.com/language-listen/` for now; see §9 if that changes.
- **Privacy policy URL:** ✅ `https://marcuskivi.com/language-listen/privacy.html` (live since 2026-11-17; the source is `public/privacy.html`, deployed by `scripts/deploy public`).
- **Price:** free. A free app can never become paid later on the same listing.

## 6. App content forms in Play Console
⬜ Play Console → Policy → App content:
- **Privacy policy:** the URL above.
- **Ads:** "Yes, contains ads".
- **App access:** everything works without an account; no login details needed.
- **Advertising ID:** yes, used for advertising (the AdMob plugin adds the `AD_ID` permission).
- **Content rating (IARC questionnaire):** education/reference, no violence, no user-generated content shared with others, no purchases. Expect Everyone / PEGI 3. Decks are the user's own files and never shared.
- **Target audience:** **18+**, as for Dustwise. Choosing any under-13 group brings in the Families policy and its ad rules. The privacy policy already says the app is not directed at children under 13, and the consent request sets `tagForUnderAgeOfConsent: false`.
- **Data safety:**
  - The app itself collects nothing: decks, resume positions and settings stay on the phone, with no account and no server.
  - The AdMob SDK collects the device or other IDs (advertising ID), approximate location (from IP), app interactions and diagnostics. These are used for advertising and analytics, shared with Google, and encrypted in transit. Check Google's current "AdMob data disclosure" guide while filling this in.
  - Text-to-speech is done by the phone's own engine; an online voice is the engine's business, not data the app collects.
  - Android Auto Backup is done by Android, not by the app, so it doesn't change the form.
  - Users delete their data by uninstalling or clearing storage.
- **Foreground service declaration:** the app targets SDK 36 and uses `FOREGROUND_SERVICE_MEDIA_PLAYBACK` for `SessionService`. Declare **Media playback**: "plays the user's flashcard deck as audio for the whole session, including with the screen off; the user starts it and can pause or stop it from the notification." Play wants a short video link: record a screen capture of starting a session, turning the screen off, and pausing from the lock screen, and upload it unlisted (for example to YouTube).
- **Permissions:** notifications (`POST_NOTIFICATIONS`, for the playback notification), `WAKE_LOCK` and `INTERNET`. No exact alarms, no location, no storage permission (decks come through the system file picker).
- News app: no. Government app: no. Financial features: none. Health: none.

## 7. AdMob account, app and banner unit
⬜ Deferred on 2026-11-17; the test banner is in place until then.
- Sign in at admob.google.com with the same Google account as Dustwise and Perillä (one AdMob account serves all three). Make sure payment and tax info are set up and that the payments profile is verified.
- **Add app** → Android → "not listed yet" (link it to the store later, §8). Name: Language Listen.
- Create **one Banner** ad unit (it is shown adaptive). No interstitials, no rewarded units.
- Write the two IDs into `~/.config/language-listen/admob.env` **on the VPS**, never into git:
  ```
  ADMOB_APP_ID=ca-app-pub-XXXXXXXXXXXXXXXX~XXXXXXXXXX
  VITE_ADMOB_BANNER_ID=ca-app-pub-XXXXXXXXXXXXXXXX/XXXXXXXXXX
  ```
  `scripts/build-release` fetches the file when it is missing locally.

## 8. Link the app and pass AdMob app review
⬜ Once the app is live on Play: AdMob → Apps → App settings → link to the store listing. AdMob then reviews the app, and ads serve only in a limited way until it's approved. Never tap your own ads. Add your phone as a test device in AdMob while checking release builds.

## 9. app-ads.txt
⬜ Undecided: think about it with the AdMob setup. `app-ads.txt` lists who may sell ads in your apps. AdMob looks for it at the root of the **website domain in the Play listing**, and without it some advertisers don't bid. It is one line per publisher account, so one file covers Language Listen, Dustwise and Perillä together. It looks like this, with the publisher ID from AdMob → Apps → app-ads.txt:
```
google.com, pub-XXXXXXXXXXXXXXXX, DIRECT, f08c47fec0942fa0
```
- **Option A (simplest):** the listing's website stays on `marcuskivi.com`, and the file goes to `https://marcuskivi.com/app-ads.txt` (`~/public_html/app-ads.txt` on the VPS).
- **Option B:** a subdomain such as `languagelisten.marcuskivi.com` as the website, with its own copy of the file there (plus the one on marcuskivi.com, since crawlers may check the parent domain). This ties in with the planned move of marcuskivi.com behind Cloudflare.
- AdMob verifies it, which can take a day or more after the listing is live.

## 10. UMP consent message (EU, UK, Switzerland)
⬜ AdMob → **Privacy & messaging** → create a **European regulations (GDPR)** message for the app, choose the languages, select the ad partners and publish it. Optionally add a US states message.
- The app already asks through UMP before loading any ad, and only when "Show ads" is on: with ads off nothing is asked. "Privacy choices" appears in Settings (top of the home screen) when UMP says it is required (EEA, UK) and reopens Google's form.
- UMP only runs in production web builds inside the app. The debug APK is one, so it asks too and shows Google's test ads; `npm run dev` and the website never ask and never show ads.
- To see the first-run form again: uninstall and reinstall, or clear the app's data.

## 11. Phone test of the release APK
⬜ Build with `scripts/build-release --test-ads` (or the real build once §7 is done), uninstall any debug build, and install it from the host:
```
adb install -r ~/iclaude/repos/anki-stream/build/language-listen-0.1.0-test-ads.apk   # --test-ads build
adb install -r ~/iclaude/repos/anki-stream/build/language-listen-0.1.0.apk            # real build
```
Things to check (they can't be tested in the container). The release build is shrunk by R8, which can break things the debug build doesn't, so this is about more than ads:
- **Icon:** the emerald speech bubble with sound bars, not the Capacitor default, and not cut off by your launcher's shape.
- **Opening decks:** open a deck from the file picker (a small one and the 10,000-card Japanese smart deck). Fields map correctly; the deck shows under Recent decks after restarting the app.
- **Screen off:** start a session, turn the screen off, pocket the phone for 10+ minutes. It keeps going without stalls.
- **Controls:** pause, resume, next card and stop from the notification and the lock screen; play/pause from headphones.
- **Interruptions:** a phone call pauses it and it carries on after; unplugging headphones (or a Bluetooth disconnect) pauses it; another app's music pauses it.
- **Resume:** stop mid-deck, close the app, reopen the deck: it offers to continue from the same card. The home screen's green Resume card does the same in one tap for the deck played last, with its last field mapping and settings and no setup screens in between; every other deck played before has a Resume button on its Recent decks row, with its own language and voice. Removing a deck from Recent decks takes its Resume away.
- **Audio:** a deck with its own recorded audio plays that; "Always use text-to-speech" switches to TTS; the voice, speed and pitch settings take effect.
- **Banner:** with ads on, the banner ("Test Ad" in a test build) sits at the bottom of the home screen only, and no button is under it; open a deck's setup, Settings or the player and it goes, back on the home screen it returns at once (the same banner, not a new load); in the EU the consent form comes first. "Show ads" off removes it at once and leaves no gap; on again brings it back. In airplane mode no empty strip stays behind.
- **Privacy choices:** shows in the EU and reopens Google's form.
- **Back button / gesture:** goes back a screen; on the home screen it leaves the app.

## 12. Release
⬜ Upload the `.aab` to the **internal testing** track first and install it on your phone from Play (that is the build Google re-signs). Then promote it to production, with a staged rollout (for example 20%) at first. Every later upload needs a higher versionCode (§3).

## Later
- **iOS:** later, needs a Mac; the $99/yr Apple fee would be shared across several apps.
- **Other store languages:** add `store/listing/<locale>/` (Finnish, Swedish, Japanese…) and translate in Play Console → Main store listing → Manage translations. The app itself is English only.
