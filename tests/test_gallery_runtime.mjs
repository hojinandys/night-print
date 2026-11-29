import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../dist/gallery.js', import.meta.url), 'utf8');
function fn(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0);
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
  constructor() { this.handlers = {}; this.dataset = {}; this.attrs = {}; this.disabled = false; this.textContent = ''; }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(type, handler) { this.handlers[type] = handler; }
  click() { return this.handlers.click?.(); }
}
class Group {
  constructor() { this.children = []; this.position = { x: 0, y: 0, z: 0 }; this.userData = {}; }
  add(...items) { for (const item of items) { item.parent?.remove(item); this.children.push(item); item.parent = this; } }
  remove(item) { this.children = this.children.filter(child => child !== item); item.parent = null; }
  clear() { for (const item of [...this.children]) this.remove(item); }
  traverse(visit) { visit(this); for (const child of this.children) child.traverse ? child.traverse(visit) : visit(child); }
}
const frame = () => ({ positions: new Float32Array([0, 0, 1, 1, 0, 1, 1, 1, 1]), indices: new Uint32Array([0, 1, 2, 2, 1, 0]), edges: new Float32Array([0, 0, 1, 1, 0, 1]) });
function harness(packetOverride) {
  const nodes = new Map(), resources = [], errors = [];
  const $ = id => { if (!nodes.has(id)) nodes.set(id, new Node()); return nodes.get(id); };
  class Geometry {
    constructor() { this.attributes = {}; this.disposed = false; this.draw = [0, Infinity]; resources.push(this); }
    setAttribute(key, value) { this.attributes[key] = value; return this; }
    setIndex(value) { this.index = value; return this; }
    computeVertexNormals() {} computeBoundingSphere() {}
    setDrawRange(start, count) { this.draw = [start, count]; }
    dispose() { this.disposed = true; }
  }
  class Material {
    constructor(options) { Object.assign(this, options); this.disposed = false; resources.push(this); }
    dispose() { this.disposed = true; }
  }
  class Mesh extends Group { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
  const manifest = { regions: ['seoul', 'busan', 'jeju'].map(id => ({ id, webgl: { frames: { absolute: [2015, 2016, 2017].map(year => ({ year, url: `${id}/${year}` })) } } })) };
  const regionButtons = manifest.regions.map(region => { const button = new Node(); button.dataset.galleryRegion = region.id; return button; });
  const actions = ['gallery-replay', 'gallery-fold', 'gallery-reset'].map($);
  const reduced = { matches: false, handlers: {}, addEventListener(name, handler) { this.handlers[name] = handler; } };
  const renderer = { domElement: new Node(), setAnimationLoop(callback) { this.loop = callback; }, render() {} };
  const context = vm.createContext({
    $, status: $('gallery-status'), manifest, regionButtons, actions, reduced, renderer, canvas: renderer.domElement,
    names: { seoul: '서울', busan: '부산', jeju: '제주' },
    sculpture: null, layers: [], currentRegion: undefined, generation: 0, folded: false, foldMotion: null, replay: null,
    contextLost: false, dirty: false, clock: 0, previousTime: null, gapOpen: .82, gapClosed: .085,
    smooth: t => t * t * (3 - 2 * t), document: { hidden: false },
    home: null, scene: new Group(), camera: {}, controls: { enableDamping: true, update() {} },
    resetView() {}, console: { error(...args) { errors.push(args); } },
    packet: packetOverride || (async () => frame()), buildContourRibbons: value => value.invalid ? null : value,
    THREE: {
      Group, BufferGeometry: Geometry, BufferAttribute: class { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; } },
      Mesh, LineSegments: Mesh, MeshStandardMaterial: Material, LineBasicMaterial: Material,
      Color: class { constructor(...values) { this.values = values; } }, DoubleSide: 2,
      Vector3: class { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } }, Sphere: class {},
      Box3: class {
        constructor() { this.min = { z: 0 }; }
        setFromObject() { return this; }
        getCenter(v) { Object.assign(v, { x: 1, y: 1, z: 1 }); return v; }
        getBoundingSphere() { return { center: { x: 0, y: 0, z: 2 }, radius: 3 }; }
      },
      MathUtils: { lerp: (from, to, amount) => from + (to - from) * amount },
    },
  });
  vm.runInContext(['dispose', 'geometry', 'applyGap', 'finishReveal', 'loadRegion'].map(fn).join('\n'), context);
  const clickStart = source.indexOf("$('gallery-reset').addEventListener");
  const clickEnd = source.indexOf('regionButtons.forEach(button => button.addEventListener', clickStart);
  vm.runInContext(source.slice(clickStart, clickEnd), context);
  const lostStart = source.indexOf("  canvas.addEventListener('webglcontextlost'");
  const reducedStart = source.indexOf("  reduced.addEventListener('change'", lostStart);
  const loopStart = source.indexOf('  renderer.setAnimationLoop(time => {', reducedStart);
  assert.ok(lostStart >= 0 && reducedStart > lostStart && loopStart > reducedStart);
  vm.runInContext(source.slice(lostStart, loopStart), context);
  const loopEnd = source.indexOf('\n  });\n}', loopStart);
  assert.ok(loopEnd > loopStart);
  vm.runInContext(source.slice(loopStart, loopEnd + '\n  });'.length), context);
  return { context, $, resources, errors, renderer, reduced, regionButtons, actions };
}

