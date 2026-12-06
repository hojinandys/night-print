import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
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

function studySettings() {
  const declarations = source.match(/^const studyHeightAtTen=[\s\S]+?(?=^const decreaseTexture=)/m)?.[0]; assert.ok(declarations);
  const context = vm.createContext({});
  vm.runInContext(`${declarations}\nglobalThis.settings={studyHeightAtTen,studyElevation,baselineHeightScale,reliefRatio};`, context);
  return context.settings;
}

function harness(fixture = null) {
  const base = fixture?.base ?? { xy: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]), faces: new Uint32Array([0, 1, 2, 3]) };
  const frame = values => ({ z: new Float32Array(values.map(value => 2.8 * Math.log1p(value) / Math.log(101))) });
  const settings = studySettings();
  const model = createBaselineSequence(createSurfaceSequence(base, fixture?.frames ?? [frame([20, 20, 20, 20]), frame([30, 35, 15, 18])]), { heightScale: settings.baselineHeightScale.value });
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
    progress: 0, decreasePin: null, reliefRatio: settings.reliefRatio, names: { seoul: '서울' }, region: { id: 'seoul' },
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
  const baselineHeightScale = studySettings().baselineHeightScale;
  const context = vm.createContext({ baselineHeightScale, decreaseTexture: { value: {} }, decreaseDepth: { value: {} }, decreaseSize: { value: { x: 800, y: 600 } }, featherPixels: { value: 12 }, cameraRange: { value: { x: .1, y: 180 } }, traceUniform: { value: 0 }, vertexData: '', attachedTraceShader: '',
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
  vm.runInContext(actualFunction('createDecreaseMask'), h.context);
  const mask = h.context.createDecreaseMask(geometry);
  assert.equal(datum.geometry, geometry);
  assert.equal(mask.geometry, geometry);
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
    assert.equal(mask.geometry.attributes.position.array, position);
    assert.equal(mask.geometry.index.array, value.indices);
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

test('only positive fragments in front of observed negative relief enter the shared translucent pass', () => {
  const baselineHeightScale = { value: 1.6 / Math.asinh(10) };
  const decreaseTexture = { value: {} }, decreaseDepth = { value: {} }, decreaseSize = { value: { x: 1600, y: 1200 } };
  const featherPixels = { value: 12 }, cameraRange = { value: { x: .1, y: 180 } };
  const context = vm.createContext({ decreaseTexture, decreaseDepth, decreaseSize, featherPixels, cameraRange, baselineHeightScale, traceUniform: { value: 0 }, vertexData: '', attachedTraceShader: '',
    THREE: { MeshStandardMaterial: class { constructor(options) { Object.assign(this, options); } }, Color: class {}, DoubleSide: 2,
      Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material }); } } },
  });
  vm.runInContext(actualFunction('surfaceMaterial'), context);
  const passes = [false, true].map(ghost => {
    const material = context.surfaceMaterial(ghost), shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: [
      '#include <color_fragment>', '#include <roughnessmap_fragment>', '#include <emissivemap_fragment>', '#include <colorspace_fragment>',
    ].join('\n') };
    material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.uDecreaseTexture, decreaseTexture); assert.equal(shader.uniforms.uDecreaseDepth, decreaseDepth);
    assert.equal(shader.uniforms.uDecreaseSize, decreaseSize); assert.equal(shader.uniforms.uBaselineScale, baselineHeightScale);
    assert.equal(shader.uniforms.uFeatherPixels, featherPixels); assert.equal(shader.uniforms.uCameraRange, cameraRange);
    const distanceExpression = shader.fragmentShader.match(/float viewDistance\(float depth\)\{return ([^;]+);\}/)?.[1];
    const separationExpression = shader.fragmentShader.match(/float separation\s*=\s*([^;]+);/)?.[1];
    const overlap = shader.fragmentShader.match(/bool obscuresDecrease\s*=\s*([^;]+);/)?.[1];
    const condition = shader.fragmentShader.match(/if\((!?obscuresDecrease)\)discard;/)?.[1];
    assert.ok(overlap && condition && distanceExpression && separationExpression);
    const viewDistance = new Function('depth', 'uCameraRange', `return ${distanceExpression};`);
    for (const range of [{ x: .1, y: 180 }, { x: 1, y: 1000 }]) {
      near(viewDistance(0, range), range.x); near(viewDistance(1, range), range.y, 1e-8);
      for (const distance of [2, 5, 10, 100]) {
        const depth = range.y / (range.y - range.x) - range.y * range.x / ((range.y - range.x) * distance);
        near(viewDistance(depth, range), distance, 1e-8);
      }
    }
    const discard = new Function('vRelief', 'negativeCoverage', 'gl_FragCoord', 'negativeDepth', 'viewDistance', `const separation = ${separationExpression}; const obscuresDecrease = ${overlap}; return ${condition};`);
    for (const derivative of shader.fragmentShader.matchAll(/\bfwidth\(/g)) {
      assert.ok(derivative.index < shader.fragmentShader.search(/\bdiscard\s*;/), 'Overlap discard follows surface derivatives');
    }
    assert.match(shader.fragmentShader, /screenUV\s*=\s*gl_FragCoord\.xy\s*\/\s*uDecreaseSize/);
    assert.match(shader.fragmentShader, /negativeCoverage\s*=\s*texelFetch\(uDecreaseTexture,ivec2\(gl_FragCoord\.xy\),0\)\.a/);
    assert.match(shader.fragmentShader, /negativeDepth\s*=\s*texture2D\(uDecreaseDepth,screenUV\)\.r/);
    return { material, shader, visible: (z, coverage, front, behind) => !discard({ z }, coverage, { z: front }, behind, depth => viewDistance(depth, cameraRange.value)) };
  });
  const [opaque, ghost] = passes;
  assert.equal(opaque.material.transparent, false); assert.equal(opaque.material.depthWrite, true);
  assert.equal(ghost.material.transparent, true); assert.equal(ghost.material.depthWrite, false);
  assert.notEqual(opaque.material.customProgramCacheKey(), ghost.material.customProgramCacheKey());
  const alphaExpression = ghost.shader.fragmentShader.match(/gl_FragColor\.a\s*=\s*([^;]+);/)?.[1];
  const revealExpression = ghost.shader.fragmentShader.match(/float reveal\s*=\s*([^;]+);/)?.[1];
  const featherExpression = ghost.shader.fragmentShader.match(/float edgeFeather\s*=\s*([^;]+);/)?.[1];
  assert.ok(alphaExpression && revealExpression && featherExpression);
  const smoothstep = (a, b, value) => { const t = Math.max(0, Math.min(1, (value - a) / (b - a))); return t * t * (3 - 2 * t); };
  const opacity = new Function('support', 'negativeLevel', 'separation', 'smoothstep', `const edgeFeather = ${featherExpression}; const reveal = ${revealExpression}; return ${alphaExpression};`);
  const alpha = (support, level, distance) => opacity(support, level, distance, smoothstep);
  near(alpha(1, 1, 1), .28);
  for (const support of [0, .1, .5]) assert.equal(alpha(support, 1, 1), 1, 'Mask boundary retains opaque gold');
  assert.equal(alpha(1, 0, 1), 1, 'An infinitesimal decrease starts from opaque material');
  assert.equal(alpha(1, 1, 0), 1, 'Touching front/back surfaces start from opaque material');
  assert.ok(alpha(1, .001, 1) > .99999); assert.ok(alpha(1, 1, .0001) > .99999);
  for (let dimension = 0; dimension < 3; dimension++) {
    let previous = 1;
    for (let step = 0; step <= 1000; step++) {
      const values = [1, 1, 1]; values[dimension] = step / 1000;
      const value = alpha(...values);
      assert.ok(value >= .28 - 1e-12 && value <= 1);
      assert.ok(value <= previous + 1e-12 && previous - value < .005, 'Each input changes opacity continuously and monotonically');
      previous = value;
    }
  }
  assert.match(ghost.shader.fragmentShader, /negativeLevel\s*=\s*texelFetch\(uDecreaseTexture,ivec2\(gl_FragCoord\.xy\),0\)\.r/);
  const cases = [
    { z: 1, coverage: 0, distance: 5, obscures: false, name: 'unobserved hole has no coverage' },
    { z: 1, coverage: .5, distance: 5, obscures: false, name: 'coverage threshold is not expanded' },
    { z: 1, coverage: 1, distance: 5, obscures: true, name: 'positive relief in front of a real decrease' },
    { z: 1e-9, coverage: 1, distance: 5, obscures: true, name: 'geometric sign, not the color-neutral band' },
    { z: 1, coverage: 1, distance: 20, obscures: false, name: 'positive relief already behind the decrease' },
    { z: 1, coverage: 1, distance: 10, obscures: false, name: 'equal view distance' },
    { z: 1, coverage: 1, distance: 9.99995, obscures: false, name: 'within view-distance tolerance' },
    { z: 1, coverage: 1, distance: 9.9998, obscures: true, name: 'in front beyond view-distance tolerance' },
    { z: 0, coverage: 1, distance: 5, obscures: false, name: 'zero remains opaque' },
    { z: -1e-9, coverage: 1, distance: 5, obscures: false, name: 'small decrease remains opaque' },
    { z: -2, coverage: 1, distance: 5, obscures: false, name: 'large decrease remains opaque' },
  ];
  const range = cameraRange.value, depthOf = distance => range.y / (range.y - range.x) - range.y * range.x / ((range.y - range.x) * distance);
  for (const item of cases) {
    assert.equal(opaque.visible(item.z, item.coverage, depthOf(item.distance), depthOf(10)), !item.obscures, item.name);
    assert.equal(ghost.visible(item.z, item.coverage, depthOf(item.distance), depthOf(10)), item.obscures, item.name);
  }
  const constructGhost = source.match(/^\s*const ghost=new THREE\.Mesh\(geometry,surfaceMaterial\(true\)\);[^\n]+/m)?.[0];
  assert.ok(constructGhost, 'Actual load constructs the translucent pass from the relief geometry');
  const geometry = { attributes: { position: { array: new Float32Array([1, 2, -3]) } }, index: { array: new Uint32Array([0]) } };
  const children = []; context.geometry = geometry; context.group = { add(item) { children.push(item); } };
  vm.runInContext(constructGhost, context);
  assert.equal(children[0].geometry, geometry);
  geometry.attributes.position.array[2] = -4; geometry.index = { array: new Uint32Array([1, 2, 3]) };
  assert.equal(children[0].geometry.attributes.position.array[2], -4); assert.equal(children[0].geometry.index, geometry.index);
  assert.doesNotMatch(source, /inspectionUniform|study-inspect/);
});

