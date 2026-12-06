import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCells, observation, glyphSize, signOfChange, districtCells, mapBounds, hitCell, GLYPH_BANDS, magnitudeBand, interpolateGlyph, largestPolygon } from '../dist/read-study-model.mjs';

const near = (actual, expected, tolerance = 1e-12) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const grid = () => ({
  schema: 1, years: [2015, 2018, 2023], grid: { cell_m: 500 },
  coordinates: { utm_to_world_scale: .002 },
  cells: [
    { id: 'a', x: 0, y: 0, area_m2: 100, values: [0, 1, 2], districts: [{ id: 'one', area_m2: 70 }, { id: 'two', area_m2: 30 }] },
    { id: 'b', x: 1, y: 0, area_m2: 200, values: [10, 9, 8], districts: [{ id: 'two', area_m2: 200 }] },
    { id: 'c', x: 3, y: 0, area_m2: 50, values: [5, 5.25, 5.5], districts: [{ id: 3, area_m2: 50 }, { id: 'one', area_m2: 0 }] },
  ],
});
function freeze(value) {
  if (value && typeof value === 'object') { Object.freeze(value); for (const child of Object.values(value)) freeze(child); }
  return value;
}

test('the neutral band is inclusive and the first actual change outside it gets the correct direction', () => {
  for (const value of [-.5, -.1, -0, 0, .1, .5]) { assert.equal(signOfChange(value), 0); assert.equal(glyphSize(value, 1), 0); }
  for (const value of [.500001, 1, 5, 20, 100]) {
    assert.equal(signOfChange(value), 1); assert.equal(signOfChange(-value), -1);
    assert.ok(glyphSize(value, 1) > 0); near(glyphSize(value, 1), glyphSize(-value, 1));
  }
});

test('absolute magnitude classes have inclusive upper bounds and one immutable scale for both signs', () => {
  assert.ok(Object.isFrozen(GLYPH_BANDS));
  assert.deepEqual(GLYPH_BANDS.map(b => b.width), [.26,.40,.55,.69,.82]);
  for (const [i,band] of GLYPH_BANDS.entries()) {
    assert.ok(Object.isFrozen(band));
    assert.equal(magnitudeBand(band.min + .00001),band);
    assert.equal(magnitudeBand(-band.sample),band);
    if (Number.isFinite(band.max)) {
      assert.equal(magnitudeBand(band.max),band);
      assert.equal(magnitudeBand(band.max + .00001),GLYPH_BANDS[i+1]);
    }
  }
  for (const value of [0,.5,-.5,NaN,Infinity,-Infinity]) assert.equal(magnitudeBand(value),null);
});

test('equal signed classes occupy equal triangle areas with visible width differences and no cell overlap', () => {
  const triangleArea = width => Math.sqrt(3) / 4 * width * width;
  for (const step of [.03, .2, 1, 6]) {
    let previous = 0;
    for (const magnitude of [.500001, 1, 2, 5, 10, 20, 50, 1000]) {
      const positive = glyphSize(magnitude, step), negative = glyphSize(-magnitude, step);
      assert.ok(positive >= previous && positive <= step * .82 + 1e-12);
      near(triangleArea(positive), triangleArea(negative)); previous = positive;
    }
    near(glyphSize(20, step), step * .69); near(glyphSize(200, step), step * .82);
    near(glyphSize(1,step),glyphSize(2,step));
    near(glyphSize(2.00001,step),step*.40);
    near(glyphSize(25,step),glyphSize(200,step));
    assert.ok(glyphSize(7,step) > glyphSize(1,step)*2, 'Intermediate and small classes are distinct');
    assert.ok(glyphSize(200,step)*Math.sqrt(3)/3 < step/2, 'Even the furthest triangle tip stays inside its source cell');
    near(glyphSize(5, step) / step, glyphSize(5, 1));
  }
  for (const invalid of [NaN, Infinity, -Infinity]) assert.equal(glyphSize(invalid, 1), 0);
  for (const invalid of [0, -1, NaN, Infinity]) assert.equal(glyphSize(5, invalid), 0);
});

test('glyph transitions preserve exact observation endpoints and fixed-baseline direction', () => {
  for (const from of [-25,-5,-.5,0,.25,1,8,25]) for (const to of [-30,-2,-.25,0,.5,3,20,30]) {
    for (const [t,delta] of [[0,from],[1,to]]) assert.deepEqual(interpolateGlyph(from,to,t,10),{delta,sign:signOfChange(delta),size:glyphSize(delta,10)});
    for (const t of [.1,.3,.5,.8]) {
      const shape=interpolateGlyph(from,to,t,10);
      near(shape.delta,from*(1-t)+to*t);
      assert.equal(shape.sign,signOfChange(shape.delta));
      assert.ok(Number.isFinite(shape.size) && shape.size>=0 && shape.size<=8.2+1e-12);
      const reverse=interpolateGlyph(-from,-to,t,10);
      near(reverse.size,shape.size);
      assert.equal(reverse.sign,shape.sign ? -shape.sign : 0);
    }
  }
  const decreasingPositive=interpolateGlyph(7,1,.5,10);
  assert.equal(decreasingPositive.sign,1, 'A declining positive change remains an increase against the fixed baseline');
  near(decreasingPositive.size,(5.5+2.6)/2);
});

