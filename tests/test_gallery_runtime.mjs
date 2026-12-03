import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createSurfaceSequence, sampleSurfaceMotion } from '../dist/gallery-surface.mjs';
import { createGalleryPlayback, tickGalleryPlayback, toggleGalleryPlayback } from '../dist/gallery-playback.mjs';
import { adjacentReading, districtReadings } from '../dist/gallery-reading.mjs';
import { radianceReading } from '../dist/gallery-magnitude.mjs';

const source = readFileSync(new URL('../dist/gallery.js', import.meta.url), 'utf8');
function fn(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `${name} exists`);
  const next = source.slice(start + 1).search(/^(?:async )?function |^\$\('gallery-reset'\)\.addEventListener/m);
  assert.ok(next >= 0);
  return source.slice(start, start + 1 + next);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
class Node {
  constructor() { this.handlers = {}; this.dataset = {}; this.attrs = {}; this.disabled = false; this.textContent = ''; this.value = '1'; }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(type, handler) { this.handlers[type] = handler; }
  click() { if (!this.disabled) return this.handlers.click?.(); }
}
class Vector {
  constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
}
class Group {
  constructor() { this.children = []; this.position = new Vector(); this.scale = new Vector(1, 1, 1); this.userData = {}; }
  add(...items) { for (const item of items) { item.parent?.remove(item); this.children.push(item); item.parent = this; } }
  remove(item) { this.children = this.children.filter(child => child !== item); item.parent = null; }
  clear() { for (const item of [...this.children]) this.remove(item); }
  traverse(visit) { visit(this); for (const child of this.children) child.traverse ? child.traverse(visit) : visit(child); }
}
const base = { xy: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), faces: new Uint32Array([0, 1, 2, 3]) };
const frame = (year = 2015) => ({ z: new Float32Array([1 + (year - 2015) * .2, 2 - (year - 2015) * .3, 1, 1.5]) });
const ordinaryPacket = async url => url.endsWith('/static') ? base : frame(Number(url.split('/').at(-1)));
function harness(packetOverride = ordinaryPacket) {
  const nodes = new Map(), resources = [], errors = [], draws = [];
  const $ = id => { if (!nodes.has(id)) nodes.set(id, new Node()); return nodes.get(id); };
  class Geometry {
    constructor() { this.attributes = {}; this.disposed = false; resources.push(this); }
    setAttribute(key, value) { this.attributes[key] = value; return this; }
    setIndex(value) { this.index = value; return this; }
    computeVertexNormals() {} computeBoundingSphere() {}
    dispose() { this.disposed = true; }
  }
  class Material {
    constructor(options) { Object.assign(this, { opacity: 1, transparent: false, depthWrite: true }, options); this.disposed = false; resources.push(this); }
    dispose() { this.disposed = true; }
  }
  class Mesh extends Group { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
  const manifest = { regions: ['seoul', 'busan', 'jeju'].map(id => ({ id, webgl: { static_url: `${id}/static`, frames: { absolute: [2015, 2016, 2017].map(year => ({ year, url: `${id}/${year}` })) } } })) };
  const regionButtons = manifest.regions.map(region => { const button = new Node(); button.dataset.galleryRegion = region.id; return button; });
  const actions = ['gallery-replay', 'gallery-fold', 'gallery-reset', 'gallery-speed'].map($);
  const reduced = { matches: false, handlers: {}, addEventListener(name, handler) { this.handlers[name] = handler; } };
  const document = new Node(); document.hidden = false;
  const renderer = { domElement: new Node(), setAnimationLoop(callback) { this.loop = callback; } };
  const context = vm.createContext({
    $, status: $('gallery-status'), manifest, regionButtons, actions, reduced, renderer, canvas: renderer.domElement,
    names: { seoul: '서울', busan: '부산', jeju: '제주' },
    readings: [], magnitudeReadings: [], districtPairs: [], sculpture: null, surface: null, sequence: null, observations: null, player: null, currentRegion: undefined,
    generation: 0, contextLost: false, dirty: false, previousTime: null, traces: true, speed: 1, lastSample: '', sample: {}, traceBlend: 1,
    traceUniform: { value: 1 }, vertexData: '', attachedTraceShader: '', document,
    home: null, scene: new Group(), controls: { enableDamping: true, update() {} },
    bloom: { bind() {}, render() { draws.push(true); } },
    resetView() {}, setupGuide() {}, positionGuide() {}, syncLocationReading() {}, updateGuideSurface() {}, console: { error(...args) { errors.push(args); } }, packet: packetOverride,
    createSurfaceSequence, sampleSurfaceMotion, createGalleryPlayback, tickGalleryPlayback, toggleGalleryPlayback, adjacentReading, districtReadings, radianceReading,
    THREE: {
      Group, BufferGeometry: Geometry, BufferAttribute: class { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; } setUsage() { return this; } },
      Mesh, MeshStandardMaterial: Material, ShaderMaterial: Material,
      Color: class { constructor(...values) { this.values = values; } }, DoubleSide: 2,
      Vector3: Vector, Sphere: class {},
      Box3: class {
        constructor() { this.min = new Vector(Infinity, Infinity, Infinity); this.max = new Vector(-Infinity, -Infinity, -Infinity); }
        expandByPoint(v) { for (const key of ['x','y','z']) { this.min[key] = Math.min(this.min[key], v[key]); this.max[key] = Math.max(this.max[key], v[key]); } return this; }
        getCenter(v) { return v.set((this.min.x+this.max.x)/2,(this.min.y+this.max.y)/2,(this.min.z+this.max.z)/2); }
        getBoundingSphere() { return { center: this.getCenter(new Vector()), radius: 3 }; }
      },
    },
  });
  vm.runInContext(['dispose', 'meshGeometry', 'surfaceMaterial', 'createSurface', 'updateGeometry', 'setReading', 'setSurface', 'clearCrossfade', 'applySample', 'label', 'syncPlayback', 'renderPlayback', 'loadRegion'].map(fn).join('\n'), context);
  const clickStart = source.indexOf("$('gallery-reset').addEventListener");
  const clickEnd = source.indexOf('regionButtons.forEach(button=>button.addEventListener', clickStart);
  assert.ok(clickEnd > clickStart);
  vm.runInContext(source.slice(clickStart, clickEnd), context);
  const lostStart = source.indexOf("  canvas.addEventListener('webglcontextlost'");
  const loopStart = source.indexOf('  renderer.setAnimationLoop(time=>{', lostStart);
  assert.ok(lostStart >= 0 && loopStart > lostStart);
  vm.runInContext(source.slice(lostStart, loopStart), context);
  const loopEnd = source.indexOf('\n  });\n}', loopStart);
  assert.ok(loopEnd > loopStart);
  vm.runInContext(source.slice(loopStart, loopEnd + '\n  });'.length), context);
  return { context, $, resources, errors, renderer, reduced, regionButtons, actions, draws };
}
const positions = h => Array.from(h.context.surface.body.geometry.attributes.position.array);
const changes = h => Array.from(h.context.surface.body.geometry.attributes.changeField.array);
const packedChanges = motion => {
  const reading = radianceReading(motion);
  assert.ok(reading, 'A compatible observation pair has a real radiance reading');
  return Array.from(reading.gain).flatMap((gain, i) => [gain, reading.loss[i]]);
};
function advance(h, from, to, step = 100) { for (let t = from; t <= to; t += step) h.renderer.loop(t); }

