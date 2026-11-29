import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createPlayback } from '../dist/playback.mjs';
import { createPlaybackSpeed } from '../dist/playback-speed.mjs';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
function appFunction(name) {
  const start = source.search(new RegExp(`^  (?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0);
  const end = source.slice(start + 1).search(/^  (?:async )?function /m);
  assert.ok(end >= 0);
  return source.slice(start, start + 1 + end);
}
const controllerSource = source.slice(source.indexOf('  const playback = createPlayback({'), source.indexOf('  function syncPlayback('));
const settle = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness({ initial = 2, years = [2015, 2016, 2023], prepare = () => {} } = {}) {
  const nodes = new Map(), commits = [], movements = [], waits = new Map();
  let waitId = 0;
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } });
    return nodes.get(id);
  };
  const state = { data: { years }, region: 'seoul', yearIndex: initial, mode: 'absolute', compare: false };
  const context = vm.createContext({
    $, state, yearRequest: 0, pendingYearPresentation: null,
    playbackSpeed: createPlaybackSpeed(), reducedMotion: { matches: false },
    viewerReady: true, webglUnavailable: false, rendererUnavailable: false,
    createPlayback: options => createPlayback({ ...options,
      schedule(callback, delay) { const id = ++waitId; waits.set(id, { callback, delay }); return id; },
      cancel(id) { waits.delete(id); },
    }),
    prepareYear: prepare, year: () => state.data.years[state.yearIndex],
    baseline: () => state.data.years[0], monthly: () => false,
    periodName: value => `${value}년`, periodLabel: String, region: () => ({ id: state.region }),
    leaveGuide() {}, clearPlaceStory() {}, cancelPendingComparison() {}, announce() {},
    viewer: { transitionTo(r, y) { movements.push(y); return Promise.resolve(true); }, cancelSurfaceTransition() {} },
    fadeYearImages() { assert.fail('Single 3D artwork must not use image playback'); },
    renderHeading() { $('scene-year').textContent = String(state.data.years[state.yearIndex]); },
    render() { commits.push(state.yearIndex); return Promise.resolve(true); },
  });
  vm.runInContext(controllerSource + ['syncPlayback', 'stopPlay', 'playYears', 'setYear', 'cancelYearPresentation', 'presentYear'].map(appFunction).join('\n') + '\nthis.controller = playback;', context);
  const next = async () => { const [id, task] = waits.entries().next().value; waits.delete(id); task.callback(); await settle(); };
  return { context, state, $, commits, movements, waits, next };
}

test('replay cuts to the fully prepared first observation, dwells, then traces only forward changes', async () => {
  const loading = deferred();
  const h = harness({ prepare: index => index === 0 ? loading.promise : undefined });
  h.context.playYears();
  assert.equal(h.state.yearIndex, 2);
  assert.match(h.$('timeline-caption').textContent, /첫 관측 준비 중/);
  assert.deepEqual(h.commits, []); assert.equal(h.waits.size, 0);
  loading.resolve(); await settle();
  assert.equal(h.state.yearIndex, 0);
  assert.deepEqual(h.movements, []);
  assert.match(h.$('timeline-caption').textContent, /2015년.*첫 관측부터 다시 시작/);
  assert.equal([...h.waits.values()][0].delay, 2000);
  await h.next();
  assert.equal(h.state.yearIndex, 1); assert.deepEqual(h.movements, [2016]);
  await h.next();
  assert.equal(h.state.yearIndex, 2); assert.deepEqual(h.movements, [2016, 2023]);
  assert.deepEqual(h.commits, [0, 1, 2]);
  assert.equal(h.context.controller.playing, false); assert.equal(h.waits.size, 0);
});

test('stopping while first observation loads retains the latest observation and ignores the late reset', async () => {
  const loading = deferred(), h = harness({ prepare: () => loading.promise });
  h.context.playYears(); h.context.stopPlay();
  loading.resolve(); await settle();
  assert.equal(h.state.yearIndex, 2); assert.deepEqual(h.commits, []);
  assert.deepEqual(h.movements, []); assert.equal(h.waits.size, 0);
  assert.equal(h.context.controller.playing, false);
});

test('a manual year choice supersedes pending restart and still animates a deliberate backward selection', async () => {
  const loading = deferred(), h = harness({ prepare: index => index === 0 ? loading.promise : undefined });
  h.context.playYears();
  await h.context.setYear(1);
  assert.equal(h.state.yearIndex, 1); assert.deepEqual(h.movements, [2016]);
  loading.resolve(); await settle();
  assert.equal(h.state.yearIndex, 1); assert.deepEqual(h.commits, [1]);
  assert.equal(h.waits.size, 0); assert.equal(h.context.controller.playing, false);
});

test('failed first-observation preparation never cuts or animates the current latest surface', async () => {
  const loading = deferred(), h = harness({ prepare: () => loading.promise });
  h.context.playYears(); loading.reject(new Error('offline')); await settle();
  assert.equal(h.state.yearIndex, 2); assert.deepEqual(h.commits, []); assert.deepEqual(h.movements, []);
  assert.match(h.$('timeline-caption').textContent, /불러오지 못해/);
  assert.equal(h.context.controller.playing, false);
});

test('playing from a middle observation holds that observation before advancing and never resets to the start', async () => {
  const h = harness({ initial: 1 }); h.context.playYears(); await settle();
  assert.equal(h.state.yearIndex, 1); assert.deepEqual(h.commits, []); assert.deepEqual(h.movements, []);
  await h.next();
  assert.deepEqual(h.commits, [2]); assert.deepEqual(h.movements, [2023]);
});