test('a late old region cannot replace the newer sculpture, label or records destination', async () => {
  const old = deferred(), current = deferred();
  const h = harness(url => url.startsWith('seoul/') ? old.promise : current.promise);
  const first = h.context.loadRegion('seoul'), next = h.context.loadRegion('busan');
  current.resolve(frame()); await next;
  const sculpture = h.context.sculpture, count = h.resources.length;
  assert.equal(h.context.currentRegion, 'busan');
  assert.equal(h.$('gallery-records').href, './records.html?region=busan');
  old.resolve(frame()); await first;
  assert.equal(h.context.sculpture, sculpture);
  assert.equal(h.context.currentRegion, 'busan');
  assert.equal(h.resources.length, count, 'A stale request cannot allocate a second sculpture');
  assert.equal(h.context.scene.children.length, 1);
});

test('a partly built invalid region is disposed while the previous sculpture remains usable', async () => {
  const h = harness(async url => url === 'busan/2016' ? { invalid: true } : frame());
  await h.context.loadRegion('seoul');
  const original = h.context.sculpture, oldResources = [...h.resources], count = h.resources.length;
  await h.context.loadRegion('busan');
  assert.equal(h.context.sculpture, original);
  assert.equal(h.context.currentRegion, 'seoul');
  assert.ok(oldResources.every(resource => !resource.disposed));
  assert.ok(h.resources.length > count, 'Exercise failure after the first candidate layer was allocated');
  assert.ok(h.resources.slice(count).every(resource => resource.disposed), 'Candidate GPU resources must not leak on a later invalid layer');
  assert.equal(h.context.scene.children.length, 1);
  assert.ok(h.actions.every(button => !button.disabled));
  assert.match(h.$('gallery-status').textContent, /불러오지 못했습니다/);
});

test('context loss cancels an outstanding region load and cannot re-enable dead rendering controls', async () => {
  const pending = deferred(), h = harness(() => pending.promise);
  const loading = h.context.loadRegion('seoul');
  let prevented = false;
  h.renderer.domElement.handlers.webglcontextlost({ preventDefault() { prevented = true; } });
  pending.resolve(frame()); await loading;
  assert.equal(prevented, true);
  assert.equal(h.context.sculpture, null);
  assert.equal(h.resources.length, 0);
  assert.equal(h.renderer.loop, null);
  assert.ok([...h.actions, ...h.regionButtons].every(button => button.disabled));
  const generation = h.context.generation;
  await h.context.loadRegion('busan');
  assert.equal(h.context.generation, generation);
  assert.equal(h.context.sculpture, null);
});

test('pause preserves the partial inscription and resume continues from the same playback time', async () => {
  const h = harness(); await h.context.loadRegion('seoul');
  h.$('gallery-replay').click(); h.renderer.loop(0);
  h.context.clock = 1300; h.renderer.loop(100);
  h.$('gallery-replay').click();
  const elapsed = h.context.replay.elapsed;
  const draws = h.context.layers.map(layer => [...layer.mesh.geometry.draw]);
  h.renderer.loop(200); h.renderer.loop(300);
  assert.deepEqual(h.context.layers.map(layer => [...layer.mesh.geometry.draw]), draws);
  assert.equal(h.context.replay.playing, false);
  h.$('gallery-replay').click();
  assert.equal(h.context.clock - h.context.replay.start, elapsed);
  h.renderer.loop(400);
  assert.equal(h.context.clock - h.context.replay.start, elapsed + 100);
  assert.equal(h.context.replay.playing, true);
});

test('folding changes rigid layer placement only and reduced motion completes reveal without hiding observations', async () => {
  const data = frame(), original = JSON.stringify({ positions: [...data.positions], indices: [...data.indices], edges: [...data.edges] });
  const h = harness(async () => data); await h.context.loadRegion('seoul');
  const layers = [...h.context.layers], center = h.context.sculpture.position.z + (layers.length - 1) * h.context.gapOpen / 2;
  h.context.applyGap(h.context.gapClosed);
  assert.equal(h.context.sculpture.position.z + (layers.length - 1) * h.context.gapClosed / 2, center);
  assert.equal(JSON.stringify({ positions: [...data.positions], indices: [...data.indices], edges: [...data.edges] }), original);
  h.$('gallery-replay').click(); h.renderer.loop(0);
  h.context.foldMotion = { from: h.context.gapOpen, to: h.context.gapClosed, start: 0 };
  h.reduced.matches = true; h.reduced.handlers.change();
  assert.equal(h.context.replay, null);
  assert.equal(h.context.foldMotion, null);
  for (const layer of layers) {
    assert.equal(layer.mesh.geometry.draw[1], layer.indexCount);
    assert.equal(layer.edge.geometry.draw[1], layer.edgeCount);
  }
  h.$('gallery-replay').click();
  assert.equal(h.context.replay, null, 'Reduced motion must not start a hidden animation');
  assert.match(h.$('gallery-status').textContent, /동작 줄이기/);
  assert.equal(JSON.stringify({ positions: [...data.positions], indices: [...data.indices], edges: [...data.edges] }), original);
});