test('the actual decrease mask keeps the signed surface depth and excludes all zero and positive fragments', () => {
  const h = harness(); datumIn(h.context, h.context.body.geometry);
  vm.runInContext(actualFunction('createDecreaseMask'), h.context);
  const mask = h.context.createDecreaseMask(h.context.body.geometry);
  assert.equal(mask.geometry, h.context.body.geometry); assert.equal(mask.matrixAutoUpdate, false);
  assert.equal(mask.frustumCulled, false); assert.equal(mask.material.depthWrite, true); assert.equal(mask.material.depthTest, true);
  assert.equal(mask.material.side, 2); assert.equal(mask.material.toneMapped, false);
  assert.equal(mask.material.uniforms.uReliefRatio, h.context.reliefRatio);
  assert.match(mask.material.vertexShader, /vSignedHeight\s*=\s*position\.z/);
  assert.match(mask.material.vertexShader, /vec4\(position,\s*1\.0\)/, 'Mask projects the actual relief, not its zero-plane footprint');
  const condition = mask.material.fragmentShader.match(/if\(([^)]+)\)discard;/)?.[1]; assert.ok(condition);
  const discard = new Function('vSignedHeight', `return ${condition};`);
  for (const z of [-2, -1e-9]) assert.equal(discard(z), false);
  for (const z of [-0, 0, 1e-9, 2]) assert.equal(discard(z), true);
  const levelExpression = mask.material.fragmentShader.match(/float level\s*=\s*([^;]+);/)?.[1]; assert.ok(levelExpression);
  const level = new Function('vSignedHeight', 'clamp', 'uReliefRatio', `return ${levelExpression};`), clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const ratio = h.context.reliefRatio.value;
  near(level(0, clamp, ratio), 0); near(level(-.225 * ratio, clamp, ratio), .5); near(level(-.45 * ratio, clamp, ratio), 1); near(level(-2, clamp, ratio), 1);
  assert.ok(level(-1e-9, clamp, ratio) < 1e-7, 'Tiny current decreases cannot create an immediate fully transparent cutout');
  assert.match(mask.material.fragmentShader, /gl_FragColor\s*=\s*vec4\(level,\s*0\.0,\s*0\.0,\s*1\.0\)/, 'Red holds current negative height while coverage remains exactly one');
});

