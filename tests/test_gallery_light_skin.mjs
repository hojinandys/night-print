import test from 'node:test';
import assert from 'node:assert/strict';
import { createSurfaceSequence, sampleSurfaceMotion } from '../dist/gallery-surface.mjs';
import { sampleLightSkin, LIGHT_SKIN_DISPLAY } from '../dist/gallery-light-skin.mjs';

const base = { xy: new Float32Array([0,0,1,0,1,1,0,1,5,5]), faces: new Uint32Array([0,1,2,3]) };
const triangles = [0,1,2,0,2,3];
const frame = z => ({ z, triangles });
const sequence = () => createSurfaceSequence(base, [frame([1,4,2,3,null]), frame([1.04,3.96,2,2.8,null])]);
const sample = (motion, t, out) => sampleLightSkin(motion, t, sampleSurfaceMotion(motion, t), out);
const values = (field, channel) => Array.from(field).filter((_, i) => i % 3 === channel);

test('light skins preserve source geometry and observed body while carrying only the correct change sign', () => {
  const model = sequence(), motion = model.motions[0], original = structuredClone(model);
  const body = sampleSurfaceMotion(motion, .5), originalBody = structuredClone(body);
  const skin = sampleLightSkin(motion, .5, body);
  assert.equal(skin.mode, 'skin');
  assert.deepEqual(values(skin.gainField, 2), [1,0,0,0,0]);
  assert.deepEqual(values(skin.lossField, 2), [0,-1,0,-1,0]);
  assert.ok(skin.gainField[1] > 0 && skin.lossField[4] > 0 && skin.lossField[10] > 0);
  for (const field of [skin.gainField, skin.lossField]) {
    assert.deepEqual(Array.from(field.slice(6,9)), [0,0,0], 'An unchanged place has no skin');
    assert.deepEqual(Array.from(field.slice(12,15)), [0,0,0], 'A missing observation has no skin');
  }
  for (const positions of [skin.gainPositions, skin.lossPositions]) {
    for (let i = 0; i < motion.count; i++) {
      assert.equal(positions[i*3], motion.from.positions[i*3]);
      assert.equal(positions[i*3+1], motion.from.positions[i*3+1]);
    }
  }
  assert.deepEqual(body, originalBody);
  assert.deepEqual(model, original);
  assert.notEqual(skin.gainPositions.buffer, skin.lossPositions.buffer);
  assert.notEqual(skin.gainPositions.buffer, body.positions.buffer);
  assert.notEqual(skin.gainField.buffer, skin.lossField.buffer);
});

test('visible skins grow monotonically within fixed artistic lift caps and vanish exactly at observations', () => {
  const motion = sequence().motions[0];
  let previousGain = -Infinity, previousLoss = -Infinity;
  for (let step = 0; step <= 200; step++) {
    const t = step / 200, body = sampleSurfaceMotion(motion, t), skin = sampleLightSkin(motion, t, body);
    assert.ok(skin.gainPositions[2] >= previousGain); previousGain = skin.gainPositions[2];
    assert.ok(skin.lossPositions[5] >= previousLoss); previousLoss = skin.lossPositions[5];
    for (let i = 0; i < motion.count; i++) {
      const rise = skin.gainPositions[i*3+2] - body.z[i];
      assert.ok(rise >= -1e-6 && rise <= LIGHT_SKIN_DISPLAY.gainLift + 1e-6);
      if (motion.loss[i] > 0) {
        const lift = skin.lossPositions[i*3+2] - motion.from.z[i];
        assert.ok(lift >= -1e-6 && lift <= LIGHT_SKIN_DISPLAY.lossLift + 1e-6);
      }
      for (const field of [skin.gainField, skin.lossField]) assert.ok(field[i*3+1] >= 0 && field[i*3+1] <= 1);
    }
    if (t === 0 || t === 1) {
      assert.ok(values(skin.gainField, 1).every(v => v === 0));
      assert.ok(values(skin.lossField, 1).every(v => v === 0));
    }
  }
  // Hidden endpoint geometry remains lifted; it never visibly falls back to
  // its origin before reset. The body itself already equals the source data.
  const last = sample(motion, 1);
  assert.ok(last.gainPositions[2] > motion.to.z[0]);
  assert.ok(last.lossPositions[5] > motion.from.z[1]);
});

test('withdrawal erodes weaker change first and never returns after its onset', () => {
  const motion = sequence().motions[0];
  let weak = Infinity, strong = Infinity;
  for (let step = 25; step <= 100; step++) {
    const skin = sample(motion, step / 100), nextWeak = skin.lossField[4], nextStrong = skin.lossField[10];
    assert.ok(nextWeak <= weak); assert.ok(nextStrong <= strong);
    weak = nextWeak; strong = nextStrong;
  }
  const late = sample(motion, .75);
  assert.equal(late.lossField[4], 0, 'The weaker remnant has already withdrawn');
  assert.ok(late.lossField[10] > 0, 'The stronger remnant remains until later');
});

test('reused skins are deterministic and incompatible coverage clears every render buffer', () => {
  const model = sequence(), motion = model.motions[0], out = sample(motion, .4);
  const buffers = [out.gainPositions, out.lossPositions, out.gainField, out.lossField];
  const expected = structuredClone(sample(motion, .73));
  sample(motion, .1, out); sample(motion, .73, out);
  assert.deepEqual(out, expected);
  assert.deepEqual([out.gainPositions, out.lossPositions, out.gainField, out.lossField], buffers,
    'The original reusable arrays now hold the latest values');
  assert.equal(out.gainPositions, buffers[0]); assert.equal(out.lossPositions, buffers[1]);
  assert.equal(out.gainField, buffers[2]); assert.equal(out.lossField, buffers[3]);
  const crossfade = sampleLightSkin({ ...motion, compatible: false }, .5, { mode: 'crossfade' }, out);
  assert.equal(crossfade, out); assert.equal(crossfade.mode, 'none'); assert.equal(crossfade.count, 0);
  for (const key of ['gainPositions','lossPositions','gainField','lossField']) assert.equal(crossfade[key], null);
  assert.deepEqual(sample(motion, .73, out), expected);
  assert.equal(sampleLightSkin(motion, NaN, sampleSurfaceMotion(motion,.5), out).mode, 'none');
});
