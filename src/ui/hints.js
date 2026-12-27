// One-time hints, remembered on the device so each shows once. A hint counts as
// seen when it first shows, so leaving without dismissing it doesn't bring it
// back next time; it stays up for the rest of that app run until dismissed.
const STORAGE_KEY = 'language-listen:hints';
const showing = new Set();

function seen() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

// True while the hint [name] should show: never seen before, or first seen in this run and not dismissed.
export function hintDue(name) {
  if (showing.has(name)) return true;
  if (seen()[name]) return false;
  showing.add(name);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...seen(), [name]: Date.now() }));
  } catch {
    // Non-fatal: the hint may show again next time.
  }
  return true;
}

export function dismissHint(name) {
  showing.delete(name);
}