test('only the revealed gold overlap gains a neutral reflection, with no blue foreground paint or alpha change', () => {
  const context = vm.createContext({ baselineHeightScale: {}, decreaseTexture: {}, decreaseDepth: {}, decreaseSize: {}, featherPixels: {}, cameraRange: {},
    traceUniform: {}, vertexData: '', attachedTraceShader: '', THREE: { MeshStandardMaterial: class { constructor(options) { Object.assign(this, options); } }, Color: class {}, DoubleSide: 2 },
  });
  vm.runInContext(actualFunction('surfaceMaterial'), context);
  const shaders = [false, true].map(ghost => {
    const material = context.surfaceMaterial(ghost);
    assert.equal(material.metalness, .62); assert.equal(material.roughness, .40); assert.equal(material.envMapIntensity, .06);
    const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <emissivemap_fragment>\n#include <colorspace_fragment>' };
    material.onBeforeCompile(shader); return shader;
  });
  const [opaque, ghost] = shaders;
  assert.doesNotMatch(opaque.fragmentShader, /veilLuma|neutralVeil/);
  assert.match(opaque.fragmentShader, /gl_FragColor\.rgb = encodedColor \/ max\(1\.,peakChannel\)/);
  assert.equal(opaque.vertexShader, ghost.vertexShader, 'The veil never changes vertex positions or their data mapping');
  const lumaExpression = ghost.fragmentShader.match(/float veilLuma\s*=\s*([^;]+);/)?.[1];
  const neutralExpression = ghost.fragmentShader.match(/vec3 neutralVeil\s*=\s*([^;]+);/)?.[1];
  const colorExpression = ghost.fragmentShader.match(/gl_FragColor\.rgb\s*=\s*(mix\(gl_FragColor\.rgb,neutralVeil,[^;]+);/)?.[1];
  assert.ok(lumaExpression && neutralExpression && colorExpression);
  const terms = neutralExpression.match(/^vec3\(([^)]+)\)\s*\+\s*vec3\(([^)]+)\)\s*\*\s*sheen$/); assert.ok(terms);
  const vec3 = (...values) => values.length === 1 ? Array(3).fill(values[0]) : values;
  const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
  const luma = new Function('gl_FragColor', 'dot', 'vec3', `return ${lumaExpression};`);
  const neutral = new Function('veilLuma', `return ${terms[1]};`), warm = new Function(`return [${terms[2]}];`)();
  const color = new Function('gl_FragColor', 'neutralVeil', 'reveal', 'mix', `return ${colorExpression};`);
  const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);
  assert.ok(warm[0] >= warm[1] && warm[1] >= warm[2]);
  for (const rgb of [[1, .647, .118], [.7, .46, .12], [.4, .4, .4], [0, 0, 0]]) for (const sheen of [0, .02, .055]) {
    const gl_FragColor = { rgb }, veilLuma = luma(gl_FragColor, dot, vec3);
    const target = warm.map(value => neutral(veilLuma) + value * sheen);
    assert.ok(target[0] >= target[1] && target[1] >= target[2], 'The new reflection remains achromatic or warm');
    assert.deepEqual(color(gl_FragColor, target, 0, mix), rgb, 'Outside the revealed overlap the original gold is unchanged');
    for (const reveal of [.1, .5, 1]) {
      const rendered = color(gl_FragColor, target, reveal, mix);
      assert.ok(rendered.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
      assert.ok(rendered[0] >= rendered[1] && rendered[1] >= rendered[2], 'Foreground cannot take on the negative surface blue');
    }
  }
  assert.ok(ghost.fragmentShader.indexOf('if(!obscuresDecrease)discard;') < ghost.fragmentShader.indexOf('float veilLuma'));
  assert.match(ghost.fragmentShader, /gl_FragColor\.a\s*=\s*1\.0-\.72\*reveal/);
});

