// Where the banner may show: the home screen only (the deck list and the
// catalogue), as in Perillä and Dustwise (owner, 2026-11-20). Never on the
// player, whose Pause / Next / Stop are pressed on the move, often without
// looking; nor on the setup screens, which end in "Start session". AdMob
// counts controls next to a banner as an invitation to accidental clicks
// (https://support.google.com/admob/answer/6275345), and ads on a screen that
// is mostly off earn next to nothing anyway.
export const BANNER_SCREENS = new Set(['home']);

// Every screen change calls this. Leaving Home hides the banner and coming
// back resumes the same one (AdMobProvider), so switching screens never
// requests a new ad.
export function placeBanner(ads, screen) {
  return BANNER_SCREENS.has(screen) ? ads.showBanner() : ads.hideBanner();
}
