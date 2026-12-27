// "How do I get an Anki deck file?": where an .apkg comes from, for someone who
// has decks in Anki but has never exported one.
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

export function openDeckFileHelp() {
  return openSheet(
    (body, close) => {
      body.innerHTML = `
        <div class="space-y-5">
          <div class="flex items-center justify-between gap-3">
            <h2 class="font-display text-2xl">Getting an Anki deck file</h2>
            <button data-role="close" class="icon-btn" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
          </div>
          <p>Language Listen plays a deck from its file, which ends in <b>.apkg</b>. Any of these gives you one:</p>
          <section class="space-y-1">
            <h3 class="font-semibold">Anki on a computer</h3>
            <p class="muted">File, then Export. Pick the deck and the format "Anki Deck Package (.apkg)", then move the file to your phone, for example with a cloud drive or by emailing it to yourself.</p>
          </section>
          <section class="space-y-1">
            <h3 class="font-semibold">AnkiDroid on this phone</h3>
            <p class="muted">In the deck list, hold your finger on the deck, then choose Export and "Anki Deck Package (.apkg)". Save the file on the phone.</p>
          </section>
          <section class="space-y-1">
            <h3 class="font-semibold">Shared decks</h3>
            <p class="muted">Decks shared on AnkiWeb download as .apkg files already.</p>
          </section>
          <p>Then tap <b>Open your own Anki deck</b> and pick the file.</p>
          <button data-role="done" class="btn w-full">Got it</button>
        </div>`;
      body.querySelector('[data-role="close"]').addEventListener('click', close);
      body.querySelector('[data-role="done"]').addEventListener('click', close);
    },
    { label: 'Getting an Anki deck file' }
  );
}