test('the extra cyan fill applies only to a measured decrease outside the neutral band', () => {
  const context = vm.createContext({ baselineHeightScale: {}, decreaseTexture: {}, decreaseDepth: {}, decreaseSize: {}, featherPixels: {}, cameraRange: {},
    traceUniform: {}, vertexData: '', attachedTraceShader: '', THREE: { MeshStandardMaterial: class {}, Color: class {}, DoubleSide: 2 },
  });
  vm.runInContext(actualFunction('surfaceMaterial'), context);
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>\n#include <colorspace_fragment>' };
  context.surfaceMaterial().onBeforeCompile(shader);
  const strengthExpression = shader.fragmentShader.match(/float strength\s*=\s*([^;]+);/)?.[1];
  const shadeExpression = shader.fragmentShader.match(/float reliefShade\s*=\s*([^;]+);/)?.[1];
  const inkExpression = shader.fragmentShader.match(/vec3 dataInk\s*=\s*([^;]+);/)?.[1];
  assert.ok(strengthExpression && shadeExpression && inkExpression);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const smoothstep = (a, b, value) => { const t = clamp((value - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const strength = new Function('amount', 'clamp', 'log', 'sqrt', `return ${strengthExpression};`);
  const shade = new Function('deltaRadiance', 'strength', 'reliefLuma', 'smoothstep', 'sqrt', `return ${shadeExpression};`);
  const vec3 = (...values) => values, divide = (values, amount) => values.map(value => value / amount);
  const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);
  const ink = new Function('deltaRadiance', 'strength', 'mix', 'vec3', 'divide', `return ${inkExpression.replace(/vec3\(([^)]+)\)\s*\/\s*([\d.]+)/g, 'divide(vec3($1),$2)')};`);
  const neutral = [48, 48, 51].map(value => value / 255), gold = [1, .647, .118], previousBlue = [.16, .72, 1];
  for (const delta of [-100, -10, -2, -.51, -.500001, -.5000000001, -.5, -.1, 0, .1, .5, 2, 10, 100]) {
    const amount = strength(Math.abs(delta), clamp, Math.log, Math.sqrt), renderedInk = ink(delta, amount, mix, vec3, divide);
    assert.ok(Number.isFinite(amount) && amount >= 0 && amount <= 1);
    assert.ok(renderedInk.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
    if (Math.abs(delta) <= .5) {
      assert.equal(amount, 0); assert.deepEqual(renderedInk, neutral, 'Both signs retain the existing neutral color');
    } else if (delta > 0) {
      assert.deepEqual(renderedInk, mix(neutral, gold, amount), 'Positive color uses the unchanged gold mapping');
    } else {
      const previousInk = mix(neutral, previousBlue, amount);
      near(renderedInk[1] - previousInk[1], .20 * amount, 1e-12);
      near(renderedInk[0] - previousInk[0], -.04 * amount, 1e-12);
      assert.equal(renderedInk[2], previousInk[2]);
    }
    for (const light of [0, .03, .2, .9, 1]) {
      const previousShade = delta < 0 ? .86 + .48 * smoothstep(.03, .90, light) : .68 + .62 * smoothstep(.03, .90, light);
      const renderedShade = shade(delta, amount, light, smoothstep, Math.sqrt);
      assert.ok(Number.isFinite(renderedShade) && renderedShade >= 0 && renderedShade <= 1.79 + 1e-12);
      if (delta >= 0 || amount === 0) assert.equal(renderedShade, previousShade, 'Positive and color-neutral lighting is unchanged');
      else near(renderedShade - previousShade, .45 * Math.sqrt(amount), 1e-12);
    }
  }
  const neutralShade = shade(-2, 0, .2, smoothstep, Math.sqrt);
  let previousFill = 0;
  for (const amount of [0, 1e-16, 1e-12, 1e-8, .0001, .01, .25, .5, 1]) {
    const fill = shade(-2, amount, .2, smoothstep, Math.sqrt) - neutralShade;
    assert.ok(Number.isFinite(fill) && fill >= previousFill && fill <= .45 + 1e-12);
    if (amount <= 1e-12) assert.ok(fill < 1e-6, 'The square-root fill still meets the neutral surface continuously');
    previousFill = fill;
  }
});

test('actual feather uses filtered neighbor probes separately from exact center texels and narrows long thin valleys', () => {
  const context = vm.createContext({ baselineHeightScale: { value: 1 }, decreaseTexture: {}, decreaseDepth: {}, decreaseSize: {}, featherPixels: {}, cameraRange: {},
    traceUniform: {}, vertexData: '', attachedTraceShader: '', THREE: { MeshStandardMaterial: class {}, Color: class {}, DoubleSide: 2 },
  });
  vm.runInContext(actualFunction('surfaceMaterial'), context);
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>\n#include <colorspace_fragment>' };
  context.surfaceMaterial(true).onBeforeCompile(shader);
  const helper = shader.fragmentShader.match(/float negativeSupport\(vec2 uv\)\{([\s\S]*?)\}/)?.[1]; assert.ok(helper);
  const returnExpression = helper.match(/return ([\s\S]*?);/)?.[1]; assert.ok(returnExpression);
  assert.equal((helper.match(/texture2D\(/g) || []).length, 1, 'Each probe makes only one hardware-filtered texture lookup');
  assert.doesNotMatch(helper, /texelFetch/);
  const support = new Function('uv', 'texture2D', 'uDecreaseTexture', `return ${returnExpression};`);
  const texture = {}, uv = { x: .25, y: .75 };
  for (const coverage of [0, .125, .5, .875, 1]) {
    let calls = 0;
    const result = support(uv, (activeTexture, activeUV) => { calls++; assert.equal(activeTexture, texture); assert.equal(activeUV, uv); return { a: coverage }; }, texture);
    assert.equal(result, coverage); assert.equal(calls, 1);
  }
  assert.match(shader.fragmentShader, /negativeCoverage\s*=\s*texelFetch\(uDecreaseTexture,ivec2\(gl_FragCoord\.xy\),0\)\.a/);
  assert.match(shader.fragmentShader, /negativeLevel\s*=\s*texelFetch\(uDecreaseTexture,ivec2\(gl_FragCoord\.xy\),0\)\.r/);
  assert.ok(shader.fragmentShader.indexOf('if(!obscuresDecrease)discard;') < shader.fragmentShader.indexOf('float coarseSupport'), 'Exact center overlap gates all filtered neighboring support');
  const mix = (a, b, t) => a + (b - a) * t;
  const coarseExpression = shader.fragmentShader.match(/float coarseSupport\s*=\s*([^;]+);/)?.[1];
  const radiusExpression = shader.fragmentShader.match(/radius\*=\s*([^;]+);/)?.[1]; assert.ok(coarseExpression && radiusExpression);
  let taps = 0;
  const scalarCoarse = coarseExpression.replace(/negativeSupport\((?:[^()]|\([^()]*\))*\)/g, () => { taps++; return 'sample()'; });
  assert.equal(taps, 4);
  const coarse = new Function('sample', 'min', `return ${scalarCoarse};`);
  const smoothstep = (a, b, value) => { const t = Math.max(0, Math.min(1, (value - a) / (b - a))); return t * t * (3 - 2 * t); };
  const radiusScale = new Function('coarseSupport', 'mix', 'smoothstep', `return ${radiusExpression};`);
  for (const [values, expectedCss] of [[[1, 1, 1, 1], 12], [[0, 0, 1, 1], 3], [[1, 1, 0, 0], 3], [[1, 0, 1, 1], 3]]) {
    for (const dpr of [1, 1.65, 2]) {
      let i = 0; const coverage = coarse(() => values[i++], Math.min);
      const pixels = 12 * dpr * radiusScale(coverage, mix, smoothstep);
      near(pixels / dpr, expectedCss);
    }
  }
  let previous = .25;
  for (let i = 0; i <= 100; i++) {
    const scale = radiusScale(i / 100, mix, smoothstep);
    assert.ok(scale >= .25 && scale <= 1 && scale >= previous); previous = scale;
  }
});

test('actual mask rendering follows the current transform, restores renderer state on failure and resizes to drawing-buffer pixels', () => {
  const events = [], externalTarget = {}, decreaseScene = {}, camera = {};
  const state = { target: externalTarget, color: 0x123456, alpha: .37, throwRender: false, width: 1320, height: 990, pixelRatio: 1.65 };
  class Color { constructor(value = 0) { this.value = value; } }
  class Target {
    constructor(width, height, options) { Object.assign(this, { width, height, options, texture: {} }); }
    setSize(width, height) { Object.assign(this, { width, height }); events.push(['resize', width, height]); }
  }
  const decreaseSize = { value: { x: 1, y: 1 } }, decreaseTexture = { value: null }, decreaseDepth = { value: null }, featherPixels = { value: 12 };
  const group = { revision: 0, matrixWorld: null, updateMatrixWorld() { this.matrixWorld = { revision: ++this.revision }; } };
  const mask = { matrix: { copy(matrix) { this.current = { ...matrix }; } } };
  const renderer = {
    getRenderTarget: () => state.target, getClearAlpha: () => state.alpha,
    getClearColor(color) { color.value = state.color; return color; },
    setRenderTarget(target) { state.target = target; events.push(['target', target]); },
    setClearColor(color, alpha) { state.color = color instanceof Color ? color.value : color; state.alpha = alpha; },
    clear() { events.push(['clear', state.target, state.color, state.alpha]); },
    render(scene, activeCamera) { events.push(['render', scene, activeCamera, mask.matrix.current.revision]); if (state.throwRender) throw Error('mask render failed'); },
    getDrawingBufferSize(vector) { vector.x = state.width; vector.y = state.height; return vector; },
    getPixelRatio: () => state.pixelRatio,
  };
  const context = vm.createContext({ group, renderer, decreaseScene, camera, decreaseMaskMesh: mask, maskClearColor: new Color(), decreaseSize, decreaseTexture, decreaseDepth, featherPixels,
    THREE: { WebGLRenderTarget: Target, DepthTexture: class { constructor(width, height, type) { Object.assign(this, { width, height, type }); } }, LinearFilter: 'linear', NearestFilter: 'nearest', UnsignedIntType: 'uint' },
  });
  const setup = source.match(/^const decreaseTarget=[\s\S]+?(?=^const decreaseScene=)/m)?.[0]; assert.ok(setup);
  vm.runInContext(`${setup}\nglobalThis.targetForTest=decreaseTarget;\n${actualFunction('renderDecreaseMask')}\n${actualFunction('resizeDecreaseMask')}`, context);
  const target = context.targetForTest;
  assert.equal(target.options.minFilter, 'linear'); assert.equal(target.options.magFilter, 'linear'); assert.equal(target.options.depthBuffer, true);
  assert.equal(target.depthTexture.minFilter, 'nearest'); assert.equal(target.depthTexture.magFilter, 'nearest');
  assert.equal(decreaseTexture.value, target.texture); assert.equal(decreaseDepth.value, target.depthTexture);
  for (const throws of [false, true]) {
    state.throwRender = throws; events.length = 0;
    if (throws) assert.throws(() => context.renderDecreaseMask(), /mask render failed/); else context.renderDecreaseMask();
    assert.equal(state.target, externalTarget); assert.equal(state.color, 0x123456); assert.equal(state.alpha, .37);
    assert.deepEqual(events.map(item => item[0]), ['target', 'clear', 'render', 'target']);
    assert.deepEqual(events[1], ['clear', target, 0, 0], 'Cleared coverage cannot retain an old frame or fill an unobserved hole');
    assert.equal(events[2][1], decreaseScene); assert.equal(events[2][2], camera);
    assert.equal(events[2][3], group.revision); assert.equal(mask.matrix.current.revision, group.revision);
  }
  context.resizeDecreaseMask(); assert.equal(target.width, 1320); assert.equal(target.height, 990);
  assert.deepEqual(decreaseSize.value, { x: 1320, y: 990 });
  near(featherPixels.value / state.pixelRatio, 12);
  state.width = 420; state.height = 780; state.pixelRatio = 1; context.resizeDecreaseMask();
  assert.equal(target.width, 420); assert.equal(target.height, 780); assert.deepEqual(decreaseSize.value, { x: 420, y: 780 });
  near(featherPixels.value / state.pixelRatio, 12);
  events.length = 0; context.decreaseMaskMesh = null; context.renderDecreaseMask(); assert.equal(events.length, 0);
  context.decreaseMaskMesh = mask; context.group = null; context.renderDecreaseMask(); assert.equal(events.length, 0);
});

test('the actual animation loop refreshes overlap after playback and camera updates even when playback is paused', () => {
  const events = [], context = vm.createContext({ lastTime: null, playing: true, model: {}, progress: 0, scene: {}, camera: {},
    $: () => ({}), controls: { update() { events.push('camera'); } }, projectLabels() { events.push('labels'); },
    renderDecreaseMask() { events.push(['mask', context.progress]); },
    setProgress(value) { context.progress = value; events.push(['progress', value]); },
    renderer: { setAnimationLoop(callback) { this.callback = callback; }, render() { events.push('display'); } },
  });
  const loop = source.match(/^renderer\.setAnimationLoop\([^\n]+/m)?.[0]; assert.ok(loop);
  vm.runInContext(loop, context);
  for (const [time, playing] of [[100, true], [164, true], [180, false]]) {
    events.length = 0; context.playing = playing; context.renderer.callback(time);
    assert.deepEqual(events.map(item => Array.isArray(item) ? item[0] : item), playing ? ['progress', 'camera', 'labels', 'mask', 'display'] : ['camera', 'labels', 'mask', 'display']);
    assert.equal(events.find(item => Array.isArray(item) && item[0] === 'mask')[1], context.progress);
  }
  assert.ok(context.progress > 0, 'A later mask sees the advanced current surface');
});

test('all six published editions retain observations, topology, color and mask strength under the same signed height compression', () => {
  const settings = studySettings();
  assert.equal(settings.studyHeightAtTen, 1.2); near(settings.reliefRatio.value, .75, 1e-12);
  near(settings.baselineHeightScale.value, 1.2 / Math.asinh(10), 1e-12);
  const expression = source.match(/const transformed=(createBaselineSequence[^;]+);/)?.[1]; assert.ok(expression);
  const actualBuild = new Function('createBaselineSequence', 'createSurfaceSequence', 'fixed', 'from', 'to', 'baselineHeightScale', `return ${expression};`);
  const context = vm.createContext({ ...settings, decreaseTexture: {}, decreaseDepth: {}, decreaseSize: {}, featherPixels: {}, cameraRange: {}, traceUniform: {}, vertexData: '', attachedTraceShader: '',
    THREE: { MeshStandardMaterial: class {}, ShaderMaterial: class { constructor(options) { Object.assign(this, options); } }, Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material }); } }, Color: class {}, DoubleSide: 2 },
  });
  vm.runInContext(`${actualFunction('surfaceMaterial')}\n${actualFunction('createDecreaseMask')}`, context);
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>\n#include <colorspace_fragment>' };
  context.surfaceMaterial().onBeforeCompile(shader);
  const q = shader.fragmentShader.match(/float q\s*=\s*([^;]+);/)?.[1], delta = shader.fragmentShader.match(/float deltaRadiance\s*=\s*([^;]+);/)?.[1]; assert.ok(q && delta);
  const inverse = new Function('vRelief', 'uBaselineScale', `const q=${q};return ${delta.replace(/\bexp\(/g, 'Math.exp(')};`);
  const mask = context.createDecreaseMask({}), levelExpression = mask.material.fragmentShader.match(/float level\s*=\s*([^;]+);/)?.[1]; assert.ok(levelExpression);
  const maskLevel = new Function('vSignedHeight', 'uReliefRatio', 'clamp', `return ${levelExpression};`);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const packet = path => {
    const bytes = gunzipSync(readFileSync(path)), length = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12);
    const header = JSON.parse(bytes.subarray(16, 16 + length)), result = {};
    for (const [name, spec] of Object.entries(header.arrays)) {
      const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
      result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
    }
    return result;
  };
  let editions = 0, gains = 0, losses = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const fixed = packet(new URL(region.webgl.static_url, root));
      const list = [...region.webgl.frames.absolute].sort((a, b) => a.year - b.year);
      const frames = [list[0], list.at(-1)].map(item => packet(new URL(item.url, root)));
      const rawBefore = structuredClone({ fixed, frames });
      const prior = createBaselineSequence(createSurfaceSequence(fixed, frames));
      const model = actualBuild(createBaselineSequence, createSurfaceSequence, fixed, frames[0], frames[1], settings.baselineHeightScale);
      assert.ok(model, `${edition} ${region.id}`); near(prior.heightScale, 1.6 / Math.asinh(10), 1e-12);
      near(model.heightScale / prior.heightScale, .75, 1e-12);
      for (let endpoint = 0; endpoint < 2; endpoint++) {
        const current = model.snapshots[endpoint], old = prior.snapshots[endpoint];
        for (const field of ['deltaRadiance', 'gain', 'loss', 'observed', 'indices']) assert.deepEqual(current[field], old[field], `${region.id} ${field}`);
        assert.deepEqual(current.indices, frames[endpoint].triangles);
      }
      let previous = model.snapshots[0].z;
      for (const progress of [0, .15, .5, .85, 1]) {
        const current = sampleBaselineMotion(model.motions[0], progress), old = sampleBaselineMotion(prior.motions[0], progress);
        for (const field of ['deltaRadiance', 'gain', 'loss', 'observed', 'indices']) assert.deepEqual(current[field], old[field]);
        const indexed = new Set(current.indices);
        for (let i = 0; i < model.count; i++) {
          assert.equal(current.positions[i * 3], old.positions[i * 3]); assert.equal(current.positions[i * 3 + 1], old.positions[i * 3 + 1]);
          near(current.z[i], old.z[i] * .75, 5e-7 * Math.max(1, Math.abs(old.z[i])));
          if (!current.observed[i]) { assert.ok(!indexed.has(i)); assert.equal(current.z[i], 0); continue; }
          near(inverse({ z: current.z[i] }, shader.uniforms.uBaselineScale.value), current.deltaRadiance[i], Math.max(2e-5, Math.abs(current.deltaRadiance[i]) * 1e-6));
          if (current.z[i] < 0) near(maskLevel(current.z[i], mask.material.uniforms.uReliefRatio.value, clamp), clamp(-old.z[i] / .45, 0, 1), 1e-6);
          const end = model.snapshots[1].z[i];
          if (end > 0) assert.ok(current.z[i] >= previous[i]);
          if (end < 0) assert.ok(current.z[i] <= previous[i]);
          if (progress === 1) { if (end > 0) gains++; if (end < 0) losses++; }
        }
        previous = current.z;
      }
      assert.ok(model.snapshots[0].z.every(value => value === 0));
      assert.deepEqual({ fixed, frames }, rawBefore); editions++;
    }
  }
  assert.equal(editions, 6); assert.ok(gains > 100 && losses > 100, 'Published fixtures exercise both signed directions');
});

