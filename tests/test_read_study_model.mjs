import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCells, observation, glyphSize, signOfChange, districtCells, mapBounds, hitCell } from '../dist/read-study-model.mjs';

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

test('equal signed magnitudes occupy equal triangle areas and large changes saturate without overlapping cells', () => {
  const triangleArea = width => Math.sqrt(3) / 4 * width * width;
  for (const step of [.03, .2, 1, 6]) {
    let previous = 0;
    for (const magnitude of [.500001, 1, 2, 5, 10, 20, 50, 1000]) {
      const positive = glyphSize(magnitude, step), negative = glyphSize(-magnitude, step);
      assert.ok(positive >= previous && positive <= step * .82 + 1e-12);
      near(triangleArea(positive), triangleArea(negative)); previous = positive;
    }
    near(glyphSize(20, step), step * .82); near(glyphSize(200, step), glyphSize(20, step));
    // Area, rather than width, carries the asinh response. A direct width
    // mapping would exaggerate large changes by squaring the intended ratio.
    near(triangleArea(glyphSize(5, step)) / triangleArea(glyphSize(1, step)), Math.asinh(5) / Math.asinh(1));
    near(glyphSize(5, step) / step, glyphSize(5, 1));
  }
  for (const invalid of [NaN, Infinity, -Infinity]) assert.equal(glyphSize(invalid, 1), 0);
  for (const invalid of [0, -1, NaN, Infinity]) assert.equal(glyphSize(5, invalid), 0);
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

test('reading, selection and picking leave deeply frozen source observations unchanged', () => {
  const data = freeze(grid()), before = structuredClone(data);
  assert.equal(validateCells(data), data);
  const sample = observation(data, 2023), selected = districtCells(sample.cells, 'two');
  mapBounds(selected, 1); hitCell(selected, .5, 0, 1);
  for (const cell of sample.cells) glyphSize(cell.delta, 1);
  assert.deepEqual(data, before);
});