test('a late region result cannot replace the newer surface, active observation or record link', async () => {
  const old = deferred(), current = deferred();
  const h = harness(async url => { await (url.startsWith('seoul/') ? old.promise : current.promise); return ordinaryPacket(url); });
  const first = h.context.loadRegion('seoul'), next = h.context.loadRegion('busan');
  current.resolve(); await next;
  const sculpture = h.context.sculpture, count = h.resources.length, player = h.context.player, magnitudes = h.context.magnitudeReadings;
  assert.equal(h.context.currentRegion, 'busan');
  assert.equal(h.$('gallery-records').href, './records.html?region=busan');
  old.resolve(); await first;
  assert.equal(h.context.sculpture, sculpture);
  assert.equal(h.context.player, player);
  assert.equal(h.context.magnitudeReadings, magnitudes, 'A stale region cannot replace the current radiance cache');
  assert.equal(h.context.currentRegion, 'busan');
  assert.equal(h.resources.length, count, 'A stale packet result cannot allocate a second GPU surface');
  assert.equal(h.context.scene.children.length, 1);
});

test('invalid new observations retain the existing surface, playback and usable controls', async () => {
  const h = harness(async url => url === 'busan/2016' ? { z: new Float32Array([NaN]) } : ordinaryPacket(url));
  await h.context.loadRegion('seoul');
  advance(h, 0, 4600);
  const original = h.context.sculpture, player = h.context.player, previous = positions(h), count = h.resources.length, magnitudes = h.context.magnitudeReadings;
  await h.context.loadRegion('busan');
  assert.equal(h.context.sculpture, original);
  assert.equal(h.context.player, player);
  assert.equal(h.context.magnitudeReadings, magnitudes, 'Invalid replacement data retains the current radiance scale and observations');
  assert.deepEqual(positions(h), previous);
  assert.equal(h.context.currentRegion, 'seoul');
  assert.equal(h.resources.length, count, 'Validate all observations before creating a replacement surface');
  assert.ok(h.resources.every(resource => !resource.disposed));
  assert.ok(h.actions.every(button => !button.disabled));
  assert.match(h.$('gallery-status').textContent, /불러오지 못했습니다/);
});

