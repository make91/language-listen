import './style.css';
import { renderUpload } from './ui/upload.js';
import { renderSettings } from './ui/settings.js';
import { renderPlayer } from './ui/player.js';
import { SessionManager } from './session/manager.js';

const app = document.getElementById('app');

function showUpload() {
  renderUpload(app, {
    onDeckLoaded: (deck) => showSettings(deck),
  });
}

function showSettings(deck) {
  renderSettings(app, {
    deck,
    onBack: showUpload,
    onStart: (settings) => showPlayer(deck, settings),
  });
}

function showPlayer(deck, settings) {
  const session = new SessionManager(deck.cards, settings);
  renderPlayer(app, {
    session,
    onExit: () => showSettings(deck),
  });
  session.start();
}

showUpload();
