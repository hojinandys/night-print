import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { districtAtPoint } from '../dist/gallery-geography.mjs';

const source = readFileSync(new URL('../dist/gallery.js', import.meta.url), 'utf8');
const start = source.indexOf('// A tap selects geography');
const end = source.indexOf("canvas.addEventListener('webglcontextlost'", start);
assert.ok(start >= 0 && end > start, 'The actual renderer pointer block must remain discoverable');
const pointerBlock = source.slice(start, end);
const square = (a, b, c, d) => [[a, b], [c, b], [c, d], [a, d], [a, b]];
const geography = {
  coordinates: { system: 'original_relief_world_xy', north: '+Y' },
  districts: [{ id: '11', name: '왼쪽 구역', polygons: [{ outer: square(0, 0, 4, 4), holes: [square(1.5, 1.5, 2.5, 2.5)] }] },
    { id: '22', name: '오른쪽 구역', polygons: [{ outer: square(5, 0, 7, 4), holes: [] }] }],
};

class Point {
  constructor(x, y, z = 0) { Object.assign(this, { x, y, z }); }
  clone() { return new Point(this.x, this.y, this.z); }
}

// Camera intersection and the canvas are fixtures. The pointer state machine
// is extracted verbatim from gallery.js; geographic containment uses the real
// helper. GPU ray accuracy and OrbitControls capture are browser-test concerns.
function harness(interaction = geography) {
  const handlers = new Map(), selected = [], rays = [], intersections = [], localCalls = [], geographyCalls = [];
  const body = { kind: 'observed-body' }, baseMesh = { kind: 'administrative-base' }, camera = { kind: 'camera' };
  const shift = { x: 10, y: -20, z: .12 };
  const rect = { left: 40, top: 80, width: 400, height: 200 };
  const state = { hits: [{ object: body, point: new Point(11, -18, 3.12) }] };
  const canvas = {
    addEventListener(type, handler) { assert.ok(!handlers.has(type)); handlers.set(type, handler); },
    getBoundingClientRect() { return { ...rect }; },
  };
  const context = vm.createContext({
    canvas, camera, surface: { body, baseMesh }, guideInteraction: interaction,
    sculpture: { worldToLocal(point) {
      localCalls.push({ object: point, before: { x: point.x, y: point.y, z: point.z } });
      point.x -= shift.x; point.y -= shift.y; point.z -= shift.z; return point;
    } },
    districtAtPoint(data, x, y) { geographyCalls.push({ data, x, y }); return districtAtPoint(data, x, y); },
    selectDistrict(id) { selected.push(id); },
    THREE: {
      Vector2: class { set(x, y) { this.x = x; this.y = y; return this; } },
      Raycaster: class {
        setFromCamera(pointer, targetCamera) { rays.push({ x: pointer.x, y: pointer.y, camera: targetCamera }); }
        intersectObjects(targets, recursive) { intersections.push({ targets: Array.from(targets), recursive }); return state.hits; }
      },
    },
  });
  vm.runInContext(pointerBlock, context, { filename: 'gallery-pointer-block.js' });
  const dispatch = (type, values = {}) => {
    const handler = handlers.get(type); assert.ok(handler, `Actual ${type} handler exists`);
    handler({ pointerId: 1, button: 0, clientX: 240, clientY: 180, ...values });
  };
  const tap = (values = {}) => { dispatch('pointerdown', values); dispatch('pointerup', values); };
  const pointAt = (x, y, z = 3, object = body) => { state.hits = [{ object, point: new Point(x + shift.x, y + shift.y, z + shift.z) }]; };
  return { context, dispatch, tap, pointAt, selected, rays, intersections, localCalls, geographyCalls, state, body, baseMesh, camera, rect, shift };
}

test('a tap uses canvas-relative camera coordinates and transforms the ray hit to original geographic XY', () => {
  const h = harness(), original = h.state.hits[0].point;
  h.tap({ clientX: 140, clientY: 130 });
  assert.deepEqual(h.selected, ['11']);
  assert.deepEqual(h.rays, [{ x: -.5, y: .5, camera: h.camera }]);
  assert.equal(h.localCalls.length, 1); assert.notEqual(h.localCalls[0].object, original, 'worldToLocal receives a clone');
  assert.deepEqual([original.x, original.y, original.z], [11, -18, 3.12], 'Ray intersection remains unchanged');
  assert.deepEqual(h.geographyCalls.map(call => [call.x, call.y]), [[1, 2]]);
  assert.equal(h.geographyCalls[0].data, geography);
});

