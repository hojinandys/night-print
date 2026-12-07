import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCells, observation, glyphSize, signOfChange, districtCells, mapBounds, hitCell, MAX_GLYPH_WIDTH, GLYPH_ANCHORS, GLYPH_KNOTS, GLYPH_BANDS, magnitudeBand, interpolateGlyph, largestPolygon } from '../dist/read-study-model.mjs';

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

test('legend anchors are immutable actual values on the shared continuous scale', () => {
  assert.ok(Object.isFrozen(GLYPH_ANCHORS));
  assert.deepEqual(GLYPH_ANCHORS.map(a=>a.value),[1,5,10,20,100]);
  for (const anchor of GLYPH_ANCHORS) {
    assert.ok(Object.isFrozen(anchor));
    near(anchor.width,glyphSize(anchor.value,1));
    near(anchor.width,glyphSize(-anchor.value,1));
  }
  assert.ok(GLYPH_ANCHORS.at(-1).width>GLYPH_ANCHORS.at(-2).width,
    'The last legend value is not an overflow class');
});

test('continuous magnitudes remain ordered, symmetric and inside the original source cells', () => {
  for (const step of [.03,.2,1,6]) {
    let prior=0;
    for (const magnitude of [.500001,.6,1,1.5,2,3,5,7,10,15,20,25,50,100,179.11,200,1000,10000]) {
      const size=glyphSize(magnitude,step);
      assert.ok(size>prior,'Every distinct non-neutral value can change size');
      assert.ok(size<step*MAX_GLYPH_WIDTH,'No finite value in this range is clipped into a maximum class');
      near(size,glyphSize(-magnitude,step));
      assert.ok(size*Math.sqrt(3)/3<step/2,'Even the furthest tip stays inside its source cell');
      near(size/step,glyphSize(magnitude,1));
      prior=size;
    }
  }
  for (const invalid of [NaN,Infinity,-Infinity,null,undefined]) assert.equal(glyphSize(invalid,1),0);
  for (const invalid of [0,-1,NaN,Infinity]) assert.equal(glyphSize(5,invalid),0);
});

test('neither the neutral boundary, scale knots nor the high-value tail introduce geometry jumps', () => {
  for (const knot of GLYPH_KNOTS) {
    const a=glyphSize(knot.value-1e-8,1),b=glyphSize(knot.value,1),c=glyphSize(knot.value+1e-8,1);
    assert.ok(a<=b&&b<=c);
    assert.ok(Math.max(b-a,c-b)<1e-7);
  }
  assert.equal(glyphSize(.5,1),0);
  assert.ok(glyphSize(.500000001,1)<1e-8);
});

test('published examples that were hidden within one class now have visible movement in either direction', () => {
  for (const [a,b] of [[8.5093917847,5.4997940063],[111.66,63.20],[95.83,179.11]]) {
    assert.notEqual(glyphSize(a,100),glyphSize(b,100));
    assert.ok(Math.abs(glyphSize(a,100)-glyphSize(b,100))>2,
      'Formerly frozen examples move by more than two pixels at a 100px cell spacing');
    const sizes=[0,.25,.5,.75,1].map(t=>interpolateGlyph(a,b,t,100).size);
    for (let i=1;i<sizes.length;i++) assert.ok((sizes[i]-sizes[i-1])*Math.sign(b-a)>0);
  }
});

test('small and middle changes remain distinguishable at a district reading scale without a minimum-size jump', () => {
  // A 40px source cell approximates a closer district view. These changes are
  // common in the actual grids, so they must not collapse into near-equal marks.
  for (const [a,b] of [[1,2],[2,5],[5,10]]) {
    assert.ok(glyphSize(b,40)-glyphSize(a,40)>=3.9,
      'Each reference change differs by at least about four pixels in width');
    near(glyphSize(-b,40)-glyphSize(-a,40),glyphSize(b,40)-glyphSize(a,40));
  }
  assert.ok(glyphSize(.51,40)<.2,'Barely non-neutral values must still begin near zero');
  assert.ok(glyphSize(10,40)<40*.7,'Middle changes leave space within their cells');
  assert.ok(MAX_GLYPH_WIDTH*Math.sqrt(3)/3<.5,'The largest triangle tip cannot cross its cell');
});

test('glyph transitions preserve exact observation endpoints and fixed-baseline direction', () => {
  for (const from of [-25,-5,-.5,0,.25,1,8,25]) for (const to of [-30,-2,-.25,0,.5,3,20,30]) {
    for (const [t,delta] of [[0,from],[1,to]]) assert.deepEqual(interpolateGlyph(from,to,t,10),{delta,sign:signOfChange(delta),size:glyphSize(delta,10)});
    for (const t of [.1,.3,.5,.8]) {
      const shape=interpolateGlyph(from,to,t,10);
      near(shape.delta,from*(1-t)+to*t);
      assert.equal(shape.sign,signOfChange(shape.delta));
      assert.ok(Number.isFinite(shape.size) && shape.size>=0 && shape.size<=10*MAX_GLYPH_WIDTH+1e-12);
      const reverse=interpolateGlyph(-from,-to,t,10);
      near(reverse.size,shape.size);
      assert.equal(reverse.sign,shape.sign ? -shape.sign : 0);
    }
  }
  const decreasingPositive=interpolateGlyph(7,1,.5,10);
  assert.equal(decreasingPositive.sign,1, 'A declining positive change remains an increase against the fixed baseline');
  near(decreasingPositive.size,glyphSize(4,10));
});

test('opposite directions shrink to zero at the actual neutral crossing then grow on the other side', () => {
  near(interpolateGlyph(3,-7,.1,10).size,glyphSize(2,10));
  for (const t of [.25,.3,.35]) {
    const shape=interpolateGlyph(3,-7,t,10);
    assert.equal(shape.sign,0); assert.equal(shape.size,0);
  }
  const emerging=interpolateGlyph(3,-7,.4,10);
  near(emerging.delta,-1); assert.equal(emerging.sign,-1);
  near(emerging.size,glyphSize(-1,10));
  assert.ok(interpolateGlyph(3,-7,.25-1e-8,10).size < 1e-6);
  assert.ok(interpolateGlyph(3,-7,.35+1e-8,10).size < 1e-6);
  assert.equal(interpolateGlyph(0,2,.25,10).size,0);
  near(interpolateGlyph(0,2,.5,10).size,glyphSize(1,10));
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
  const same=interpolateGlyph(2,2,.4,10); near(same.delta,2); near(same.size,glyphSize(2,10));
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

test('an explicitly selected actual baseline changes the comparison without changing source values or geometry', () => {
  const data=freeze(grid()),before=structuredClone(data),view=observation(data,2023,2018);
  assert.equal(view.baseline,2018);
  assert.deepEqual(view.cells.map(c=>[c.from,c.to,c.delta]),[[1,2,1],[9,8,-1],[5.25,5.5,.25]]);
  assert.deepEqual(view.cells.map(c=>[c.id,c.x,c.y,c.area_m2,c.districts]),data.cells.map(c=>[c.id,c.x,c.y,c.area_m2,c.districts]));
  assert.deepEqual(observation(data,2018,2018).cells.map(c=>c.delta),[0,0,0]);
  const reverse=observation(data,2018,2023);
  view.cells.forEach((cell,i)=>near(reverse.cells[i].delta,-cell.delta));
  assert.throws(()=>observation(data,2023,2017),/unavailable/);
  assert.throws(()=>observation(data,2017,2018),/unavailable/);
  assert.deepEqual(data,before);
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