test('context loss invalidates an outstanding load and cannot re-enable dead rendering controls', async () => {
  const pending = deferred(), h = harness(async url => { await pending.promise; return ordinaryPacket(url); });
  const loading = h.context.loadRegion('seoul');
  let prevented = false;
  h.renderer.domElement.handlers.webglcontextlost({ preventDefault() { prevented = true; } });
  pending.resolve(); await loading;
  assert.equal(prevented, true);
  assert.equal(h.context.sculpture, null);
  assert.equal(h.resources.length, 0);
  assert.equal(h.renderer.loop, null);
  assert.ok([...h.actions, ...h.regionButtons].every(button => button.disabled));
  const generation = h.context.generation;
  await h.context.loadRegion('busan');
  assert.equal(h.context.generation, generation);
});

test('pause and speed selection retain the exact partial surface until playback resumes', async () => {
  const h = harness(); await h.context.loadRegion('seoul');
  advance(h, 0, 6000);
  h.$('gallery-replay').click();
  const paused = positions(h), elapsed = h.context.player.elapsed;
  h.$('gallery-speed').value = '.5'; h.$('gallery-speed').handlers.change();
  advance(h, 6100, 7100);
  assert.deepEqual(positions(h), paused);
  assert.equal(h.context.player.elapsed, elapsed);
  assert.equal(h.context.player.playing, false);
  h.$('gallery-replay').click();
  h.renderer.loop(20000);
  assert.deepEqual(positions(h), paused, 'Resume starts from the paused instant despite elapsed wall time');
  h.renderer.loop(20100);
  assert.equal(h.context.player.elapsed, elapsed + 50);
  assert.notDeepEqual(positions(h), paused);
});

