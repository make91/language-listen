# Tests

```
npm test
```

`node --test` over `test/*.test.js`, the same setup as `repos/cliprelay`. Needs `npm install` first (jsdom is a dev dependency).

These cover the website's voice handling, where every bug so far has been a matter of timing or precedence rather than anything visible in the code:

- **`voices.test.js`** — the voice list arriving in pieces. `speechSynthesis.getVoices()` starts empty in Chrome and `voiceschanged` fires repeatedly as voice sets load, so a single read sees a partial list as often as a complete one.
- **`settings.test.js`** — which language and voice the settings view preselects, including the `sv` / `sv-SE` duplicate that some engines report, and that an empty picker never overwrites a saved preference.

`test/fakeEngine.mjs` installs a fake `speechSynthesis` (plus jsdom and a `localStorage` stand-in) whose voices can be revealed in batches on demand, which is what makes these cases reproducible at all.

Two things to know before adding a test here:

- **Shorten the waits.** `setVoiceTimeouts({ maxWait, watch })` in `src/audio/voices.js` exists for the tests; without it anything starting from an empty voice list sits through the full five-second cap. `settings.test.js` must call it on the same module instance `settings.js` imports — hence the plain `import` rather than `freshImport` in its `render` helper.
- **Check a new test can fail.** Revert the fix it covers and confirm it goes red. Both language bugs had a test that passed against the broken code at first, because the expected value happened to be right for the wrong reason.
