import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createSurfaceSequence, sampleSurfaceMotion } from '../dist/gallery-surface.mjs';
import { sampleLightSkin } from '../dist/gallery-light-skin.mjs';
import { createGalleryPlayback, tickGalleryPlayback, toggleGalleryPlayback } from '../dist/gallery-playback.mjs';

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
    sculpture: null, surface: null, sequence: null, observations: null, player: null, currentRegion: undefined,
    generation: 0, contextLost: false, dirty: false, previousTime: null, traces: true, speed: 1, lastSample: '', sample: {}, skinSample: {}, traceBlend: 1,
    traceUniform: { value: 1 }, vertexData: '', document,
    home: null, scene: new Group(), controls: { enableDamping: true, update() {} },
    bloom: { bind() {}, render() { draws.push(true); } },
    resetView() {}, console: { error(...args) { errors.push(args); } }, packet: packetOverride,
    createSurfaceSequence, sampleSurfaceMotion, sampleLightSkin, createGalleryPlayback, tickGalleryPlayback, toggleGalleryPlayback,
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
  vm.runInContext(['dispose', 'meshGeometry', 'surfaceMaterial', 'lightSkinMaterial', 'createCurtain', 'createSurface', 'updateGeometry', 'setSurface', 'clearCrossfade', 'applySample', 'label', 'syncPlayback', 'renderPlayback', 'loadRegion'].map(fn).join('\n'), context);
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
function advance(h, from, to, step = 100) { for (let t = from; t <= to; t += step) h.renderer.loop(t); }

test('a late region result cannot replace the newer surface, active observation or record link', async () => {
  const old = deferred(), current = deferred();
  const h = harness(async url => { await (url.startsWith('seoul/') ? old.promise : current.promise); return ordinaryPacket(url); });
  const first = h.context.loadRegion('seoul'), next = h.context.loadRegion('busan');
  current.resolve(); await next;
  const sculpture = h.context.sculpture, count = h.resources.length, player = h.context.player;
  assert.equal(h.context.currentRegion, 'busan');
  assert.equal(h.$('gallery-records').href, './records.html?region=busan');
  old.resolve(); await first;
  assert.equal(h.context.sculpture, sculpture);
  assert.equal(h.context.player, player);
  assert.equal(h.context.currentRegion, 'busan');
  assert.equal(h.resources.length, count, 'A stale packet result cannot allocate a second GPU surface');
  assert.equal(h.context.scene.children.length, 1);
});