test('one observed body carries moving material and retreating memory without floating geometry', async () => {
  const grid = { ...base, xy: new Float32Array([...base.xy, 5, 5]) };
  const values = { 2015: [1,1,1,1.5,NaN], 2016: [1.2,2,1,1.5,NaN], 2017: [1.4,1.7,1,1.5,NaN] };
  const h = harness(async url => url.endsWith('/static') ? grid : {
    z: new Float32Array(values[Number(url.split('/').at(-1))]),
  });
  await h.context.loadRegion('seoul');
  advance(h, 0, 15400);
  assert.equal(h.context.player.index, 1); assert.equal(h.context.player.progress, .5);
  const { surface, sequence } = h.context, expected = sampleSurfaceMotion(sequence.motions[1], .5);
  const attributes = surface.body.geometry.attributes, field = attributes.lightField.array;
  assert.equal(surface.group.children.length, 1, 'A transition cannot add detached surfaces or connecting walls');
  assert.equal(surface.group.children[0], surface.body);
  assert.deepEqual(positions(h), Array.from(expected.positions));
  assert.deepEqual(Array.from(attributes.materialHeight.array), Array.from(expected.materialHeight));
  assert.notEqual(attributes.materialHeight.array[0], expected.z[0], 'Engraved material advects while the same measured surface fills');
  assert.notEqual(attributes.materialHeight.array[1], expected.z[1], 'Retreat also moves the engraved material on the single surface');
  assert.ok(field[1] > 0); assert.equal(field[2], 0, 'A rising location does not receive the retreat front');
  assert.ok(field[5] > 0); assert.equal(field[4], 0, 'A falling location does not receive the rise front');
  assert.ok(field[3] < sequence.snapshots[1].retained[1] && field[3] > sequence.snapshots[2].retained[1],
    'Previously retained light is removed as this same surface descends');
  assert.ok(Array.from(field.slice(6)).every(value => value === 0), 'Static and missing locations receive no new light');
  assert.ok(!Array.from(surface.body.geometry.index.array).includes(4));
  assert.equal(attributes.materialHeight.array[4], 0);
  for (let i = 0; i < expected.z.length; i++) {
    assert.equal(field[i*3], expected.retained[i]);
    assert.equal(field[i*3+1], expected.riseFront[i]);
    assert.equal(field[i*3+2], expected.retreatFront[i]);
  }
  const capture = () => ({
    position: Array.from(attributes.position.array), light: Array.from(attributes.lightField.array),
    material: Array.from(attributes.materialHeight.array), changes: Array.from(attributes.changeField.array), meshes: surface.group.children.length,
  });
  h.$('gallery-replay').click();
  const paused = capture();
  h.$('gallery-speed').value = '.5'; h.$('gallery-speed').handlers.change();
  advance(h, 15500, 18600);
  assert.deepEqual(capture(), paused, 'Pause and speed selection preserve the body, all light fields and material coordinates');
  h.$('gallery-speed').value = '1'; h.$('gallery-speed').handlers.change();
  h.$('gallery-replay').click(); h.renderer.loop(20000);
  assert.deepEqual(capture(), paused);
  advance(h, 20100, 23000);
  assert.equal(h.context.player.index, 2); assert.equal(h.context.player.phase, 'complete');
  assert.deepEqual(positions(h), Array.from(sequence.snapshots[2].positions));
  assert.deepEqual(Array.from(attributes.materialHeight.array), Array.from(sequence.snapshots[2].z),
    'At the next actual observation, engraving and observed height settle exactly together');
  for (let i = 0; i < expected.z.length; i++) {
    assert.equal(field[i*3+1], 0); assert.equal(field[i*3+2], 0);
    assert.equal(field[i*3], sequence.snapshots[2].retained[i]);
  }
  assert.equal(surface.group.children.length, 1);
});

test('a hidden tab does not consume observation time or jump when it becomes visible', async () => {
  const h = harness(); await h.context.loadRegion('seoul'); advance(h, 0, 4800);
  const previous = positions(h), elapsed = h.context.player.elapsed;
  h.context.document.hidden = true; h.context.document.handlers.visibilitychange();
  assert.equal(h.context.player.elapsed, elapsed);
  assert.deepEqual(positions(h), previous);
  // Browsers can suspend animation callbacks entirely while a tab is hidden.
  h.context.document.hidden = false; h.context.document.handlers.visibilitychange(); h.renderer.loop(60000);
  assert.equal(h.context.player.elapsed, elapsed);
  h.renderer.loop(60100);
  assert.equal(h.context.player.elapsed, elapsed + 100);
});

test('reduced motion settles on an exact observation and advances only on explicit clicks', async () => {
  const h = harness(); await h.context.loadRegion('seoul'); advance(h, 0, 5600);
  assert.equal(h.context.player.phase, 'transition');
  h.reduced.matches = true; h.reduced.handlers.change();
  assert.equal(h.context.player.playing, false);
  assert.equal(h.$('gallery-replay').textContent, '다음 관측');
  assert.deepEqual(positions(h), Array.from(h.context.sequence.snapshots[0].positions));
  h.$('gallery-replay').click();
  assert.equal(h.context.player.index, 1);
  const exact = Array.from(h.context.sequence.snapshots[1].positions);
  assert.deepEqual(positions(h), exact);
  advance(h, 5700, 6100);
  h.$('gallery-fold').click(); h.renderer.loop(6200);
  assert.deepEqual(positions(h), exact, 'Hiding a trace never changes the observed surface');
  assert.equal(h.context.traceUniform.value, 0);
  assert.equal(h.$('gallery-fold').attrs['aria-pressed'], 'false');
  h.$('gallery-fold').click(); h.renderer.loop(6300);
  assert.equal(h.context.traceUniform.value, 1);
  assert.equal(h.context.player.index, 1);
  assert.match(h.$('gallery-status').textContent, /동작 줄이기/);
  h.$('gallery-replay').click();
  assert.equal(h.context.player.index, 2);
  assert.equal(h.$('gallery-replay').textContent, '처음 관측');
});

