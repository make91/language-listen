// The session engine's own rules, without playing anything: a shuffled deck's
// order comes back from its seed, its place is kept apart from the in-order
// place, and the sleep timer and the counts follow playing time only.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installEngine } from './fakeEngine.mjs';
import { seededShuffle, resumeKey } from '../src/session/shuffle.js';
import { saveResumeCardIndex, loadResumeCardIndex } from '../src/session/progress.js';

// AudioPlayer makes an <audio> element; nothing plays in these tests.
globalThis.Audio = class {
  addEventListener() {}
  pause() {}
  play() {
    return Promise.resolve();
  }
};
const { SessionManager, FADE_FLOOR } = await import('../src/session/manager.js');

const cards = Array.from({ length: 50 }, (_, i) => ({ front: `s${i}`, back: `t${i}`, frontAudio: [], backAudio: [] }));
const settings = (over = {}) => ({ direction: 'target-to-native', order: 'sequential', ...over });

beforeEach(() => installEngine());

test('the same seed gives the same order, another seed another one', () => {
  const a = seededShuffle(cards, 42).map((c) => c.front);
  assert.deepEqual(seededShuffle(cards, 42).map((c) => c.front), a);
  assert.notDeepEqual(seededShuffle(cards, 43).map((c) => c.front), a);
  assert.deepEqual([...a].sort(), cards.map((c) => c.front).sort(), 'a shuffle keeps every card once');
});

test('a shuffled session rebuilds the saved order and resumes in it', () => {
  const first = new SessionManager(cards, settings({ order: 'random', shuffleSeed: 7 }), null, 'deck');
  saveResumeCardIndex(first.resumeKey, 12);
  const again = new SessionManager(cards, settings({ order: 'random', shuffleSeed: 7 }), null, 'deck');
  assert.deepEqual(again.queue.map((c) => c.front), first.queue.map((c) => c.front));
  assert.equal(again.index, 12);
});

test('in-order and shuffled places never mix', () => {
  saveResumeCardIndex('deck', 30);
  const shuffled = new SessionManager(cards, settings({ order: 'random', shuffleSeed: 7 }), null, 'deck');
  assert.equal(shuffled.index, 0, 'the in-order place means a different card in the shuffle');
  assert.equal(resumeKey('deck', settings({ order: 'random', shuffleSeed: 7 })), 'deck#7');
  const inOrder = new SessionManager(cards, settings(), null, 'deck');
  assert.equal(inOrder.index, 30);
  assert.equal(loadResumeCardIndex('deck#7'), null);
});

test('a shuffle without a seed gets one, so it can be saved', () => {
  const s = settings({ order: 'random' });
  new SessionManager(cards, s, null, 'deck');
  assert.ok(Number.isInteger(s.shuffleSeed) && s.shuffleSeed > 0);
});

test('a start index given in the settings wins once, and is not kept', () => {
  saveResumeCardIndex('deck', 30);
  const s = settings({ startIndex: 4 });
  const session = new SessionManager(cards, s, null, 'deck');
  assert.equal(session.index, 4);
  assert.equal('startIndex' in s, false);
});

test('the sleep timer counts down only while playing', () => {
  const session = new SessionManager(cards, settings(), null, 'deck');
  session.setSleepTimer(45 * 60_000);
  assert.equal(session.sleepState().remainingMs, 45 * 60_000, 'not playing yet: nothing counted');
  session.setSleepTimer(null);
  assert.equal(session.sleepState(), null);
});

test('the fade starts in the last seconds and stops at its floor', () => {
  const session = new SessionManager(cards, settings(), null, 'deck', { sleep: { ms: 5_000, fade: true } });
  const v = session._volume();
  assert.ok(v < 1 && v > FADE_FLOOR, `5 s before the end the volume is part way down (${v})`);
  session.setSleepTimer(60_000, { fade: false });
  assert.equal(session._volume(), 1, 'no fade when it is switched off');
});

test('counts carried over from a restarted session keep counting', () => {
  const session = new SessionManager(cards, settings(), null, 'deck', { stats: { heard: 12, replayed: 2, listenedMs: 60_000 } });
  assert.deepEqual(session.sessionStats(), { heard: 12, replayed: 2, listenedMs: 60_000 });
});

test('Tuning changes reach the session playing, but not its order or place', () => {
  const session = new SessionManager(cards, settings({ order: 'random', shuffleSeed: 7, pauseMs: 10000, nativeTtsRate: 1 }), null, 'deck');
  const order = session.queue.map((c) => c.front);
  session.index = 5;
  let progress = 0;
  session.addEventListener('progress', () => progress++);
  session.updateSettings(settings({ order: 'sequential', shuffleSeed: 9, startIndex: 0, pauseMs: 3000, nativeTtsRate: 1.2, deckAudioRate: 1.5 }));
  assert.equal(session.settings.pauseMs, 3000);
  assert.equal(session._sides(session.queue[5]).answer.ttsRate, 1.2, 'the next line spoken uses the new speed');
  assert.equal(session.player.rate, 1.5);
  assert.equal(session.settings.order, 'random', 'order and its seed take a new session');
  assert.equal(session.settings.shuffleSeed, 7);
  assert.deepEqual(session.queue.map((c) => c.front), order);
  assert.equal(session.index, 5);
  assert.ok(progress > 0, 'the screen is told');
});
