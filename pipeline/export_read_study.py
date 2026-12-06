"""Export original 500 m observation cells for the independent reading study.

Build imports NumPy lazily. Publication validation needs only the standard
library. Display-interpolated relief vertices are never treated as source cells.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
from geography_context import build as build_geography_context, validate as validate_geography_context


MASK = {'kind': 'fixed_common_observation_area', 'excluded': 'omitted', 'zero_is_valid': True}
MAGNITUDE = {'transform': 'continuous_piecewise_width_with_reciprocal_tail', 'neutral_delta': .5,
             'knots': [[.5, 0], [1, .22], [2, .30], [5, .43], [10, .55], [20, .65]],
             'tail': {'from_delta': 20, 'from_width': .65, 'asymptotic_width': .82, 'scale_delta': 80},
             'hard_value_clipping': False, 'proportional_area': False}


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_json(path, value, compact=False):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False,
                                   separators=(',', ':') if compact else None,
                                   indent=None if compact else 2) + '\n', encoding='utf-8')
    temporary.replace(path)


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def integer(value):
    return isinstance(value, int) and not isinstance(value, bool)


def close(a, b, message, *, tolerance=1e-7):
    if not finite(a) or not finite(b) or not math.isclose(a, b, rel_tol=1e-9, abs_tol=tolerance):
        raise ValueError(message)


def checked_path(out, url, prefix):
    if not isinstance(url, str):
        raise ValueError('Missing cell-study asset URL.')
    path = (out / url).resolve()
    if not path.is_relative_to(out / prefix) or not path.is_file():
        raise ValueError('Missing or unsafe cell-study asset path.')
    return path


def published_interaction(out, manifest, region):
    records = manifest.get('experience', {}).get('files', [])
    records = [item for item in records if item.get('region') == region['id']]
    if len(records) != 1 or records[0].get('url') != region.get('interaction_url'):
        raise ValueError('Missing or duplicate published interaction descriptor.')
    descriptor = records[0]
    path = checked_path(out, descriptor['url'], 'assets/interaction')
    if sha(path) != descriptor.get('sha256') or path.stat().st_size != descriptor.get('bytes'):
        raise ValueError('Published interaction hash mismatch.')
    return read_json(path), descriptor['sha256']


def build(project, out):
    import numpy as np

    project, out = Path(project).resolve(), Path(out).resolve()
    manifest_path = out / 'data/manifest.json'
    manifest = read_json(manifest_path)
    facts_path, boundary_path = (project / 'data/processed' / name for name in ('facts.json', 'boundaries.geojson'))
    facts = read_json(facts_path)
    years = manifest['years']
    if facts['years'] != years or facts['cell_m'] != 500 or facts['crs'] != 'EPSG:32652':
        raise ValueError('Cell source edition or metric grid differs from publication.')
    descriptors = []
    for region in manifest['regions']:
        rid = region['id']
        interaction, interaction_hash = published_interaction(out, manifest, region)
        series_path = project / 'data/processed' / f'{rid}_series.npz'
        hashes = {'series_sha256': sha(series_path), 'facts_sha256': sha(facts_path),
                  'boundaries_sha256': sha(boundary_path)}
        if any(interaction['source'].get(key) != value for key, value in hashes.items()):
            raise ValueError(f'{rid}: processed source differs from the published interaction provenance.')
        with np.load(series_path, allow_pickle=False) as data:
            values, common, weights = data['radiance'], data['common'], data['weight']
            district_weights, transform = data['district_weights'], data['transform']
            if data['years'].tolist() != years or common.ndim != 2 or values.shape != (len(years), *common.shape):
                raise ValueError('Cell observation dimensions or years are inconsistent.')
            if (weights.shape != common.shape or not np.isin(common, [0, 1]).all()
                    or not np.isfinite(weights).all() or (weights < 0).any()
                    or transform.shape != (9,) or not np.isfinite(transform).all()):
                raise ValueError('Invalid source coverage or affine transform.')
            rows, columns = common.shape
            districts = [{'id': str(item['code']), 'name': item['name']}
                         for item in facts['regions'][rid]['districts']]
            if (district_weights.shape != (len(districts), rows, columns)
                    or not np.isfinite(district_weights).all() or (district_weights < 0).any()
                    or districts != [{'id': item['id'], 'name': item['name']} for item in interaction['districts']]):
                raise ValueError('District weights differ from the published district order.')
            selected = common.astype(bool) & (weights > 0)
            if not selected.any() or not np.isfinite(values[:, selected]).all() or (values[:, selected] < 0).any():
                raise ValueError('Observed cells require finite nonnegative measurements in every year.')
            if not np.allclose(district_weights[:, selected].sum(axis=0), weights[selected], rtol=1e-9, atol=1):
                raise ValueError('District areas do not partition the observed cells.')
            coordinates = interaction['coordinates']
            origin_x, origin_y = coordinates['utm_origin']
            scale = coordinates['utm_to_world_scale']
            cells = []
            for row, column in zip(*np.nonzero(selected)):
                row, column = int(row), int(column)
                area = float(weights[row, column])
                utm_x = transform[0] * (column + .5) + transform[1] * (row + .5) + transform[2]
                utm_y = transform[3] * (column + .5) + transform[4] * (row + .5) + transform[5]
                owners = [{'id': district['id'], 'area_m2': float(district_weights[i, row, column]),
                           'share': float(district_weights[i, row, column]) / area}
                          for i, district in enumerate(districts) if district_weights[i, row, column] > 0]
                cells.append({'id': row * columns + column, 'row': row, 'column': column,
                              'x': float((utm_x - origin_x) * scale), 'y': float((utm_y - origin_y) * scale),
                              'area_m2': area, 'values': [float(value) for value in values[:, row, column]],
                              'districts': owners})
            payload = {'schema': 1, 'region': rid, 'name': interaction['name'], 'years': years,
                       'units': manifest['units'], 'coordinates': coordinates,
                       'grid': {'rows': rows, 'columns': columns, 'cell_m': 500, 'transform': transform.tolist()},
                       'interaction_url': region['interaction_url'], 'districts': districts,
                       'cells': cells, 'mask': MASK, 'magnitude_scale': MAGNITUDE,
                       'notes': {'measurement': '원 관측을 500m 격자로 집계한 복사휘도입니다. 3D 표시 정점의 보간값이 아닙니다.',
                                 'districts': '한 셀은 여러 행정구와 겹칠 수 있습니다. share는 셀의 지역 경계 내 면적 대비 비율입니다. 각 조각은 동일한 500m 셀 평균을 공유하며 별도 측정값이 아닙니다.',
                                 'center': 'x/y는 원 격자의 실제 중심입니다. 경계에 걸친 셀의 중심이 행정 경계 밖에 있을 수 있습니다.',
                                 'missing': '생략된 셀은 이 판의 공통 관측에서 제외됐습니다. 실제 관측값 0과 다릅니다.',
                                 'magnitude': '모든 지역·시점·비교기간에 같은 연속 크기 척도를 씁니다. 절댓값 0.5 초과부터 폭이 연속적으로 커지며 20 초과 값도 하나의 크기로 자르지 않습니다. 1·5·10·20·100은 구간이 아닌 읽기용 기준값입니다. 폭은 최대 셀 간격의 82%에 점근하며, 면적 정비례가 아닙니다. ±0.5는 감상 기준이며 측정오차나 통계적 유의성 기준이 아닙니다.'},
                       'context': build_geography_context(rid, coordinates),
                       'source': {**hashes, 'interaction_sha256': interaction_hash}}
        destination = out / 'data' / f'read-study-{rid}.json'
        write_json(destination, payload, compact=True)
        url = destination.relative_to(out).as_posix()
        region['read_study_url'] = url
        descriptors.append({'region': rid, 'url': url, 'sha256': sha(destination), 'bytes': destination.stat().st_size})
    manifest['read_study'] = {'schema': 1, 'files': descriptors}
    write_json(manifest_path, manifest)
    return validate(out)


def validate(out):
    """Validate published source-cell values/weights using JSON and stdlib only."""
    out = Path(out).resolve()
    manifest = read_json(out / 'data/manifest.json')
    metadata = manifest.get('read_study')
    if not isinstance(metadata, dict) or metadata.get('schema') != 1:
        raise ValueError('Missing source-cell study metadata.')
    descriptors = metadata.get('files', [])
    regions = manifest['regions']
    if (len(descriptors) != len(regions) or len({item.get('region') for item in descriptors}) != len(descriptors)
            or {item.get('region') for item in descriptors} != {region['id'] for region in regions}):
        raise ValueError('Source-cell study region descriptors are incomplete or duplicated.')
    years = manifest['years']
    if not years or any(not integer(year) for year in years) or years != sorted(set(years)):
        raise ValueError('Invalid cell-study observation years.')
    total_cells = 0
    for region in regions:
        rid = region['id']
        descriptor = next(item for item in descriptors if item['region'] == rid)
        if descriptor.get('url') != region.get('read_study_url') or descriptor['url'] != f'data/read-study-{rid}.json':
            raise ValueError('Cell-study URL differs from its region.')
        path = checked_path(out, descriptor['url'], 'data')
        if sha(path) != descriptor.get('sha256') or path.stat().st_size != descriptor.get('bytes'):
            raise ValueError('Cell-study asset hash mismatch.')
        data = read_json(path)
        interaction, interaction_hash = published_interaction(out, manifest, region)
        if (data.get('schema') != 1 or data.get('region') != rid or data.get('name') != interaction['name'] or data.get('years') != years
                or data.get('units') != manifest['units'] or data.get('interaction_url') != region['interaction_url']
                or data.get('coordinates') != interaction['coordinates'] or data.get('mask') != MASK
                or data.get('magnitude_scale') != MAGNITUDE):
            raise ValueError('Cell-study identity, coordinate, observation mask or scale differs.')
        expected_source = {**interaction['source'], 'interaction_sha256': interaction_hash}
        if data.get('source') != expected_source:
            raise ValueError('Cell-study provenance differs from its published observation edition.')
        coordinates, grid = data['coordinates'], data['grid']
        validate_geography_context(data.get('context'), rid, coordinates)
        rows, columns, transform = grid['rows'], grid['columns'], grid['transform']
        if (not integer(rows) or not integer(columns) or rows <= 0 or columns <= 0 or grid.get('cell_m') != 500
                or not isinstance(transform, list) or len(transform) != 9 or not all(map(finite, transform))
                or [transform[i] for i in (0, 1, 3, 4, 6, 7, 8)] != [500, 0, 0, -500, 0, 0, 1]):
            raise ValueError('Cell-study grid is not the original north-up 500m affine grid.')
        if coordinates.get('source_crs') != 'EPSG:32652' or coordinates.get('north') != '+Y':
            raise ValueError('Cell-study CRS or north convention differs.')
        scale = coordinates['utm_to_world_scale']
        origin_x, origin_y = coordinates['utm_origin']
        close(scale, 10 / max(rows * 500, columns * 500), 'Cell-study world scale differs.', tolerance=1e-14)
        close(origin_x, transform[2] + columns * 250, 'Cell-study X origin differs.')
        close(origin_y, transform[5] - rows * 250, 'Cell-study Y origin differs.')
        expected_districts = [{'id': item['id'], 'name': item['name']} for item in interaction['districts']]
        if data.get('districts') != expected_districts or len({item['id'] for item in expected_districts}) != len(expected_districts):
            raise ValueError('Cell-study district identity differs.')
        cells = data.get('cells')
        if not isinstance(cells, list) or not cells:
            raise ValueError('No valid source cells were published.')
        seen, area = set(), 0.0
        sums = [0.0] * len(years)
        district_areas = {item['id']: 0.0 for item in expected_districts}
        district_sums = {item['id']: [0.0] * len(years) for item in expected_districts}
        for cell in cells:
            row, column, index = cell['row'], cell['column'], cell['id']
            if (not all(map(integer, (row, column, index))) or not 0 <= row < rows or not 0 <= column < columns
                    or index != row * columns + column or index in seen):
                raise ValueError('Duplicate or invalid original cell address.')
            seen.add(index)
            close(cell['x'], (transform[2] + (column + .5) * 500 - origin_x) * scale, 'Cell X coordinate is not its original center.')
            close(cell['y'], (transform[5] - (row + .5) * 500 - origin_y) * scale, 'Cell Y coordinate is not its original center.')
            weight, values = cell['area_m2'], cell['values']
            if (not finite(weight) or not 0 < weight <= 250000.000001 or not isinstance(values, list)
                    or len(values) != len(years) or any(not finite(v) or v < 0 for v in values)):
                raise ValueError('Invalid observed cell values or boundary-intersection area.')
            owners = cell['districts']
            if not isinstance(owners, list) or not owners or len({item['id'] for item in owners}) != len(owners):
                raise ValueError('Missing or duplicated cell district intersections.')
            owner_area = 0.0
            for owner in owners:
                did, owned, share = owner['id'], owner['area_m2'], owner['share']
                if did not in district_areas or not finite(owned) or owned <= 0 or not finite(share) or not 0 < share <= 1.00001:
                    raise ValueError('Invalid cell district intersection.')
                close(share, owned / weight, 'Cell district share differs from its area.', tolerance=1e-10)
                owner_area += owned
                district_areas[did] += owned
                for i, value in enumerate(values):
                    district_sums[did][i] += owned * value
            close(owner_area, weight, 'Cell district intersections do not partition its area.', tolerance=1)
            area += weight
            for i, value in enumerate(values):
                sums[i] += weight * value
        close(area / 1e6, interaction['observed_area_km2'], 'Cell area differs from the published common mask.', tolerance=2e-8)
        originals = {item['year']: item for item in region['series']}
        if set(originals) != set(years) or len(region['series']) != len(years):
            raise ValueError('Published regional observation years are inconsistent.')
        for i, year in enumerate(years):
            close(sums[i] / area, originals[year]['mean'], 'Cell values differ from the published regional mean.')
        for district in region['districts']:
            did = str(district['id'])
            if did not in district_areas:
                raise ValueError('Missing published district in cell data.')
            close(district_areas[did] / 1e6, district['observed_area_km2'], 'Cell district area differs.', tolerance=2e-8)
            if district_areas[did] <= 0:
                continue
            entries = {item['year']: item for item in district['series']}
            if set(entries) != set(years) or len(district['series']) != len(years):
                raise ValueError('Published district years are inconsistent.')
            for i, year in enumerate(years):
                close(district_sums[did][i] / district_areas[did], entries[year]['mean'], 'Cell values differ from the published district mean.')
        total_cells += len(cells)
    return {'validated': True, 'regions': len(regions), 'cells': total_cells,
            'cell_m': 500, 'years': years}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--validate', action='store_true')
    args = parser.parse_args()
    if not args.validate and args.project is None:
        parser.error('--project is required when exporting.')
    print(json.dumps(validate(args.out) if args.validate else build(args.project, args.out), ensure_ascii=False, indent=2))