test('adjacent change remains readable after arrival and while paused or traces are hidden', async () => {
  const values = { 2015: [1,2,1,1.5], 2016: [1.2,1.7,1,1.5], 2017: [1.1,1.9,1,1.5] };
  const h = harness(async url => url.endsWith('/static') ? base : {
    z: new Float32Array(values[Number(url.split('/').at(-1))]),
  });
  await h.context.loadRegion('seoul');
  assert.equal(h.context.player.firstHoldMs, 4000);
  assert.equal(h.context.player.holdMs, 2400);
  assert.ok(changes(h).every(value => value === 0), 'The initial observation has no invented comparison');
  assert.equal(h.renderer.domElement.dataset.changeBasis, 'none');
  assert.equal(h.$('gallery-reading-period').textContent, '2015');
  assert.equal(h.$('gallery-reading-key').hidden, true);
  advance(h, 0, 10000);
  assert.deepEqual([h.context.player.index, h.context.player.phase], [1, 'hold']);
  const firstPair = changes(h);
  assert.deepEqual(firstPair, packedChanges(h.context.sequence.motions[0]));
  assert.ok(firstPair[0] > 0 && firstPair[3] > 0, 'Both gain and loss survive the transition endpoint');
  assert.equal(h.renderer.domElement.dataset.changeBasis, '2015/2016');
  assert.equal(h.$('gallery-reading-period').textContent, '2015 → 2016');
  assert.match(h.$('gallery-reading-caption').textContent, /앞선 관측과 비교/);
  assert.equal(h.$('gallery-reading-key').hidden, false);
  h.$('gallery-replay').click();
  h.$('gallery-fold').click();
  advance(h, 10100, 11200);
  assert.deepEqual(changes(h), firstPair, 'Folding historical traces cannot hide the independently encoded adjacent change');
  assert.ok(h.context.traceUniform.value < .01);
  assert.equal(h.context.player.elapsed, 0);
  assert.equal(h.renderer.domElement.dataset.changeBasis, '2015/2016');
  h.$('gallery-replay').click(); h.renderer.loop(12000);
  advance(h, 12100, 14400);
  assert.deepEqual([h.context.player.index, h.context.player.phase], [1, 'transition']);
  assert.deepEqual(changes(h), packedChanges(h.context.sequence.motions[1]));
  assert.ok(changes(h)[1] > 0 && changes(h)[2] > 0, 'The next pair reverses signs in this fixture');
  assert.equal(h.renderer.domElement.dataset.changeBasis, '2016/2017');
  assert.equal(h.$('gallery-reading-period').textContent, '2016 → 2017');
  advance(h, 14500, 20400);
  assert.equal(h.context.player.phase, 'complete');
  assert.deepEqual(changes(h), packedChanges(h.context.sequence.motions[1]));
  h.$('gallery-replay').click();
  assert.ok(changes(h).every(value => value === 0), 'Replay resets the comparison along with the first observation');
  assert.equal(h.renderer.domElement.dataset.changeBasis, 'none');
});

test('the displayed change field uses real radiance differences rather than equal logarithmic height steps', async () => {
  const values = { 2015: [0,1,2,1], 2016: [1,2,1,1], 2017: [1,2,1,1] };
  const h = harness(async url => url.endsWith('/static') ? base : { z: new Float32Array(values[Number(url.split('/').at(-1))]) });
  await h.context.loadRegion('seoul'); advance(h, 0, 10000);
  const motion = h.context.sequence.motions[0], field = changes(h);
  assert.equal(motion.gain[0], motion.gain[1], 'Both fixture points rise by exactly one displayed height unit');
  const radiance = height => Math.expm1(height * Math.log(101) / 2.8);
  const expected = [radiance(1) - radiance(0), 0, radiance(2) - radiance(1), 0, 0, radiance(2) - radiance(1), 0, 0];
  for (let i = 0; i < field.length; i++) assert.ok(Math.abs(field[i] - expected[i]) < 1e-5, `vertex component ${i} retains its actual nW change`);
  assert.ok(field[2] > field[0] * 4, 'The same display-height step at a brighter point represents a much larger radiance change');
  assert.equal(field[2], field[5], 'Equal observed gain and loss share the same absolute magnitude scale');
  assert.deepEqual(positions(h), Array.from(h.context.sequence.snapshots[1].positions), 'Magnitude coloring never changes measured geometry');
  h.$('gallery-replay').click(); h.$('gallery-fold').click(); advance(h, 10100, 11200);
  assert.deepEqual(changes(h), field, 'Pausing or removing historical traces cannot rescale the radiance difference');
});

