// Which layout the screen has room for, chosen by its size alone, so a tablet
// gets it as well as a desktop browser (decided 2026-12-23):
//   phone: one screen at a time, sheets from the bottom.
//   split: Listen and the transcript side by side, sheets from the right.
//   desk:  the decks in a narrow column on the left as well, which can be
//          collapsed: while listening, Listen and the transcript matter most.
// Short screens stay phone-like (a phone on its side is wide but low).
const SPLIT = '(min-width: 768px) and (min-height: 600px)';
const DESK = '(min-width: 1024px) and (min-height: 600px)';

export function layoutMode() {
  if (matchMedia(DESK).matches) return 'desk';
  if (matchMedia(SPLIT).matches) return 'split';
  return 'phone';
}

// Sheets slide in from the right, full height, wherever Listen has company.
export function sideSheets() {
  return layoutMode() !== 'phone';
}

// fn(mode) whenever the window crosses from one layout to another.
export function onLayoutModeChange(fn) {
  let last = layoutMode();
  const check = () => {
    const mode = layoutMode();
    if (mode === last) return;
    last = mode;
    fn(mode);
  };
  for (const query of [SPLIT, DESK]) matchMedia(query).addEventListener('change', check);
}
