import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
function appFunction(name) {
  const start = source.search(new RegExp(`^  (?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0);
  const next = source.slice(start + 1).search(/^  (?:async )?function /m);
  assert.ok(next >= 0);
  return source.slice(start, start + 1 + next);
}
function harness(overrides = {}) {
  const nodes = new Map(), classes = new Set();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, {
      attributes: {}, hidden: false, checked: false,
      classList: { toggle() {} },
      setAttribute(key, value) { this.attributes[key] = value; },
      focus() { context.focused = id; },
    });
    return nodes.get(id);
  };
  const state = { data: { years: [2015, 2017, 2019, 2023] }, region: 'busan', yearIndex: 3,
    mode: 'change', exploring: false, infoHidden: true, compare: false,
    compareA: 2015, compareB: 2019, quality: false, district: null,
    zoom: false, guide: null, placeStory: null, ...overrides };
  const camera = { azimuth: 1.2, elevation: .7, zoom: 1.5 };
  const calls = [];
  const context = vm.createContext({
    state, $, document: { body: { classList: { toggle(name, active) { active ? classes.add(name) : classes.delete(name); } } } },
    viewer: {
      camera,
      select(id) { calls.push(['select', id]); },
      setMarkersVisible(value) { calls.push(['markers', value]); },
      setQualityVisible(value) { calls.push(['quality', value]); },
      reset() { assert.fail('Disclosure must not reset the camera'); },
      dispose() { assert.fail('Disclosure must not destroy the artwork'); },
    },
    stopPlay() { calls.push(['stop']); },
    leaveGuide() { state.guide = null; },
    clearPlaceStory() { state.placeStory = null; },
    render() { calls.push(['render']); },
    fitImmersiveCanvas() {},
    announce(message) { context.announcement = message; },
    yearIndex: value => state.data.years.indexOf(value),
    year: () => state.data.years[state.yearIndex],
    periodName: value => `${value}년`,
    pendingFocus: null,
  });
  vm.runInContext(['syncInfo', 'syncExploration', 'setExploration'].map(appFunction).join('\n'), context);
  return { context, state, $, calls, camera, classes };
}

test('opening records preserves a running observation, camera and region without rendering again', () => {
  const h = harness();
  const original = { yearIndex: h.state.yearIndex, region: h.state.region, mode: h.state.mode, camera: { ...h.camera } };
  h.context.setExploration(true);
  assert.equal(h.state.exploring, true);
  assert.equal(h.state.infoHidden, false);
  assert.equal(h.$('place-panel').hidden, false);
  assert.equal(h.$('explore-toggle').attributes['aria-expanded'], 'true');
  assert.equal(h.$('explore-toggle').textContent, '기록 접기');
  assert.ok(h.classes.has('records-open'));
  assert.deepEqual({ yearIndex: h.state.yearIndex, region: h.state.region, mode: h.state.mode, camera: h.camera }, original);
  assert.deepEqual(h.calls, [], 'Opening must not stop playback or reload the surface');
});

test('closing records exits a complete comparison to B and removes hidden selection overlays', () => {
  const h = harness({ exploring: true, compare: true, mode: 'absolute', yearIndex: 2,
    quality: true, district: 'selected', zoom: true, guide: 2, placeStory: 'case' });
  h.context.pendingFocus = 'selected'; h.$('show-markers').checked = true;
  h.context.setExploration(false);
  assert.equal(h.state.region, 'busan');
  assert.equal(h.state.yearIndex, h.state.data.years.indexOf(2019));
  assert.equal(h.state.compare, false);
  assert.equal(h.state.mode, 'absolute');
  assert.equal(h.state.guide, null);
  assert.equal(h.state.placeStory, null);
  assert.equal(h.state.district, null);
  assert.equal(h.state.zoom, false);
  assert.equal(h.state.quality, false);
  assert.equal(h.context.pendingFocus, null);
  assert.equal(h.$('show-markers').checked, false);
  assert.equal(h.$('place-panel').hidden, true);
  assert.deepEqual(h.calls, [['stop'], ['select', null], ['quality', false], ['markers', false], ['render']]);
  assert.equal(h.context.focused, 'explore-toggle');
  assert.equal(h.$('explore-toggle').attributes['aria-expanded'], 'false');
  assert.match(h.context.announcement, /2019년/);
  assert.deepEqual(h.camera, { azimuth: 1.2, elevation: .7, zoom: 1.5 });
});

test('closing a single change surface keeps its year and signed display instead of returning to brightness', () => {
  const h = harness({ exploring: true, mode: 'change', yearIndex: 1 });
  h.context.setExploration(false);
  assert.equal(h.state.mode, 'change');
  assert.equal(h.state.yearIndex, 1);
  assert.equal(h.state.region, 'busan');
  assert.match(h.context.announcement, /2017년/);
  assert.equal(h.$('place-panel').hidden, true);
});

test('region and observation updates do not silently reopen records or discard a sidebar choice', () => {
  const h = harness();
  h.context.syncExploration();
  h.state.region = 'jeju'; h.state.yearIndex = 1;
  h.context.syncExploration();
  assert.equal(h.state.exploring, false);
  assert.equal(h.$('place-panel').hidden, true);
  assert.equal(h.$('explore-toggle').attributes['aria-expanded'], 'false');
  h.context.setExploration(true);
  h.state.infoHidden = true;
  h.context.syncExploration();
  assert.equal(h.state.exploring, true);
  assert.equal(h.$('place-panel').hidden, true, 'An explicitly collapsed sidebar remains collapsed within records');
  assert.ok(h.classes.has('records-open'));
});