test('changed observation coverage clears prior comparison from both crossfade surfaces', async () => {
  const h = harness(async url => {
    const result = await ordinaryPacket(url);
    return url.endsWith('/2017') ? { ...result, triangles: new Uint32Array([0,1,2]) } : result;
  });
  await h.context.loadRegion('seoul');
  advance(h, 0, 10000);
  assert.ok(changes(h).some(value => value > 0));
  advance(h, 10100, 15400);
  assert.equal(h.context.player.phase, 'transition');
  assert.ok(h.context.surface.crossfade);
  assert.ok(changes(h).every(value => value === 0), 'An incompatible pair cannot retain the preceding pair\'s colors');
  assert.ok(Array.from(h.context.surface.crossfade.userData.body.geometry.attributes.changeField.array).every(value => value === 0));
  assert.equal(h.renderer.domElement.dataset.changeBasis, 'none');
  assert.equal(h.$('gallery-reading-key').hidden, true);
  assert.doesNotMatch(h.$('gallery-reading-caption').textContent, /첫 관측/);
  advance(h, 15500, 18400);
  assert.equal(h.context.player.phase, 'complete');
  assert.ok(changes(h).every(value => value === 0));
  assert.equal(h.renderer.domElement.dataset.changeBasis, 'none');
});

test('region replacement clears the old comparison and labels before its new first observation', async () => {
  const h = harness(); await h.context.loadRegion('seoul'); advance(h, 0, 10000);
  const old = h.context.surface;
  assert.equal(h.renderer.domElement.dataset.changeBasis, '2015/2016');
  assert.ok(changes(h).some(value => value > 0));
  await h.context.loadRegion('busan');
  assert.equal(h.context.currentRegion, 'busan');
  assert.equal(h.context.player.index, 0);
  assert.equal(h.context.player.elapsed, 0);
  assert.ok(changes(h).every(value => value === 0));
  assert.equal(h.$('gallery-reading-region').textContent, '부산');
  assert.equal(h.$('gallery-reading-period').textContent, '2015');
  assert.equal(h.renderer.domElement.dataset.changeBasis, 'none');
  assert.equal(old.body.geometry.disposed, true);
  assert.equal(old.body.material.disposed, true);
  assert.equal(h.context.scene.children.length, 1);
});


test('the original plinth frames the artwork without modifying observations and is disposed on region replacement', async () => {
  const foundation = {
    ...base,
    base_positions: new Float32Array([-4,-3,-.1, 4,-3,-.1, 4,5,-.1, -4,5,-.1]),
    base_triangles: new Uint32Array([0,1,2,0,2,3]),
    base_normals: new Float32Array([0,0,1, 0,0,1, 0,0,1, 0,0,1]),
  };
  const original = Array.from(foundation.base_positions);
  const h = harness(async url => url.endsWith('/static') ? foundation : frame(Number(url.split('/').at(-1))));
  await h.context.loadRegion('seoul');
  const visible = h.context.surface;
  assert.equal(visible.group.children.length, 2, 'Only the measured body and original base are rendered');
  const plinth = visible.group.children.find(child => child !== visible.body);
  assert.ok(plinth, 'The supplied non-observation foundation is rendered separately from the measured body');
  assert.deepEqual(Array.from(visible.body.geometry.attributes.position.array).filter((_, i) => i % 3 === 2), Array.from(frame().z));
  assert.deepEqual(Array.from(plinth.geometry.attributes.position.array), original);
  assert.ok(Math.abs(visible.group.position.x) < 1e-12);
  assert.equal(visible.group.position.y, -1, 'Framing includes the wider foundation, rather than only the observed grid');
  const minBaseZ = Math.min(...original.filter((_, i) => i % 3 === 2)) * plinth.scale.z;
  assert.equal(h.context.home.center.z, (minBaseZ + 2) / 2 + visible.group.position.z);
  advance(h, 0, 6000);
  assert.deepEqual(Array.from(plinth.geometry.attributes.position.array), original, 'Light motion cannot deform the foundation');
  assert.deepEqual(Array.from(foundation.base_positions), original, 'Source geometry remains unchanged');
  await h.context.loadRegion('busan');
  assert.equal(plinth.geometry.disposed, true);
  assert.equal(plinth.material.disposed, true);
  assert.equal(visible.body.geometry.disposed, true);
  assert.equal(visible.body.material.disposed, true);
  assert.equal(h.context.scene.children.length, 1);
});
