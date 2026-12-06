import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createSurfaceSequence } from '../dist/gallery-surface.mjs';
import { createBaselineSequence, sampleBaselineMotion } from '../dist/gallery-baseline.mjs';
import { prepareDistrictBoundaries, updateDistrictBoundaries } from '../dist/gallery-boundaries.mjs';

const source = readFileSync(new URL('../dist/change-study.js', import.meta.url), 'utf8');
function actualFunction(name) {
  const start = source.search(new RegExp(`^function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `${name} exists`);
  const next = source.slice(start + 1).search(/^(?:async )?function |^const renderer=/m);
  assert.ok(next >= 0); return source.slice(start, start + 1 + next);
}
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);

function harness(fixture = null) {
  const base = fixture?.base ?? { xy: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]), faces: new Uint32Array([0, 1, 2, 3]) };
  const frame = values => ({ z: new Float32Array(values.map(value => 2.8 * Math.log1p(value) / Math.log(101))) });
  const model = createBaselineSequence(createSurfaceSequence(base, fixture?.frames ?? [frame([20, 20, 20, 20]), frame([30, 35, 15, 18])]));
  const interaction = { coordinates: { system: 'original_relief_world_xy' }, districts: [{ id: 'a', name: '구역',
    polygons: [{ outer: [[.1, .2], [.9, .2], [.9, .8], [.1, .8], [.1, .2]], holes: [] }] }] };
  class Geometry {
    constructor() { this.attributes = {}; }
    setPositions(array) {
      // Installed LineSegmentsGeometry shares Float32 input as its interleaved
      // GPU array. This fixture preserves that contract to expose caller copies.
      const data = { array, needsUpdate: false, setUsage() { return this; } };
      this.attributes.instanceStart = { data }; return this;
    }
    dispose() { this.disposed = true; }
  }
  class Material { constructor(options) { Object.assign(this, options); } dispose() { this.disposed = true; } }
  class Line { constructor(geometry, material) { Object.assign(this, { geometry, material }); } }
  const nodes = new Map(), $ = id => { if (!nodes.has(id)) nodes.set(id, {}); return nodes.get(id); };
  const group = { children: [], add(line) { this.children.push(line); }, remove(line) { this.children = this.children.filter(item => item !== line); } };
  const initial = model.snapshots[0], geometry = { attributes: {
    position: { array: initial.positions.slice() }, materialHeight: { array: initial.z.slice() }, changeField: { array: new Float32Array(model.count * 2) },
  }, index: { array: initial.indices }, setIndex(index) { this.index = index; }, computeVertexNormals() {} };
  const context = vm.createContext({
    $, Float32Array, group, base, model, interaction, body: { geometry }, prepared: null, indexRef: null, boundaries: [],
    progress: 0, decreasePin: null, names: { seoul: '서울' }, region: { id: 'seoul' },
    renderer: { domElement: { dataset: {}, setAttribute() {} } },
    prepareDistrictBoundaries, updateDistrictBoundaries,
    dispose(line) { line.geometry.dispose(); line.material.dispose(); },
    LineSegmentsGeometry: Geometry, LineMaterial: Material, LineSegments2: Line,
    THREE: { DynamicDrawUsage: 'dynamic', BufferAttribute: class { constructor(array, itemSize) { Object.assign(this, { array, itemSize }); } } },
  });
  vm.runInContext(['line', 'refreshBoundary', 'draw'].map(actualFunction).join('\n'), context);
  return { context, model, group };
}

test('the study line helper shares an existing Float32 position buffer instead of copying it', () => {
  const h = harness(), positions = new Float32Array([0, 0, 0, 1, 1, 0]);
  const line = h.context.line(positions, 0xffffff);
  assert.equal(line.geometry.attributes.instanceStart.data.array, positions);
  positions[2] = 2; assert.equal(line.geometry.attributes.instanceStart.data.array[2], 2);
  const plain = [0, 0, 0, 1, 1, 1], converted = h.context.line(plain, 0xffffff);
  assert.ok(converted.geometry.attributes.instanceStart.data.array instanceof Float32Array);
  assert.deepEqual([...converted.geometry.attributes.instanceStart.data.array], plain);
});

test('actual study draw updates the visible boundary heights during motion and after endpoint index replacement', () => {
  const h = harness(), motion = h.model.motions[0];
  h.context.draw(sampleBaselineMotion(motion, 0));
  const before = h.context.boundaries[0].line, prepared = h.context.prepared.districts[0];
  assert.equal(before.geometry.attributes.instanceStart.data.array, prepared.positions);
  const initial = prepared.positions.slice();
  const mid = sampleBaselineMotion(motion, .5); h.context.progress = .5; h.context.draw(mid);
  assert.equal(h.context.boundaries[0].line, before, 'Same topology reuses the visible stroke');
  const rendered = before.geometry.attributes.instanceStart.data.array;
  assert.ok(rendered.some((value, i) => i % 3 === 2 && Math.abs(value - initial[i]) > .1));
  for (let i = 0; i < rendered.length; i += 3) {
    const expected = [0, 1, 2].reduce((sum, j) => sum + prepared.weights[i + j] * mid.positions[prepared.vertexIndices[i + j] * 3 + 2], 0) + .04;
    near(rendered[i + 2], expected); assert.equal(rendered[i], initial[i]); assert.equal(rendered[i + 1], initial[i + 1]);
  }
  assert.equal(before.geometry.attributes.instanceStart.data.needsUpdate, true);
  h.context.progress = 1; h.context.draw(sampleBaselineMotion(motion, 1));
  assert.equal(before.geometry.disposed, true); assert.equal(before.material.disposed, true);
  assert.equal(h.context.boundaries[0].line.geometry.attributes.instanceStart.data.array, h.context.prepared.districts[0].positions);
});

test('the compiled study shader derives color from signed surface height on mixed-sign triangles', () => {
  const baselineHeightScale = { value: 1.6 / Math.asinh(10) };
  const context = vm.createContext({ baselineHeightScale, inspectionUniform: { value: 0 }, traceUniform: { value: 0 }, vertexData: '', attachedTraceShader: '',
    THREE: { MeshStandardMaterial: class { constructor(options) { Object.assign(this, options); } }, Color: class {}, DoubleSide: 2 } });
  vm.runInContext(actualFunction('surfaceMaterial'), context);
  const material = context.surfaceMaterial(), shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: [
    '#include <color_fragment>', '#include <roughnessmap_fragment>', '#include <emissivemap_fragment>', '#include <colorspace_fragment>',
  ].join('\n') };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uBaselineScale, baselineHeightScale);
  const q = shader.fragmentShader.match(/float q\s*=\s*([^;]+);/), delta = shader.fragmentShader.match(/float deltaRadiance\s*=\s*([^;]+);/);
  assert.ok(q && delta, 'Compiled shader exposes the actual height-to-color mapping');
  // Evaluate the real scalar GLSL expressions with their JavaScript equivalents;
  // no separate restatement of the color formula can silently pass this test.
  const expression = `const q = ${q[1]}; return ${delta[1].replace(/\bexp\(/g, 'Math.exp(')};`;
  const colorValue = new Function('vRelief', 'uBaselineScale', expression);
  for (const values of [[100, -10, -10], [-100, 10, 10], [0, 0, 0]]) {
    const z = values.reduce((sum, value) => sum + baselineHeightScale.value * Math.asinh(value), 0) / 3;
    const color = colorValue({ z }, baselineHeightScale.value);
    assert.equal(Math.sign(color), Math.sign(z));
    if (values[0] !== 0) assert.notEqual(Math.sign(z), Math.sign(values.reduce((a, b) => a + b) / 3), 'Fixture exposes the old independent interpolation mismatch');
  }
  for (const value of [-100, -10, -.5, 0, .5, 10, 100]) {
    near(colorValue({ z: baselineHeightScale.value * Math.asinh(value) }, baselineHeightScale.value), value, 1e-10);
  }
});

function datumIn(context, geometry) {
  Object.assign(context.THREE, {
    ShaderMaterial: class { constructor(options) { Object.assign(this, options); } },
    Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material }); } },
    DoubleSide: 2,
  });
  vm.runInContext(actualFunction('createDatumSurface'), context);
  return context.createDatumSurface(geometry);
}

test('the actual datum shares live relief positions and replacement topology without filling an unobserved hole', () => {
  const xy = [-2, -2, 2, -2, 2, 2, -2, 2, -1, -1, 1, -1, 1, 1, -1, 1, 0, 0];
  const faces = [0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6, 3, 0, 4, 7];
  const base = { xy: new Float64Array(xy), faces: new Uint32Array(faces) };
  const triangles = (alternate) => new Uint32Array(Array.from({ length: 4 }, (_, i) => {
    const [a, b, c, d] = faces.slice(i * 4, i * 4 + 4);
    return alternate ? [a, b, d, b, c, d] : [a, b, c, a, c, d];
  }).flat());
  const frame = (values, alternate) => ({
    z: new Float32Array([...values.map(value => 2.8 * Math.log1p(value) / Math.log(101)), NaN]), triangles: triangles(alternate),
  });
  const fixture = { base, frames: [frame(Array(8).fill(20), false), frame([30, 35, 15, 18, 21, 12, 30, 15], true)] };
  const original = structuredClone(fixture), h = harness(fixture), modelBefore = structuredClone(h.model);
  const geometry = h.context.body.geometry, position = geometry.attributes.position.array;
  geometry.drawRange = { start: 0, count: 24 };
  const datum = datumIn(h.context, geometry);
  assert.equal(datum.geometry, geometry);
  assert.equal(datum.geometry.attributes.position.array, position);
  assert.equal(datum.geometry.drawRange, geometry.drawRange);
  assert.equal(datum.material.transparent, true); assert.equal(datum.material.depthWrite, false);
  assert.equal(datum.material.depthTest, true); assert.equal(datum.material.side, 2);
  assert.equal(datum.material.toneMapped, false);
  assert.equal(datum.frustumCulled, false);
  for (const t of [0, .4, 1]) {
    const value = sampleBaselineMotion(h.model.motions[0], t);
    h.context.progress = t; h.context.draw(value);
    assert.equal(datum.geometry.attributes.position.array, position);
    assert.deepEqual(datum.geometry.attributes.position.array, value.positions);
    assert.equal(datum.geometry.index.array, value.indices);
    assert.equal(value.observed[8], 0); assert.ok(!datum.geometry.index.array.includes(8));
    let area = 0;
    for (let i = 0; i < value.indices.length; i += 3) {
      const [a, b, c] = value.indices.slice(i, i + 3);
      area += Math.abs((xy[b * 2] - xy[a * 2]) * (xy[c * 2 + 1] - xy[a * 2 + 1]) -
        (xy[b * 2 + 1] - xy[a * 2 + 1]) * (xy[c * 2] - xy[a * 2])) / 2;
    }
    assert.equal(area, 12, 'Projected geometry retains the 4-unit central hole in the 16-unit outline');
  }
  assert.notDeepEqual([...h.model.snapshots[0].indices], [...h.model.snapshots[1].indices], 'Fixture changes the actual quad diagonals');
  assert.deepEqual(fixture, original); assert.deepEqual(h.model, modelBefore);
  assert.match(datum.material.vertexShader, /vSignedHeight\s*=\s*position\.z/);
  assert.match(datum.material.vertexShader, /vec4\(position\.xy,\s*0\.0,\s*1\.0\)/);
});

test('the actual datum fragment uses geometric zero, leaving initial and positive surfaces clear while retaining sparse negative marks', () => {
  const h = harness(), datum = datumIn(h.context, h.context.body.geometry);
  const fragment = datum.material.fragmentShader;
  // Evaluate the actual scalar fragment expressions; derivatives are supplied
  // as a stable pixel footprint. This does not claim to execute GPU rasterization.
  const body = fragment.match(/void main\(\)\s*\{([\s\S]*)\}/)?.[1];
  assert.ok(body);
  const executable = body.replace(/\/\/[^\n]*/g, '').replace(/\bfloat\s+/g, 'let ')
    .replace(/\bdiscard\s*;/g, 'return null;').replace(/gl_FragColor\s*=\s*vec4\(([^;]+)\);/, 'return [$1];');
  const evaluate = new Function('vDatumXY', 'vSignedHeight', 'fwidth', 'max', 'abs', 'fract', 'smoothstep', 'step', executable);
  const smoothstep = (a, b, value) => { const t = Math.max(0, Math.min(1, (value - a) / (b - a))); return t * t * (3 - 2 * t); };
  const pixel = (x, y, z) => evaluate({ x, y }, z, () => .01, Math.max, Math.abs, value => value - Math.floor(value), smoothstep, (a, b) => b < a ? 0 : 1);
  for (const z of [-0, 0, 1e-9, .1, 1]) for (const [x, y] of [[0, 0], [.2, .2], [1, 3]]) assert.equal(pixel(x, y, z), null);
  let marked = 0, clear = 0;
  const neutralNegative = h.model.heightScale * Math.asinh(-.1);
  for (let x = 0; x < 100; x++) for (let y = 0; y < 100; y++) {
    const result = pixel(x / 20, y / 20, neutralNegative);
    if (result) { marked++; assert.ok(result[3] > 0 && result[3] < 1); } else clear++;
  }
  assert.ok(marked > 0, 'A negative change within the color-neutral band still lies below the geometric datum');
  assert.ok(clear > marked * 5, 'The guide remains sparse rather than an opaque cover over the depression');
  assert.ok(pixel(0, 0, -1e-9), 'The rim remains on the negative side of the exact zero crossing');
  const firstDiscard = fragment.search(/\bdiscard\s*;/);
  for (const match of fragment.matchAll(/\bfwidth\(/g)) assert.ok(match.index < firstDiscard, 'Derivatives precede divergent discard at the zero edge');
});

test('the actual group disposer releases shared relief/datum geometry and shared materials only once', () => {
  const statement = source.match(/^const dispose=([^\n]+);$/m);
  assert.ok(statement, 'Actual group disposer exists');
  const context = vm.createContext({});
  vm.runInContext(`globalThis.disposeActual = ${statement[1]};`, context);
  const resource = () => ({ count: 0, dispose() { this.count++; } });
  const sharedGeometry = resource(), otherGeometry = resource(), bodyMaterial = resource(), datumMaterial = resource();
  const nodes = [
    {}, { geometry: sharedGeometry, material: bodyMaterial }, { geometry: sharedGeometry, material: datumMaterial },
    { geometry: otherGeometry, material: [bodyMaterial, datumMaterial] },
  ];
  context.disposeActual({ traverse(callback) { for (const item of nodes) callback(item); } });
  for (const item of [sharedGeometry, otherGeometry, bodyMaterial, datumMaterial]) assert.equal(item.count, 1);
  assert.doesNotThrow(() => context.disposeActual(null));
});

test('inspection splits positive relief into a shared translucent pass while keeping zero and negative relief opaque', () => {
  const inspectionUniform = { value: 0 }, baselineHeightScale = { value: 1.6 / Math.asinh(10) };
  const context = vm.createContext({ inspectionUniform, baselineHeightScale, traceUniform: { value: 0 }, vertexData: '', attachedTraceShader: '',
    THREE: { MeshStandardMaterial: class { constructor(options) { Object.assign(this, options); } }, Color: class {}, DoubleSide: 2,
      Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material }); } } },
  });
  vm.runInContext(actualFunction('surfaceMaterial'), context);
  const passes = [false, true].map(ghost => {
    const material = context.surfaceMaterial(ghost), shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: [
      '#include <color_fragment>', '#include <roughnessmap_fragment>', '#include <emissivemap_fragment>', '#include <colorspace_fragment>',
    ].join('\n') };
    material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.uInspect, inspectionUniform); assert.equal(shader.uniforms.uBaselineScale, baselineHeightScale);
    const condition = shader.fragmentShader.match(/if\((uInspect[^)]+)\)discard;/)?.[1];
    assert.ok(condition);
    const discard = new Function('uInspect', 'vRelief', `return ${condition};`);
    for (const derivative of shader.fragmentShader.matchAll(/\bfwidth\(/g)) {
      assert.ok(derivative.index < shader.fragmentShader.search(/\bdiscard\s*;/), 'Inspection discard follows surface derivatives');
    }
    return { material, shader, visible: z => !discard(inspectionUniform.value, { z }) };
  });
  const [opaque, ghost] = passes;
  assert.equal(opaque.material.transparent, false); assert.equal(opaque.material.depthWrite, true);
  assert.equal(ghost.material.transparent, true); assert.equal(ghost.material.depthWrite, false);
  assert.notEqual(opaque.material.customProgramCacheKey(), ghost.material.customProgramCacheKey());
  const alpha = Number(ghost.shader.fragmentShader.match(/gl_FragColor\.a\s*=\s*([\d.]+);/)?.[1]);
  assert.ok(alpha > 0 && alpha < .2, 'Inspection retains a faint material silhouette');
  for (const z of [-2, -1e-9, 0, 1e-9, 2]) {
    inspectionUniform.value = 0; assert.equal(opaque.visible(z), true); assert.equal(ghost.visible(z), false);
    inspectionUniform.value = 1; assert.equal(opaque.visible(z), z <= 0); assert.equal(ghost.visible(z), z > 0);
    inspectionUniform.value = 0; assert.equal(opaque.visible(z), true); assert.equal(ghost.visible(z), false);
  }
  const constructGhost = source.match(/^\s*const ghost=new THREE\.Mesh\(geometry,surfaceMaterial\(true\)\);[^\n]+/m)?.[0];
  assert.ok(constructGhost, 'Actual load constructs the inspection pass from the relief geometry');
  const geometry = { attributes: { position: { array: new Float32Array([1, 2, -3]) } }, index: { array: new Uint32Array([0]) } };
  const children = []; context.geometry = geometry; context.group = { add(item) { children.push(item); } };
  vm.runInContext(constructGhost, context);
  assert.equal(children[0].geometry, geometry);
  geometry.attributes.position.array[2] = -4; geometry.index = { array: new Uint32Array([1, 2, 3]) };
  assert.equal(children[0].geometry.attributes.position.array[2], -4); assert.equal(children[0].geometry.index, geometry.index);
});