test('opposite directions shrink to zero at the actual neutral crossing then grow on the other side', () => {
  near(interpolateGlyph(3,-7,.1,10).size,4*(2-.5)/(3-.5));
  for (const t of [.25,.3,.35]) {
    const shape=interpolateGlyph(3,-7,t,10);
    assert.equal(shape.sign,0); assert.equal(shape.size,0);
  }
  const emerging=interpolateGlyph(3,-7,.4,10);
  near(emerging.delta,-1); assert.equal(emerging.sign,-1);
  near(emerging.size,5.5*(1-.5)/(7-.5));
  assert.ok(interpolateGlyph(3,-7,.25-1e-8,10).size < 1e-6);
  assert.ok(interpolateGlyph(3,-7,.35+1e-8,10).size < 1e-6);
  assert.equal(interpolateGlyph(0,2,.25,10).size,0);
  near(interpolateGlyph(0,2,.5,10).size,2.6*(1-.5)/(2-.5));
  assert.equal(interpolateGlyph(2,0,.75,10).size,0);
  assert.equal(interpolateGlyph(-.4,.4,.6,10).size,0);
});

test('glyph transition clamping and invalid input cannot produce invalid shapes', () => {
  assert.deepEqual(interpolateGlyph(3,-2,-1,10),interpolateGlyph(3,-2,0,10));
  assert.deepEqual(interpolateGlyph(3,-2,2,10),interpolateGlyph(3,-2,1,10));
  assert.deepEqual(interpolateGlyph(3,-2,NaN,10),interpolateGlyph(3,-2,0,10));
  for (const invalid of [NaN,Infinity,-Infinity,null,undefined]) {
    assert.deepEqual(interpolateGlyph(invalid,2,.5,10),{delta:0,sign:0,size:0});
    assert.deepEqual(interpolateGlyph(2,invalid,.5,10),{delta:0,sign:0,size:0});
  }
  for (const step of [0,-1,NaN,Infinity]) assert.equal(interpolateGlyph(2,3,.5,step).size,0);
  const same=interpolateGlyph(2,2,.4,10); near(same.delta,2); near(same.size,2.6);
});

test('observation reads the fixed first baseline and conserves observed area rather than counting cells', () => {
  const data = validateCells(grid()), first = observation(data, 2015), end = observation(data, 2023);
  assert.equal(first.baseline, 2015); assert.equal(end.baseline, 2015);
  assert.deepEqual(first.cells.map(cell => cell.delta), [0, 0, 0]);
  assert.deepEqual(first.areas, { gain: 0, loss: 0, neutral: 350, total: 350 });
  assert.deepEqual(end.cells.map(cell => [cell.from, cell.to, cell.delta, cell.sign]), [[0, 2, 2, 1], [10, 8, -2, -1], [5, 5.5, .5, 0]]);
  assert.deepEqual(end.areas, { gain: 100, loss: 200, neutral: 50, total: 350 });
  assert.equal(end.areas.gain + end.areas.loss + end.areas.neutral, end.areas.total);
  assert.equal(observation(data, 2018).cells[1].from, 10, 'The baseline does not advance to the previous observation');
  assert.throws(() => observation(data, 2019), /unavailable/);
});

test('zero is observed data while absent, null and incomplete observations cannot become neutral cells', () => {
  const data = validateCells(grid());
  assert.equal(observation(data, 2015).cells[0].to, 0);
  assert.equal(hitCell(data.cells, 2, 0, 1), null, 'An omitted grid position remains absent');
  const mutations = [
    data => { data.cells[0].values[0] = null; },
    data => { data.cells[0].values[0] = NaN; },
    data => { data.cells[0].values[0] = Infinity; },
    data => { data.cells[0].values[0] = -1; },
    data => { data.cells[0].values.pop(); },
    data => { data.cells[0].area_m2 = 0; },
    data => { data.cells[0].x = Infinity; },
    data => { data.cells[1].id = data.cells[0].id; },
    data => { data.years = [2015, 2015, 2023]; },
    data => { data.years = [2015, 2023, 2018]; },
  ];
  for (const mutate of mutations) { const invalid = grid(); mutate(invalid); assert.throws(() => validateCells(invalid), /Invalid/); }
});

