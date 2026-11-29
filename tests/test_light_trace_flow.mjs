import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTraceSegments, traceFlow } from '../dist/light-trace-flow.mjs';

function curves(lengths) {
  const points = [];
  lengths.forEach((count, curve) => {
    for (let i = 0; i < count; i++) points.push(curve * 1000 + i * .1, Math.sin(i / 8), curve);
  });
  return new Float32Array(points);
}

test('every selected segment is an original neighbour within its original contour', () => {
  const lengths = [100, 13, 83, 2, 700], points = curves(lengths);
  const boundaries = lengths.reduce((all, count) => [...all, (all.at(-1) || 0) + count], []);
  for (const budget of [1, 7, 50, 200, 4200]) {
    const selected = selectTraceSegments(points, lengths, budget);
    assert.ok(selected.length <= budget + 48);
    const seen = new Set();
    for (const segment of selected) {
      assert.equal(segment.b, segment.a + 1);
      assert.ok(!boundaries.includes(segment.b), 'Never connect the end of one curve to the next');
      assert.ok(segment.phase >= 0 && segment.phase <= 1);
      assert.ok(!seen.has(segment.a)); seen.add(segment.a);
    }
  }
});

test('sampling preserves substantial contiguous runs and is deterministic without mutating geometry', () => {
  const lengths = [1000, 800, 600], points = curves(lengths), original = points.slice();
  const selected = selectTraceSegments(points, lengths, 200);
  assert.deepEqual(selected, selectTraceSegments(points, lengths, 200));
  assert.deepEqual(points, original);
  assert.ok(selected.length >= 200 && selected.length <= 248);
  let run = 0, longest = 0, last = -2;
  for (const segment of selected) { run = segment.a === last + 1 ? run + 1 : 1; longest = Math.max(longest, run); last = segment.a; }
  assert.ok(longest >= 20, 'Keep strokes, rather than isolated one-segment dots');
});

test('phase follows physical arc length separately within each original curve', () => {
  const points = new Float32Array([0,0,0, 1,0,0, 4,0,0, 100,0,0, 100,2,0, 100,4,0]);
  const selected = selectTraceSegments(points, [3,3], 100);
  assert.deepEqual(selected, [
    { a: 0, b: 1, phase: .125 }, { a: 1, b: 2, phase: .625 },
    { a: 3, b: 4, phase: .25 }, { a: 4, b: 5, phase: .75 },
  ]);
});

test('invalid contours, incomplete coordinates and nonfinite inputs cannot create connections', () => {
  for (const [points, lengths, budget] of [
    [[0,0], [1], 100], [[0,0,0, 1,0,0], [3], 100],
    [[0,0,0, NaN,1,0], [2], 100], [[0,0,0, 1,1,0], [1.5], 100],
    [[0,0,0, 1,1,0], [2], NaN], [[0,0,0, 1,1,0], [2], 0],
  ]) assert.deepEqual(selectTraceSegments(points, lengths, budget), []);
  assert.deepEqual(selectTraceSegments(new Float32Array([0,0,0,0,0,0]), [2]), []);
});

test('flow endpoints exactly match the two retained records, including unchanged and empty histories', () => {
  for (const [a,b] of [[0,0],[0,.5],[.4,.8],[.8,.2],[.3,0],[.7,.7]]) {
    for (const phase of [0,.2,.5,.9,1]) {
      assert.deepEqual(traceFlow(a,b,phase,0), { amount: a, edge: 0, direction: Math.sign(b-a) });
      assert.deepEqual(traceFlow(a,b,phase,1), { amount: b, edge: 0, direction: Math.sign(b-a) });
    }
  }
});

test('deposition preserves existing light and erosion never removes the portion that must remain', () => {
  for (const [a,b] of [[.2,.9],[.9,.2],[0,1],[1,0]]) {
    for (const phase of [0,.3,.7,1]) {
      let previous = a;
      for (let step = 0; step <= 100; step++) {
        const { amount, edge } = traceFlow(a,b,phase,step/100);
        assert.ok(amount >= Math.min(a,b) - 1e-12 && amount <= Math.max(a,b) + 1e-12);
        assert.ok(b > a ? amount >= previous - 1e-12 : amount <= previous + 1e-12);
        assert.ok(edge >= 0 && edge <= 1);
        previous = amount;
      }
    }
  }
  for (const t of [0,.1,.5,.9,1]) assert.deepEqual(traceFlow(.6,.6,.5,t), { amount: .6, edge: 0, direction: 0 });
});

test('new traces write forward, disappearing traces retreat from the tail, and emphasis follows only the changed fraction', () => {
  assert.ok(traceFlow(0,1,.1,.35).amount > traceFlow(0,1,.9,.35).amount);
  assert.ok(traceFlow(1,0,.9,.35).amount < traceFlow(1,0,.1,.35).amount);
  const all = traceFlow(0,1,.5,.5), partial = traceFlow(.8,1,.5,.5);
  assert.ok(Math.abs(partial.edge - all.edge * .2) < 1e-12);
  for (const values of [[NaN,1,NaN,NaN], [1,Infinity,.3,.5], [-1,-2,.5,.5], [1,0,Infinity,Infinity]]) {
    const result = traceFlow(...values);
    assert.ok(Object.values(result).every(Number.isFinite));
    assert.ok(result.amount >= 0 && result.edge >= 0 && result.edge <= 1);
  }
});

test('flow keeps the caller clock linear within each stroke and supports allocation-free output reuse', () => {
  const out = { amount: 100, edge: 100, direction: 100 };
  assert.equal(traceFlow(.2, 1, 0, .175, out), out);
  assert.ok(Math.abs(out.amount - .4) < 1e-12);
  assert.equal(out.direction, 1);
  assert.equal(traceFlow(1, .2, 1, .175, out), out);
  assert.ok(Math.abs(out.amount - .8) < 1e-12);
  assert.equal(out.direction, -1);
  assert.equal(traceFlow(.6, .6, .5, .5, out), out);
  assert.deepEqual(out, { amount: .6, edge: 0, direction: 0 });
  const first = traceFlow(0, 1, .5, .4), second = traceFlow(0, 1, .5, .4);
  assert.notEqual(first, second, 'Calls without an output object remain independent');
  assert.deepEqual(first, second);
});
