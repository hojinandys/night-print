"""Source-cell integrity, common masks and multi-district intersections."""
import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'pipeline'))
import export_read_study as exporter

HAS_NUMPY = importlib.util.find_spec('numpy') is not None


def save(path, manifest, interaction, payload):
    interaction_path = path / 'assets/interaction/test.json'
    exporter.write_json(interaction_path, interaction)
    manifest['experience']['files'][0].update(sha256=exporter.sha(interaction_path), bytes=interaction_path.stat().st_size)
    payload['source']['interaction_sha256'] = exporter.sha(interaction_path)
    asset = path / 'data/read-study-test.json'
    exporter.write_json(asset, payload, compact=True)
    manifest['read_study']['files'][0].update(sha256=exporter.sha(asset), bytes=asset.stat().st_size)
    exporter.write_json(path / 'data/manifest.json', manifest)


def fixture(path):
    years = [2020, 2021]
    districts = [{'id': 'a', 'name': '첫구'}, {'id': 'b', 'name': '둘째구'}]
    coords = {'system': 'original_relief_world_xy', 'north': '+Y', 'source_crs': 'EPSG:32652',
              'utm_origin': [750, 500], 'utm_to_world_scale': 10 / 1500,
              'rounding_decimal_places': 8, 'boundary_simplification_m': 0}
    cells = [
        {'id': 0, 'row': 0, 'column': 0, 'area_m2': 250000, 'values': [0, 2], 'districts': [{'id': 'a', 'area_m2': 250000, 'share': 1}]},
        {'id': 1, 'row': 0, 'column': 1, 'area_m2': 200000, 'values': [4, 1], 'districts': [{'id': 'a', 'area_m2': 50000, 'share': .25}, {'id': 'b', 'area_m2': 150000, 'share': .75}]},
        {'id': 5, 'row': 1, 'column': 2, 'area_m2': 100000, 'values': [2, 0], 'districts': [{'id': 'b', 'area_m2': 100000, 'share': 1}]},
    ]
    for cell in cells:
        cell['x'] = ((cell['column'] + .5) * 500 - 750) * coords['utm_to_world_scale']
        cell['y'] = (1000 - (cell['row'] + .5) * 500 - 500) * coords['utm_to_world_scale']
    series = lambda values: [{'year': year, 'mean': value} for year, value in zip(years, values)]
    region = {'id': 'test', 'series': series([1000000 / 550000, 700000 / 550000]),
              'districts': [{'id': 'a', 'name': '첫구', 'observed_area_km2': .3, 'series': series([200000 / 300000, 550000 / 300000])},
                            {'id': 'b', 'name': '둘째구', 'observed_area_km2': .25, 'series': series([800000 / 250000, 150000 / 250000])}],
              'interaction_url': 'assets/interaction/test.json', 'read_study_url': 'data/read-study-test.json'}
    provenance = {'series_sha256': 'a' * 64, 'facts_sha256': 'b' * 64, 'boundaries_sha256': 'c' * 64}
    interaction = {'schema': 1, 'region': 'test', 'name': '시험 지역', 'years': years, 'units': 'nW/cm²/sr',
                   'coordinates': coords, 'districts': districts, 'observed_area_km2': .55, 'source': provenance}
    payload = {'schema': 1, 'region': 'test', 'name': '시험 지역', 'years': years, 'units': interaction['units'],
               'coordinates': coords, 'grid': {'rows': 2, 'columns': 3, 'cell_m': 500, 'transform': [500, 0, 0, 0, -500, 1000, 0, 0, 1]},
               'interaction_url': region['interaction_url'], 'districts': districts, 'cells': cells,
               'mask': copy.deepcopy(exporter.MASK), 'magnitude_scale': copy.deepcopy(exporter.MAGNITUDE),
               'context': exporter.build_geography_context('test', coords),
               'source': {**provenance, 'interaction_sha256': ''}}
    manifest = {'years': years, 'units': interaction['units'], 'regions': [region],
                'experience': {'schema': 1, 'files': [{'region': 'test', 'url': region['interaction_url']}]},
                'read_study': {'schema': 1, 'files': [{'region': 'test', 'url': region['read_study_url']}]}}
    save(path, manifest, interaction, payload)
    return manifest, interaction, payload


class SourceCellValidationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.out = Path(self.temp.name)
        self.manifest, self.interaction, self.payload = fixture(self.out)

    def test_valid_zero_values_missing_addresses_and_shared_districts(self):
        self.assertEqual(exporter.validate(self.out)['cells'], 3)
        self.assertEqual([item['id'] for item in self.payload['cells']], [0, 1, 5])
        self.assertEqual(self.payload['cells'][0]['values'][0], 0)
        self.assertEqual(self.payload['cells'][2]['values'][1], 0)
        self.assertEqual([item['share'] for item in self.payload['cells'][1]['districts']], [.25, .75])

    def test_damage_is_rejected_before_json_interpretation(self):
        path = self.out / 'data/read-study-test.json'
        path.write_text(path.read_text() + ' ')
        with self.assertRaisesRegex(ValueError, 'hash mismatch'):
            exporter.validate(self.out)

    def test_resigned_bad_addresses_values_areas_and_semantics_are_rejected(self):
        edits = [
            lambda data: data['cells'].append(copy.deepcopy(data['cells'][0])),
            lambda data: data['cells'][0].update(row=1),
            lambda data: data['cells'][0].update(x=99),
            lambda data: data['cells'][0].update(values=[1]),
            lambda data: data['cells'][0].update(values=[-1, 2]),
            lambda data: data['cells'][0].update(values=[1, 2]),
            lambda data: data['cells'][0].update(area_m2=300000),
            lambda data: data['cells'][1]['districts'][0].update(share=.5),
            lambda data: data['cells'][1]['districts'][0].update(id='unknown'),
            lambda data: data['cells'][1]['districts'].pop(),
            lambda data: data['mask'].update(zero_is_valid=False),
            lambda data: data['magnitude_scale'].update(full_area_delta=10),
            lambda data: data['source'].update(series_sha256='d' * 64),
            lambda data: data['grid'].update(cell_m=1000),
            lambda data: data.update(name='잘못된 지역'),
            lambda data: data.update(years=[2020, 2022]),
        ]
        for edit in edits:
            with self.subTest(edit=edit):
                data = copy.deepcopy(self.payload)
                edit(data)
                save(self.out, self.manifest, self.interaction, data)
                with self.assertRaises(ValueError):
                    exporter.validate(self.out)

    def test_nonfinite_measurements_are_rejected_even_with_a_matching_digest(self):
        for invalid in [float('nan'), float('inf')]:
            data = copy.deepcopy(self.payload)
            data['cells'][0]['values'][0] = invalid
            path = self.out / 'data/read-study-test.json'
            path.write_text(json.dumps(data))
            self.manifest['read_study']['files'][0].update(sha256=exporter.sha(path), bytes=path.stat().st_size)
            exporter.write_json(self.out / 'data/manifest.json', self.manifest)
            with self.assertRaises(ValueError):
                exporter.validate(self.out)

    def test_invalid_descriptors_are_rejected(self):
        self.manifest['read_study']['files'].append(copy.deepcopy(self.manifest['read_study']['files'][0]))
        exporter.write_json(self.out / 'data/manifest.json', self.manifest)
        with self.assertRaises(ValueError):
            exporter.validate(self.out)
        self.manifest['read_study']['files'].pop()
        self.manifest['read_study']['files'][0]['url'] = '../manifest.json'
        exporter.write_json(self.out / 'data/manifest.json', self.manifest)
        with self.assertRaises(ValueError):
            exporter.validate(self.out)

    def test_validation_runs_with_site_packages_disabled(self):
        result = subprocess.run([sys.executable, '-S', str(ROOT / 'pipeline/export_read_study.py'), '--validate', '--out', str(self.out)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)['validated'])


