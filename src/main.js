import './style.css';
import { renderUpload } from './ui/upload.js';
import { renderFieldMapping } from './ui/fieldMapping.js';
import { renderSettings } from './ui/settings.js';
import { renderAppSettings } from './ui/appSettings.js';
import { renderPlayer } from './ui/player.js';
import { buildDeck } from './anki/parser.js';
import { SessionManager } from './session/manager.js';
import { NativeSessionManager } from './session/nativeManager.js';
import { isNative, syncResumePositions } from './native/playback.js';
import { showScreenAds, startAds } from './ads/index.js';
import { setBackHandler, startBackButton } from './ui/backButton.js';
import { saveDeckSession } from './session/deckSessions.js';

const app = document.getElementById('app');

function showUpload() {
  showScreenAds('home');
  setBackHandler(null);
  renderUpload(app, {
    onDeckInspected: (inspection) => showFieldMapping(inspection),
    // Resume: straight to the player with the mapping and settings last used.
    onResume: (inspection, last) => showPlayer(buildDeck(inspection, last.overrides), last.settings, inspection, last.overrides),
    onOpenSettings: showAppSettings,
  });
}

function showAppSettings() {
  showScreenAds('appSettings');
  setBackHandler(showUpload);
  renderAppSettings(app, { onBack: showUpload });
}

function showFieldMapping(inspection) {
  showScreenAds('fieldMapping');
  setBackHandler(showUpload);
  renderFieldMapping(app, {
    inspection,
    onBack: showUpload,
    onConfirm: (overrides) => showSettings(buildDeck(inspection, overrides), inspection, overrides),
  });
}

function showSettings(deck, inspection, overrides) {
  showScreenAds('sessionSettings');
  setBackHandler(() => showFieldMapping(inspection));
  renderSettings(app, {
    deck,
    languageHint: inspection.languageHint,
    deckHash: inspection.deckHash,
    onBack: () => showFieldMapping(inspection),
    onStart: (settings) => {
      saveDeckSession({
        deckKey: inspection.deckId ?? inspection.deckHash,
        packUrl: inspection.packUrl,
        deckName: deck.name,
        cardCount: deck.cards.length,
        overrides,
        settings,
      });
      showPlayer(deck, settings, inspection, overrides);
    },
  });
}

function showPlayer(deck, settings, inspection, overrides) {
  showScreenAds('player');
  // In the Android app the native player runs the session (it keeps going
  // with the screen off); in a browser, the page's own run loop does.
  const session =
    isNative && inspection.deckId
      ? new NativeSessionManager(deck.cards, settings, inspection.deckHash, { deckId: inspection.deckId, deckName: deck.name })
      : new SessionManager(deck.cards, settings, deck.media, inspection.deckHash);
  renderPlayer(app, {
    session,
    credit: deck.description,
    onExit: () => showSettings(deck, inspection, overrides),
  });
  session.start();
}

if (isNative) syncResumePositions().finally(showUpload);
else showUpload();
startAds();
startBackButton();
