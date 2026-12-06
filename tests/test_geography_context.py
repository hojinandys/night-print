"""Pinned reference geography stays independent of observation values."""
import copy
import gzip
import hashlib
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'pipeline'))
import geography_context as context


class GeographyContextTests(unittest.TestCase):
    def test_published_provenance_matches_retained_original_downloads(self):
        source = json.loads(context.SOURCE.read_text())
        for dataset in source['source']['datasets']:
            raw = gzip.decompress((ROOT / 'evidence/geography-context' / f"osm-{dataset['name']}.json.gz").read_bytes())
            self.assertEqual(hashlib.sha256(raw).hexdigest(), dataset['sha256'])
            self.assertEqual(json.loads(raw)['osm3s']['timestamp_osm_base'], dataset['timestamp_osm_base'])

    def test_all_published_coordinate_frames_recover_same_original_ground_positions(self):
        source = json.loads(context.SOURCE.read_text())
        for edition in ['dist', 'dist/recent']:
            for rid in ['seoul', 'busan', 'jeju']:
                coords = json.loads((ROOT / edition / 'assets/interaction' / f'{rid}.json').read_text())['coordinates']
                result = context.build(rid, coords)
                context.validate(result, rid, coords)
                self.assertEqual(len(result['lines']), len(source['regions'][rid]))
                for original, transformed in zip(source['regions'][rid], result['lines']):
                    self.assertEqual(original['id'], transformed['id'])
                    self.assertEqual(original['source_ids'], transformed['source_ids'])
                    for p, q in zip(original['points'], transformed['points']):
                        for i in [0, 1]:
                            self.assertAlmostEqual(q[i] / coords['utm_to_world_scale'] + coords['utm_origin'][i], p[i], places=3)

    def test_changed_geometry_or_attribution_is_rejected(self):
        coords = {'source_crs': 'EPSG:32652', 'utm_origin': [321250, 4159250], 'utm_to_world_scale': 10 / 38500}
        valid = context.build('seoul', coords)
        for change in [lambda v: v['lines'][0]['points'][0].__setitem__(0, 0),
                       lambda v: v['source'].update(attribution=''),
                       lambda v: v['lines'].clear()]:
            broken = copy.deepcopy(valid)
            change(broken)
            with self.assertRaises(ValueError):
                context.validate(broken, 'seoul', coords)

    def test_rivers_and_coasts_are_distinct_and_not_water_polygons(self):
        source = json.loads(context.SOURCE.read_text())
        self.assertEqual({line['name'] for line in source['regions']['seoul']}, {'한강'})
        self.assertEqual({line['name'] for line in source['regions']['busan'] if line['kind'] == 'river'}, {'낙동강'})
        self.assertTrue(all(line['kind'] == 'coast' for line in source['regions']['jeju']))
        self.assertTrue(all(len(line['points']) >= 2 and line['source_ids'] for lines in source['regions'].values() for line in lines))
        self.assertIn('실제 물의 폭', source['note'])


if __name__ == '__main__':
    unittest.main()