@unittest.skipUnless(HAS_NUMPY, 'Source NPZ build checks require NumPy; publication validation does not.')
class SourceCellBuildTests(unittest.TestCase):
    def setUp(self):
        import numpy as np
        self.np = np
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.project, self.out = root / 'project', root / 'dist'
        self.manifest, self.interaction, self.payload = fixture(self.out)
        processed = self.project / 'data/processed'
        processed.mkdir(parents=True)
        self.series = processed / 'test_series.npz'
        self.values = np.full((2, 2, 3), np.nan, dtype='f4')
        self.common = np.zeros((2, 3), dtype=bool)
        self.weights = np.zeros((2, 3))
        self.district_weights = np.zeros((2, 2, 3))
        for cell in self.payload['cells']:
            row, col = cell['row'], cell['column']
            self.values[:, row, col] = cell['values']
            self.common[row, col] = True
            self.weights[row, col] = cell['area_m2']
            for owner in cell['districts']:
                self.district_weights[0 if owner['id'] == 'a' else 1, row, col] = owner['area_m2']
        self.weights[1, 0] = 50000  # Boundary land excluded from the common observation mask.
        exporter.write_json(processed / 'facts.json', {'years': [2020, 2021], 'cell_m': 500, 'crs': 'EPSG:32652',
                            'regions': {'test': {'districts': [{'code': d['id'], 'name': d['name']} for d in self.payload['districts']]}}})
        exporter.write_json(processed / 'boundaries.geojson', {'type': 'FeatureCollection', 'features': []})
        self.write_source()

    def write_source(self):
        self.np.savez_compressed(self.series, radiance=self.values, common=self.common, weight=self.weights,
                                district_weights=self.district_weights, years=[2020, 2021], transform=self.payload['grid']['transform'])
        self.interaction['source'] = {'series_sha256': exporter.sha(self.series), 'facts_sha256': exporter.sha(self.series.with_name('facts.json')),
                                      'boundaries_sha256': exporter.sha(self.series.with_name('boundaries.geojson'))}
        self.payload['source'].update(self.interaction['source'])
        save(self.out, self.manifest, self.interaction, self.payload)

    def test_build_keeps_exact_values_centers_masks_multi_district_areas_and_existing_assets(self):
        original = copy.deepcopy(self.manifest)
        original.pop('read_study')
        original['regions'][0].pop('read_study_url')
        interaction_hash = exporter.sha(self.out / 'assets/interaction/test.json')
        source_hash = exporter.sha(self.series)
        self.assertEqual(exporter.build(self.project, self.out)['cells'], 3)
        data = exporter.read_json(self.out / 'data/read-study-test.json')
        self.assertEqual(data['cells'], self.payload['cells'])
        self.assertEqual(exporter.sha(self.series), source_hash)
        self.assertEqual(exporter.sha(self.out / 'assets/interaction/test.json'), interaction_hash)
        current = exporter.read_json(self.out / 'data/manifest.json')
        current.pop('read_study')
        current['regions'][0].pop('read_study_url')
        self.assertEqual(current, original)

    def test_changed_source_must_not_be_exported_under_an_existing_publication_hash(self):
        with self.series.open('ab') as stream:
            stream.write(b'changed')
        with self.assertRaisesRegex(ValueError, 'provenance'):
            exporter.build(self.project, self.out)

    def test_source_mask_cannot_claim_a_nonfinite_measurement_as_observed(self):
        self.values[1, 0, 0] = self.np.nan
        self.write_source()
        with self.assertRaisesRegex(ValueError, 'finite nonnegative'):
            exporter.build(self.project, self.out)

    def test_all_six_published_cell_arrays_match_their_verified_original_npz_when_available(self):
        pairs = [(ROOT / 'dist', ROOT / '.runtime/staging/edition-2023-a7b85952'),
                 (ROOT / 'dist/recent', ROOT / '.runtime/staging/recent-2026-10-f4e84761')]
        if not all((stage / 'data/processed/facts.json').is_file() for _, stage in pairs):
            self.skipTest('Local original source packages are not installed in this environment.')
        checked = 0
        for out, stage in pairs:
            manifest = exporter.read_json(out / 'data/manifest.json')
            exporter.validate(out)
            for region in manifest['regions']:
                data = exporter.read_json(out / region['read_study_url'])
                source = stage / 'data/processed' / (region['id'] + '_series.npz')
                self.assertEqual(exporter.sha(source), data['source']['series_sha256'])
                with self.np.load(source, allow_pickle=False) as archive:
                    arrays = {key: archive[key] for key in ('radiance', 'common', 'weight', 'years', 'transform', 'district_weights')}
                    expected = self.np.flatnonzero(arrays['common'] & (arrays['weight'] > 0)).tolist()
                    self.assertEqual([cell['id'] for cell in data['cells']], expected)
                    self.assertEqual(data['years'], arrays['years'].tolist())
                    transform = arrays['transform']
                    origin_x, origin_y = data['coordinates']['utm_origin']
                    scale = data['coordinates']['utm_to_world_scale']
                    for cell in data['cells']:
                        row, col = cell['row'], cell['column']
                        self.np.testing.assert_array_equal(cell['values'], arrays['radiance'][:, row, col].astype('f8'))
                        self.assertEqual(cell['area_m2'], float(arrays['weight'][row, col]))
                        self.assertEqual(cell['x'], float((transform[2] + (col + .5) * 500 - origin_x) * scale))
                        self.assertEqual(cell['y'], float((transform[5] - (row + .5) * 500 - origin_y) * scale))
                        expected_owners = {district['id']: float(arrays['district_weights'][i, row, col])
                                           for i, district in enumerate(data['districts']) if arrays['district_weights'][i, row, col] > 0}
                        self.assertEqual({item['id']: item['area_m2'] for item in cell['districts']}, expected_owners)
                checked += 1
        self.assertEqual(checked, 6)


if __name__ == '__main__':
    unittest.main()