test('invalid new observations retain the existing surface, playback and usable controls', async () => {
  const h = harness(async url => url === 'busan/2016' ? { z: new Float32Array([NaN]) } : ordinaryPacket(url));
  await h.context.loadRegion('seoul');
  advance(h, 0, 2000);
  const original = h.context.sculpture, player = h.context.player, previous = positions(h), count = h.resources.length;
  await h.context.loadRegion('busan');
  assert.equal(h.context.sculpture, original);
  assert.equal(h.context.player, player);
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
  advance(h, 0, 3400);
  h.$('gallery-replay').click();
  const paused = positions(h), elapsed = h.context.player.elapsed;
  h.$('gallery-speed').value = '.5'; h.$('gallery-speed').handlers.change();
  advance(h, 3500, 4500);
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

test('rendered light caps rise and peel independently while the observed body, pause and endpoints remain exact', async () => {
  const grid = { ...base, xy: new Float32Array([...base.xy, 5, 5]) };
  const h = harness(async url => url.endsWith('/static') ? grid : {
    z: new Float32Array([...frame(Number(url.split('/').at(-1))).z, NaN]),
  });
  await h.context.loadRegion('seoul');
  advance(h, 0, 4400);
  assert.equal(h.context.player.progress, .5);
  const { surface, sequence } = h.context, expected = sampleSurfaceMotion(sequence.motions[0], .5);
  const field = surface.body.geometry.attributes.lightField.array;
  assert.deepEqual(positions(h), Array.from(expected.positions));
  assert.ok(field[1] > 0); assert.equal(field[2], 0, 'Rising position does not emit a retreat signal');
  assert.ok(field[5] > 0); assert.equal(field[4], 0, 'Falling position does not emit a rise signal');
  assert.ok(Array.from(field.slice(6)).every(value => value === 0), 'Unchanged and unobserved positions have neither accent nor new memory');
  for (let i = 0; i < expected.z.length; i++) {
    assert.equal(field[i*3+1], Math.fround(expected.gain[i] * expected.activity));
    assert.equal(field[i*3+2], Math.fround(expected.loss[i] * expected.activity));
  }
  const skin = sampleLightSkin(sequence.motions[0], .5, expected);
  const growing = surface.skins.find(item => item.kind === 'gain').mesh;
  const peeling = surface.skins.find(item => item.kind === 'loss').mesh;
  assert.ok(growing.geometry.attributes.position.array[2] > expected.z[0], 'The gain cap genuinely rises above the observed body');
  assert.ok(peeling.geometry.attributes.position.array[5] > sequence.snapshots[0].z[1], 'The former loss surface lifts away from the descending observed body');
  const midLossVisibility = peeling.geometry.attributes.lightField.array[4];
  const midLossHeight = peeling.geometry.attributes.position.array[5];
  assert.ok(midLossVisibility > 0);
  for (const { mesh, kind } of surface.skins) {
    assert.equal(mesh.visible, true);
    const p = mesh.geometry.attributes.position.array, f = mesh.geometry.attributes.lightField.array;
    assert.deepEqual(Array.from(p), Array.from(skin[`${kind}Positions`]));
    assert.deepEqual(Array.from(f), Array.from(skin[`${kind}Field`]));
    for (let i = 0; i < expected.z.length; i++) {
      assert.equal(p[i*3], expected.positions[i*3]); assert.equal(p[i*3+1], expected.positions[i*3+1]);
      if (!expected[kind][i]) assert.deepEqual(Array.from(f.slice(i*3,i*3+3)), [0,0,0],
        'An inactive or missing vertex cannot be visible in either optical skin');
    }
  }
  assert.equal(surface.curtain.mesh.visible, true);
  const sidePositions = surface.curtain.mesh.geometry.attributes.position.array;
  const sideFields = surface.curtain.mesh.geometry.attributes.lightField.array;
  for (let n = 0; n < surface.curtain.mapping.length; n++) {
    const [i, top] = surface.curtain.mapping[n];
    assert.ok(i < 4, 'The unobserved vertex cannot acquire a connecting curtain');
    const expectedPosition = top ? skin.gainPositions : expected.positions;
    assert.deepEqual(Array.from(sidePositions.slice(n*3,n*3+3)), Array.from(expectedPosition.slice(i*3,i*3+3)));
    if (!expected.gain[i]) assert.equal(sideFields[n*3+1], 0);
  }
  const capture = () => [surface.body, ...surface.skins.map(item => item.mesh), surface.curtain.mesh].map(mesh => ({
    position: Array.from(mesh.geometry.attributes.position.array),
    light: Array.from(mesh.geometry.attributes.lightField.array), visible: mesh.visible,
  }));
  h.$('gallery-replay').click();
  const paused = capture();
  h.$('gallery-speed').value = '.5'; h.$('gallery-speed').handlers.change();
  advance(h, 4500, 8000);
  assert.deepEqual(capture(), paused, 'Pause preserves every body, optical skin and curtain position, field and visibility');
  h.$('gallery-speed').value = '1'; h.$('gallery-speed').handlers.change();
  h.$('gallery-replay').click(); h.renderer.loop(20000);
  assert.deepEqual(capture(), paused);
  advance(h, 20100, 22400);
  assert.equal(h.context.player.progress, .9);
  assert.ok(peeling.geometry.attributes.position.array[5] > midLossHeight, 'The old skin continues to separate before it vanishes');
  assert.ok(peeling.geometry.attributes.lightField.array[4] < midLossVisibility, 'The raised old skin erodes instead of collapsing back into the surface');
  advance(h, 22500, 23000);
  assert.equal(h.context.player.index, 1); assert.equal(h.context.player.phase, 'hold');
  assert.deepEqual(positions(h), Array.from(sequence.snapshots[1].positions));
  for (let i = 0; i < expected.z.length; i++) {
    assert.equal(field[i*3+1], 0); assert.equal(field[i*3+2], 0);
    assert.equal(field[i*3], sequence.snapshots[1].retained[i]);
  }
  assert.ok(surface.skins.every(({ mesh }) => !mesh.visible));
  assert.equal(surface.curtain.mesh.visible, false);
});

test('a hidden tab does not consume observation time or jump when it becomes visible', async () => {
  const h = harness(); await h.context.loadRegion('seoul'); advance(h, 0, 2200);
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
  const h = harness(); await h.context.loadRegion('seoul'); advance(h, 0, 3000);
  assert.equal(h.context.player.phase, 'transition');
  h.reduced.matches = true; h.reduced.handlers.change();
  assert.equal(h.context.player.playing, false);
  assert.equal(h.$('gallery-replay').textContent, '다음 관측');
  assert.deepEqual(positions(h), Array.from(h.context.sequence.snapshots[0].positions));
  h.$('gallery-replay').click();
  assert.equal(h.context.player.index, 1);
  const exact = Array.from(h.context.sequence.snapshots[1].positions);
  assert.deepEqual(positions(h), exact);
  advance(h, 3100, 3500);
  h.$('gallery-fold').click(); h.renderer.loop(3600);
  assert.deepEqual(positions(h), exact, 'Hiding a trace never changes the observed surface');
  assert.equal(h.context.traceUniform.value, 0);
  assert.equal(h.$('gallery-fold').attrs['aria-pressed'], 'false');
  h.$('gallery-fold').click(); h.renderer.loop(3700);
  assert.equal(h.context.traceUniform.value, 1);
  assert.equal(h.context.player.index, 1);
  assert.match(h.$('gallery-status').textContent, /동작 줄이기/);
  h.$('gallery-replay').click();
  assert.equal(h.context.player.index, 2);
  assert.equal(h.$('gallery-replay').textContent, '처음 관측');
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
  const visible = h.context.surface, optical = new Set([...visible.skins.map(item => item.mesh), visible.curtain.mesh]);
  const plinth = visible.group.children.find(child => child !== visible.body && !optical.has(child));
  assert.ok(plinth, 'The supplied non-observation foundation is rendered separately from the measured body');
  assert.deepEqual(Array.from(visible.body.geometry.attributes.position.array).filter((_, i) => i % 3 === 2), Array.from(frame().z));
  assert.deepEqual(Array.from(plinth.geometry.attributes.position.array), original);
  assert.ok(Math.abs(visible.group.position.x) < 1e-12);
  assert.equal(visible.group.position.y, -1, 'Framing includes the wider foundation, rather than only the observed grid');
  const minBaseZ = Math.min(...original.filter((_, i) => i % 3 === 2)) * plinth.scale.z;
  assert.equal(h.context.home.center.z, (minBaseZ + 2) / 2 + visible.group.position.z);
  advance(h, 0, 3400);
  assert.deepEqual(Array.from(plinth.geometry.attributes.position.array), original, 'Light motion cannot deform the foundation');
  assert.deepEqual(Array.from(foundation.base_positions), original, 'Source geometry remains unchanged');
  await h.context.loadRegion('busan');
  assert.equal(plinth.geometry.disposed, true);
  assert.equal(plinth.material.disposed, true);
  for (const mesh of optical) {
    assert.equal(mesh.geometry.disposed, true, 'Replacing a region disposes every optical skin and its curtain');
    assert.equal(mesh.material.disposed, true);
  }
  assert.equal(h.context.scene.children.length, 1);
});
