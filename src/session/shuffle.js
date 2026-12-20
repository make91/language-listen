// A shuffled deck keeps its order between sessions: the order is rebuilt from a
// saved number (the seed), so "card 241" means the same card next time. A new
// seed ("Shuffle again") makes a new order and starts it from the top.

// mulberry32: small, fast, and good enough to shuffle a deck.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function newSeed() {
  return Math.floor(Math.random() * 2 ** 31) + 1;
}

export function seededShuffle(array, seed) {
  const next = random(seed);
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// Where a deck's place is saved: in order, by the deck; shuffled, by the deck
// and its seed, so the two places never mix (the same number is a different
// card in each).
export function resumeKey(deckKey, settings) {
  if (!deckKey) return null;
  return settings?.order === 'random' && settings.shuffleSeed ? `${deckKey}#${settings.shuffleSeed}` : deckKey;
}
