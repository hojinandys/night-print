import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createSurfaceTransition } from '../dist/surface-transition.mjs';

const source = readFileSync(new URL('../dist/viewer3d.js', import.meta.url), 'utf8');
function method(name) {
  const start = source.search(new RegExp(`^  (?:async )?${name}\\(`, 'm'));
  assert.ok(start >= 0);
  const next = source.slice(start + 1).search(/^  (?:async )?[a-zA-Z]+\(/m);
  return source.slice(start, start + 1 + next).trim();
}
class Group {
  constructor() { this.children = []; this.visible = true; }
  add(item) { item.parent?.remove(item); this.children.push(item); item.parent = this; }
  remove(item) { this.children = this.children.filter(x => x !== item); item.parent = null; }
  clear() { for (const item of [...this.children]) this.remove(item); }
  traverse(fn) { fn(this); for (const item of this.children) fn(item); }
}
function disposeGroup(group) {
  group.traverse(item => { item.geometry?.dispose(); item.material?.dispose(); }); group.clear();
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function record(key, count = 2) { return { key, frames: [], model: { layers: Array.from({ length: count }, (_, toIndex) => ({ toIndex })) } }; }
function harness(extra = {}) {
  const views = [], rendered = [];
  const viewer = {
    mode: 'absolute', comparing: false, generation: 0, year: 2015,
    frame: { z: new Float32Array([1]) }, base: { xy: new Float32Array([0, 0]) },
    scene: new Group(), dynamic: new Group(), secondary: new Group(),
    selection: new Group(), secondarySelection: new Group(), markerLayer: {},
    canvas: { dataset: {}, getAttribute() { return 'observation'; }, setAttribute() {} },
    host: { clientWidth: 800, clientHeight: 600 }, camera: {},
    panes() { return this.comparing ? [{ left: 0, top: 0, width: .5, height: 1 }, { left: .5, top: 0, width: .5, height: 1 }] : [{ left: 0, top: 0, width: 1, height: 1 }]; },
    renderer: { setScissorTest() {}, setViewport() {}, setScissor() {}, render() { rendered.push(viewer.memoryView?.group.visible ?? false); } },
    buildMemoryTraces(from, to, fromRecord, toRecord) {
      const view = { group: new Group(), from, to, fromRecord, toRecord, ticks: [], disposed: false,
        update(t) { this.ticks.push(t); }, dispose() { this.disposed = true; } };
      views.push(view); return view;
    },
    buildSurface(group) { disposeGroup(group); group.add({ material: { opacity: 1, transparent: false, depthWrite: true, dispose() {} } }); },
    cancelSurfaceTransition() { this.surfaceMotion?.cancel(); },
    buildFixed() {}, setInteraction() {}, makeMarkers() {}, resize() {}, reset() {}, projectMarkers() {},
  };
  const context = vm.createContext({ viewer, THREE: { Group }, disposeGroup, createSurfaceTransition,
    performance: { now: () => 0 }, surfaceSampler: () => ({ height: () => 1 }),
    interactionData: async () => null, ...extra });
  vm.runInContext(`Object.assign(viewer,{${['setLightMemory', 'buildLightMotion', 'crossfadeSurface', 'renderViews', 'show'].map(method).join(',')}})`, context);
  return { viewer, views, rendered, context };
}

test('persistent memory survives same-observation rebuilds and disposes only when replaced', () => {
  const { viewer, views } = harness();
  const first = record('first'), frame = viewer.frame;
  viewer.setLightMemory(first, frame);
  const original = viewer.memoryView;
  viewer.setLightMemory({ ...first }, frame);
  assert.equal(viewer.memoryView, original);
  assert.equal(views.length, 1);
  assert.equal(original.disposed, false);
  assert.deepEqual(original.ticks, [1]);
  viewer.setLightMemory(record('next', 3), { z: new Float32Array([2]) });
  assert.equal(original.disposed, true);
  assert.equal(viewer.canvas.dataset.lightMemoryLayers, '3');
  viewer.setLightMemory(null, viewer.frame);
  assert.equal(viewer.memoryView, null);
  assert.equal(viewer.canvas.dataset.lightMemoryLayers, '0');
  assert.equal(views.at(-1).disposed, true);
});

test('moving memory restores source on cancel and adopts the completed strokes without rebuilding', () => {
  const { viewer, views } = harness();
  const before = record('before'), after = record('after', 3), target = { z: new Float32Array([2]) };
  viewer.setLightMemory(before, viewer.frame);
  const sourceView = viewer.memoryView;
  const cancelled = viewer.buildLightMotion(null, target, [], after);
  const cancelledView = views.at(-1);
  assert.notEqual(cancelledView, sourceView);
  assert.equal(views.length, 2);
  assert.ok(viewer.scene.children.includes(cancelledView.group));
  assert.equal(viewer.memoryMoving, true);
  assert.equal(sourceView.group.visible, false);
  cancelled.update(.6); cancelled.finish(false);
  assert.equal(viewer.memoryMoving, false);
  assert.equal(viewer.memoryView, sourceView);
  assert.equal(sourceView.group.visible, true);
  assert.equal(sourceView.disposed, false);
  assert.equal(cancelledView.disposed, true);
  assert.equal(cancelledView.group.parent, null);
  assert.ok(viewer.scene.children.includes(sourceView.group));
  assert.equal(views.length, 2, 'Cancellation restores the exact old strokes rather than rebuilding them');
  const completed = viewer.buildLightMotion(null, target, [], after);
  const movingView = views.at(-1);
  assert.notEqual(movingView, sourceView);
  assert.equal(views.length, 3);
  completed.update(.8); completed.update(1); completed.finish(true);
  assert.equal(viewer.memoryMoving, false);
  assert.equal(viewer.lightMemory, after);
  assert.equal(viewer.memoryFrame, target);
  assert.equal(sourceView.disposed, true);
  assert.equal(sourceView.group.parent, null);
  assert.equal(viewer.memoryView, movingView, 'Arrival owns the same in-flight geometry and material');
  assert.equal(movingView.disposed, false);
  assert.equal(movingView.group.parent, viewer.scene);
  assert.equal(views.length, 3, 'Completing a transition must not invoke buildMemoryTraces again');
  assert.equal(movingView.ticks.at(-1), 1);
  assert.equal(viewer.canvas.dataset.lightMemoryLayers, '3');
  viewer.setLightMemory({ ...after }, target);
  assert.equal(viewer.memoryView, movingView, 'The following observation commit retains the adopted view');
  assert.equal(views.length, 3);
  assert.equal(movingView.disposed, false);
  viewer.renderViews();
  assert.equal(viewer.memoryView.group.visible, true, 'The reached observation keeps its memory without a running animation');
});

test('changed footprints hide old memory while blending and do not transplant it on completion', async () => {
  const { viewer, rendered } = harness();
  viewer.setLightMemory(record('old-mask'), viewer.frame);
  const old = viewer.memoryView;
  viewer.buildSurface(viewer.dynamic);
  const cancelled = viewer.crossfadeSurface({ z: new Float32Array([3]) }, 2016, { duration: 500 });
  viewer.renderViews(); assert.equal(rendered.at(-1), false);
  viewer.surfaceMotion.cancel(); assert.equal(await cancelled, false);
  viewer.renderViews(); assert.equal(rendered.at(-1), true);
  assert.equal(viewer.memoryView, old);
  const completed = viewer.crossfadeSurface({ z: new Float32Array([4]) }, 2017, { duration: 500 });
  viewer.surfaceMotion.tick(500); assert.equal(await completed, true);
  assert.equal(viewer.memoryView, null);
  assert.equal(old.disposed, true);
});

test('both comparison panes and static change mode exclude persistent brightness history', () => {
  const { viewer, rendered } = harness();
  viewer.setLightMemory(record('annual'), viewer.frame);
  viewer.comparing = true; viewer.renderViews();
  assert.deepEqual(rendered, [false, false]);
  viewer.comparing = false; viewer.mode = 'change'; viewer.renderViews();
  assert.equal(rendered.at(-1), false);
  viewer.mode = 'absolute'; viewer.renderViews();
  assert.equal(rendered.at(-1), true);
});

test('late history load cannot replace the observation and memory of a newer region', async () => {
  const oldLoad = deferred(), nextLoad = deferred();
  const fixed = { xy: new Float32Array([0, 0]) }, frames = { old: { z: new Float32Array([1]) }, next: { z: new Float32Array([2]) } };
  const { viewer } = harness({ packet: async url => url.endsWith('-base') ? fixed : frames[url],
    readLightMemory: region => region.id === 'old' ? oldLoad.promise : nextLoad.promise });
  const region = id => ({ id, webgl: { static_url: id + '-base', frames: { absolute: [{ year: 2023, url: id }] } } });
  const old = viewer.show(region('old'), 2023, 'absolute');
  for (let i = 0; i < 4; i++) await Promise.resolve();
  const next = viewer.show(region('next'), 2023, 'absolute');
  nextLoad.resolve(record('next-record'));
  assert.equal(await next, true);
  const current = viewer.memoryView;
  oldLoad.resolve(record('stale-record'));
  assert.equal(await old, false);
  assert.equal(viewer.regionId, 'next');
  assert.equal(viewer.lightMemory.key, 'next-record');
  assert.equal(viewer.memoryView, current);
});
