import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { districtAtPoint } from '../dist/gallery-geography.mjs';

const square = (left, bottom, right, top) => [[left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]];
const district = (id, outer, holes = []) => ({ id, name: `구역 ${id}`, polygons: [{ outer, holes }] });
const interaction = districts => ({ coordinates: { system: 'original_relief_world_xy', north: '+Y' }, districts });

test('district identity follows the original north-up polygon and never the closest label', () => {
  const source = interaction([district('north', square(-1, 1, 1, 3)), district('south', square(-1, -3, 1, -1))]);
  assert.deepEqual(districtAtPoint(source, 0, 2), { id: 'north', name: '구역 north' });
  assert.deepEqual(districtAtPoint(source, 0, -2), { id: 'south', name: '구역 south' });
  assert.equal(districtAtPoint(source, 0, 0), null); assert.equal(districtAtPoint(source, 2, 2), null);
});

test('separate islands stay separate and hole interiors stay outside regardless of ring winding', () => {
  const island = district('a', square(0, 0, 4, 4), [square(1, 1, 3, 3)]);
  island.polygons.push({ outer: square(8, 0, 9, 1), holes: [] });
  const source = interaction([island]), expected = { id: 'a', name: '구역 a' };
  assert.deepEqual(districtAtPoint(source, .5, .5), expected);
  assert.deepEqual(districtAtPoint(source, 8.5, .5), expected);
  assert.equal(districtAtPoint(source, 2, 2), null); assert.equal(districtAtPoint(source, 6, .5), null);
  assert.deepEqual(districtAtPoint(source, 1, 2), expected, 'Hole edge belongs to the polygon boundary');
  for (const polygon of island.polygons) { polygon.outer.reverse(); polygon.holes.forEach(hole => hole.reverse()); }
  assert.deepEqual(districtAtPoint(source, .5, .5), expected); assert.equal(districtAtPoint(source, 2, 2), null);
});

test('shared edges, corners and overlaps choose a deterministic string ID', () => {
  const a = district('11', square(0, 0, 1, 1)), b = district('22', square(1, 0, 2, 1));
  for (const order of [[a, b], [b, a]]) {
    const source = interaction(order);
    assert.deepEqual(districtAtPoint(source, 1, .5), { id: '11', name: '구역 11' });
    assert.equal(districtAtPoint(source, 1, 1).id, '11');
    assert.equal(districtAtPoint(source, 1 + 1e-6, .5).id, '22');
    assert.equal(districtAtPoint(source, 1 - 1e-6, .5).id, '11');
  }
  const overlapping = interaction([district('22', square(0, 0, 2, 2)), district('11', square(1, 1, 3, 3))]);
  assert.equal(districtAtPoint(overlapping, 1.5, 1.5).id, '11');
  assert.equal(districtAtPoint(interaction([district(11110, square(0, 0, 1, 1))]), .5, .5).id, '11110');
});

test('nonfinite coordinates, wrong frames and malformed polygons cannot fabricate a district', () => {
  const valid = interaction([district('a', square(0, 0, 2, 2))]);
  for (const value of [NaN, Infinity, -Infinity, null, undefined, '1']) {
    assert.equal(districtAtPoint(valid, value, 1), null); assert.equal(districtAtPoint(valid, 1, value), null);
  }
  for (const source of [null, {}, { districts: valid.districts }, { ...valid, coordinates: { system: 'EPSG:4326' } },
    { ...valid, coordinates: { system: 'original_relief_world_xy', north: '-Y' } }]) assert.equal(districtAtPoint(source, 1, 1), null);
  for (const outer of [null, [], [[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 0], [2, 0], [0, 0]],
    [[0, 0], [2, 0], [NaN, 2], [0, 2], [0, 0]]]) assert.equal(districtAtPoint(interaction([district('a', outer)]), 1, 1), null);
  const brokenHole = district('a', square(0, 0, 2, 2), [[[.5, .5], [1.5, .5], [NaN, 1.5], [.5, .5]]]);
  assert.equal(districtAtPoint(interaction([brokenHole]), 1, 1), null, 'A malformed hole is never silently filled');
  const duplicate = interaction([district('a', square(0, 0, 2, 2)), district('a', square(0, 0, 2, 2))]);
  assert.equal(districtAtPoint(duplicate, 1, 1), null);
});

test('identity lookup is source-immutable and independent of observation availability or values', () => {
  const source = interaction([district('a', square(0, 0, 2, 2))]);
  source.observed = []; source.missing = [{ outer: square(0, 0, 2, 2), holes: [] }];
  const before = structuredClone(source), result = districtAtPoint(source, 1, 1);
  assert.deepEqual(result, { id: 'a', name: '구역 a' }); result.name = 'changed';
  assert.deepEqual(source, before); assert.equal(districtAtPoint(source, 1, 1).name, '구역 a');
  assert.deepEqual(Object.keys(districtAtPoint(source, 1, 1)), ['id', 'name']);
});

test('all published anchors identify their actual districts and every island outline remains selectable', () => {
  let anchors = 0, interactionAnchors = 0, components = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const source = JSON.parse(readFileSync(new URL(region.interaction_url, root))), before = JSON.stringify(source);
      for (const anchor of region.webgl.district_anchors) {
        assert.deepEqual(districtAtPoint(source, anchor.xyz[0], anchor.xyz[1]), { id: String(anchor.id), name: anchor.name }, `${edition} ${region.id} ${anchor.name} WebGL anchor`);
        anchors++;
      }
      for (const entry of source.districts) {
        assert.deepEqual(districtAtPoint(source, ...entry.anchor), { id: String(entry.id), name: entry.name }, `${edition} ${region.id} ${entry.name} interaction anchor`);
        interactionAnchors++;
        const isolated = { ...source, districts: [entry] };
        for (const polygon of entry.polygons) {
          const a = polygon.outer[0], b = polygon.outer.find(point => point[0] !== a[0] || point[1] !== a[1]);
          assert.ok(b);
          assert.equal(districtAtPoint(isolated, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2)?.id, String(entry.id), `${edition} ${region.id} ${entry.name} original island edge`);
          components++;
        }
      }
      assert.equal(districtAtPoint(source, 100, 100), null);
      assert.equal(JSON.stringify(source), before);
    }
  }
  assert.equal(anchors, 86); assert.equal(interactionAnchors, 86); assert.equal(components, 150);
});