test('invalid coordinate scales and unstable cell identifiers fail before fitting or pinning', () => {
  for (const scale of [0, -1, NaN, Infinity, -Infinity, null, '.002']) {
    const data = grid(); data.coordinates.utm_to_world_scale = scale;
    assert.throws(() => validateCells(data), /Invalid/);
  }
  for (const id of [undefined, null, '', '   ', {}, [], NaN, Infinity, 1.5]) {
    const data = grid(); data.cells[0].id = id;
    assert.throws(() => validateCells(data), /Invalid/);
  }
  const data = grid(); data.cells[0].id = 0;
  assert.equal(validateCells(data).cells[0].id, 0, 'A finite integer identifier including zero remains usable');
});

test('a border cell belongs to each positive-area district without being split or duplicated in a selection', () => {
  const cells = observation(validateCells(grid()), 2023).cells;
  assert.deepEqual(districtCells(cells, 'one').map(c => c.id), ['a']);
  assert.deepEqual(districtCells(cells, 'two').map(c => c.id), ['a', 'b']);
  assert.deepEqual(districtCells(cells, '3').map(c => c.id), ['c']);
  assert.deepEqual(districtCells(cells, 'missing'), []);
  assert.deepEqual(districtCells(cells, null), cells);
  assert.equal(districtCells(cells, 'two')[0].delta, 2, 'Selecting an administrative boundary does not recalculate the cell observation');
});

test('bounds include whole cells and picking respects their boundary, selected district and unobserved gaps', () => {
  const cells = validateCells(grid()).cells;
  assert.deepEqual(mapBounds(cells, 1), { minX: -.5, maxX: 3.5, minY: -.5, maxY: .5 });
  assert.throws(() => mapBounds([], 1), /No observed/);
  assert.equal(hitCell(cells, -.5, -.5, 1)?.id, 'a');
  assert.equal(hitCell(cells, -.500001, 0, 1), null);
  assert.equal(hitCell(cells, 0, .500001, 1), null);
  assert.equal(hitCell(cells, .499999, 0, 1)?.id, 'a');
  assert.equal(hitCell(cells, .500001, 0, 1)?.id, 'b');
  assert.ok(['a', 'b'].includes(hitCell(cells, .5, 0, 1)?.id), 'An exact shared edge selects one adjacent observed cell');
  assert.equal(hitCell(cells, 2, 0, 1), null);
  assert.equal(hitCell(districtCells(cells, 'one'), 1, 0, 1), null, 'An unselected neighboring cell cannot be pinned');
});

test('main-island camera selection uses outer area regardless of island order, ring winding or holes', () => {
  const island = freeze({outer:[[0,0],[9,0],[9,4],[0,4]],holes:[[[1,1],[8,1],[8,3],[1,3]]]}),
    northIslet = freeze({outer:[[3,12],[4,12],[4,13],[3,13],[3,12]],holes:[]}),
    eastIslet = freeze({outer:[[11,1],[11,2],[10,2],[10,1]],holes:[]});
  const before = structuredClone([island,northIslet,eastIslet]);
  assert.equal(largestPolygon([northIslet,island,eastIslet]),island);
  assert.equal(largestPolygon([eastIslet,northIslet,island]),island);
  const reversed = {outer:[...island.outer].reverse(),holes:[]};
  assert.equal(largestPolygon([northIslet,reversed]),reversed);
  assert.deepEqual([island,northIslet,eastIslet],before);
});

test('invalid or degenerate polygon shells cannot corrupt the camera target', () => {
  const valid = {outer:[[0,0],[1,0],[0,1]]}, invalid = [null,{}, {outer:[]}, {outer:[[0,0],[1,1]]},
    {outer:[[0,0],[1,1],[2,2]]}, {outer:[[0,0],[NaN,1],[1,0]]}, {outer:[[0,0],[1,Infinity],[1,0]]}];
  for (const input of [null,undefined,{},[],invalid]) assert.equal(largestPolygon(input),null);
  assert.equal(largestPolygon([...invalid,valid]),valid);
});

test('reading, selection and picking leave deeply frozen source observations unchanged', () => {
  const data = freeze(grid()), before = structuredClone(data);
  assert.equal(validateCells(data), data);
  const sample = observation(data, 2023), selected = districtCells(sample.cells, 'two');
  mapBounds(selected, 1); hitCell(selected, .5, 0, 1);
  for (const cell of sample.cells) {
    glyphSize(cell.delta, 1); magnitudeBand(cell.delta);
    for (const t of [0,.25,.5,.75,1]) interpolateGlyph(0,cell.delta,t,1);
  }
  assert.deepEqual(data, before);
});