test('the actual fit keeps every region at the same elevation and restores Jeju/mobile view offsets without rescaling data', () => {
  const h = harness(), settings = studySettings();
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
    set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
    copy(value) { return this.set(value.x, value.y, value.z); }
    addScaledVector(value, amount) { this.x += value.x * amount; this.y += value.y * amount; this.z += value.z * amount; return this; }
  }
  let size = { width: 1600, height: 1034 };
  const context = vm.createContext({ model: h.model, studyElevation: settings.studyElevation, region: { id: 'seoul' }, host: { getBoundingClientRect: () => size },
    group: { position: new Vector3() }, camera: { fov: 36, aspect: 1.5, position: new Vector3(), view: null,
      setViewOffset(...values) { this.view = values; }, clearViewOffset() { this.view = null; }, updateProjectionMatrix() {},
    }, controls: { target: new Vector3(), update() {} },
    THREE: { Vector3, Sphere: class {}, MathUtils: { degToRad: degrees => degrees * Math.PI / 180 },
      Box3: class { expandByPoint() {} getCenter(result) { return result.set(.5, .5, 0); } getBoundingSphere(result) { result.radius = 2; return result; } },
    },
  });
  const before = structuredClone(h.model);
  vm.runInContext(actualFunction('fit'), context);
  for (const [width, height] of [[1600, 1034], [390, 844], [700, 844], [1600, 1034]]) {
    size = { width, height }; context.camera.aspect = width / height;
    let referenceDistance = null;
    for (const id of ['jeju', 'seoul', 'busan']) {
      context.region.id = id; context.fit();
      const position = context.camera.position, distance = Math.hypot(position.x, position.y, position.z);
      near(Math.atan2(position.z, Math.hypot(position.x, position.y)) * 180 / Math.PI, 66, 1e-10);
      if (referenceDistance === null) referenceDistance = distance; else assert.equal(distance, referenceDistance);
      const offset = (width < 700 ? -40 : 0) + (id === 'jeju' ? height * .08 : 0);
      if (offset) assert.deepEqual(context.camera.view, [width, height, 0, offset, width, height]);
      else assert.equal(context.camera.view, null, 'Leaving Jeju or returning to desktop clears a previous offset');
      assert.equal(context.group.position.z, 0); assert.equal(context.controls.target.z, 0);
    }
  }
  assert.deepEqual(h.model, before);
});

test('the actual decrease pin follows the compressed surface with its original visibility threshold', () => {
  const h = harness(), ratio = h.context.reliefRatio.value, vertex = 2;
  const endpoint = { z: 0 }, tip = { position: { z: 0 }, visible: false };
  h.context.decreasePin = { index: vertex, tip, shaft: { geometry: { attributes: { position: { setZ(index, z) { assert.equal(index, 1); endpoint.z = z; } } } } } };
  for (const [oldHeight, visible] of [[0, false], [-.119, false], [-.121, true], [-.8, true]]) {
    const value = sampleBaselineMotion(h.model.motions[0], .5);
    value.positions[vertex * 3 + 2] = value.z[vertex] = oldHeight * ratio;
    h.context.draw(value);
    assert.equal(tip.visible, visible); assert.equal(tip.position.z, value.z[vertex]); assert.equal(endpoint.z, value.z[vertex]);
  }
});
