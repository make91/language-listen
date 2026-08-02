import './style.css';
import { renderUpload } from './ui/upload.js';
import { renderFieldMapping } from './ui/fieldMapping.js';
import { renderSettings } from './ui/settings.js';
import { renderPlayer } from './ui/player.js';
import { buildDeck } from './anki/parser.js';
import { SessionManager } from './session/manager.js';

const app = document.getElementById('app');

function showUpload() {
  renderUpload(app, {
    onDeckInspected: (inspection) => showFieldMapping(inspection),
  });
}

function showFieldMapping(inspection) {
  renderFieldMapping(app, {
    inspection,
    onBack: showUpload,
    onConfirm: (overrides) => showSettings(buildDeck(inspection, overrides), inspection),
  });
}

function showSettings(deck, inspection) {
  renderSettings(app, {
    deck,
    languageHint: inspection.languageHint,
    deckHash: inspection.deckHash,
    onBack: () => showFieldMapping(inspection),
    onStart: (settings) => showPlayer(deck, settings, inspection),
  });
}

function showPlayer(deck, settings, inspection) {
  const session = new SessionManager(deck.cards, settings, deck.media, inspection.deckHash);
  renderPlayer(app, {
    session,
    onExit: () => showSettings(deck, inspection),
  });
  session.start();
}

showUpload();