test('raycasting targets both the observation body and administrative base, with a body-only fallback', () => {
  const h = harness(); h.pointAt(6, 2, 0, h.baseMesh); h.tap();
  assert.deepEqual(h.intersections[0], { targets: [h.body, h.baseMesh], recursive: false });
  assert.deepEqual(h.selected, ['22'], 'A base hit can identify its administrative district without inventing a value');
  h.context.surface.baseMesh = null; h.pointAt(1, 2); h.tap();
  assert.deepEqual(h.intersections[1], { targets: [h.body], recursive: false });
  assert.deepEqual(h.selected, ['22', '11']);
});

test('a drag ending more than six pixels away never raycasts or selects', () => {
  const h = harness(); h.dispatch('pointerdown'); h.dispatch('pointerup', { clientX: 247 });
  assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
});

test('a drag ending exactly six pixels away is excluded at the selection threshold', () => {
  const h = harness(); h.dispatch('pointerdown'); h.dispatch('pointerup', { clientX: 246 });
  assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
});

test('a drag that leaves and returns to its starting point remains a drag', () => {
  const h = harness(); h.dispatch('pointerdown'); h.dispatch('pointermove', { clientX: 280 });
  h.dispatch('pointermove', { clientX: 240 }); h.dispatch('pointerup');
  assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
});

test('touching the six-pixel motion threshold and returning also retains the moved state', () => {
  const h = harness(); h.dispatch('pointerdown'); h.dispatch('pointermove', { clientY: 186 });
  h.dispatch('pointerup'); assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
});

test('subthreshold pointer jitter remains a selectable tap', () => {
  const h = harness(); h.dispatch('pointerdown'); h.dispatch('pointermove', { clientX: 245.9 });
  h.dispatch('pointerup', { clientX: 245.9 }); assert.deepEqual(h.selected, ['11']);
});

test('pinch gestures never select either pointer and a later single-pointer tap still works', () => {
  for (const order of [[1, 2], [2, 1]]) {
    const h = harness(); h.dispatch('pointerdown', { pointerId: 1 });
    h.dispatch('pointerdown', { pointerId: 2, clientX: 300 });
    h.dispatch('pointermove', { pointerId: 1, clientX: 230 });
    h.dispatch('pointermove', { pointerId: 2, clientX: 310 });
    for (const pointerId of order) h.dispatch('pointerup', { pointerId });
    assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
    h.tap({ pointerId: 3 }); assert.deepEqual(h.selected, ['11']);
  }
});

test('right and middle buttons are ignored without poisoning a subsequent left tap', () => {
  const h = harness(); h.tap({ button: 2 }); h.tap({ button: 1 });
  assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
  h.tap(); assert.deepEqual(h.selected, ['11']);
});

test('pointer cancellation and unmatched releases cannot select or retain a stale candidate', () => {
  const h = harness(); h.dispatch('pointerup');
  h.dispatch('pointerdown'); h.dispatch('pointercancel'); h.dispatch('pointerup');
  assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
  h.dispatch('pointerdown', { pointerId: 4 }); h.dispatch('pointerup', { pointerId: 5 }); h.dispatch('pointerup', { pointerId: 4 });
  assert.deepEqual(h.selected, []);
  h.tap(); assert.deepEqual(h.selected, ['11']);
});

test('a ray with no hit or a geographic hole/outside hit does not choose a nearest district', () => {
  const h = harness(); h.state.hits = []; h.tap(); assert.deepEqual(h.selected, []);
  assert.equal(h.localCalls.length, 0);
  h.pointAt(2, 2, 0, h.baseMesh); h.tap();
  h.pointAt(4.5, 2, 0, h.baseMesh); h.tap();
  h.pointAt(100, 100); h.tap();
  assert.deepEqual(h.selected, []); assert.equal(h.geographyCalls.length, 3);
});

test('missing surface or geographic metadata makes a tap a safe no-op', () => {
  for (const key of ['surface', 'guideInteraction']) {
    const h = harness(); h.context[key] = null; h.tap();
    assert.deepEqual(h.selected, []); assert.deepEqual(h.rays, []);
  }
});

test('an actual published district anchor is selected through the same transformed pointer path', () => {
  const root = new URL('../dist/', import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
  const seoul = manifest.regions.find(region => region.id === 'seoul');
  const actual = JSON.parse(readFileSync(new URL(seoul.interaction_url, root)));
  const anchor = seoul.webgl.district_anchors.find(entry => entry.name === '강서구');
  const h = harness(actual); h.pointAt(anchor.xyz[0], anchor.xyz[1], 0, h.baseMesh); h.tap();
  assert.deepEqual(h.selected, [String(anchor.id)]);
  assert.ok(Math.abs(h.geographyCalls[0].x - anchor.xyz[0]) < 1e-14);
  assert.ok(Math.abs(h.geographyCalls[0].y - anchor.xyz[1]) < 1e-14);
});
