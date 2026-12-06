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

function harness() {
  const base = { xy: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]), faces: new Uint32Array([0, 1, 2, 3]) };
  const frame = values => ({ z: new Float32Array(values.map(value => 2.8 * Math.log1p(value) / Math.log(101))) });
  const model = createBaselineSequence(createSurfaceSequence(base, [frame([20, 20, 20, 20]), frame([30, 35, 15, 18])]));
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
  const context = vm.createContext({ baselineHeightScale, traceUniform: { value: 0 }, vertexData: '', attachedTraceShader: '',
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
