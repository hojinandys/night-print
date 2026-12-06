"""Create the pinned, non-measurement geographic reference layer from OSM.

The art's observation pipeline never downloads this background automatically.
To review a new background, download with --download then regenerate and inspect.
River ways are centre lines, not water boundaries; no width is inferred.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import gzip
from pathlib import Path
from datetime import datetime, timezone

ENDPOINT = 'https://ovp.dresel.systems/api-as/interpreter'
QUERIES = {
    'rivers': '[out:json][timeout:25];(way[waterway=river][name="한강"](37.40,126.70,37.72,127.23);way[waterway=river][name="낙동강"](34.92,128.72,35.42,129.08););out geom;',
    'coasts': '[out:json][timeout:30];(way[natural=coastline](34.95,128.75,35.40,129.35);way[natural=coastline](33.15,126.10,33.60,127.00););out geom;',
}
SIMPLIFICATION_M = 30


def build(raw_dir, dist, output, retrieved_date=None):
    from pyproj import Transformer
    from shapely.geometry import LineString, Polygon
    from shapely.ops import unary_union
    transform = Transformer.from_crs('EPSG:4326', 'EPSG:32652', always_xy=True)
    raw_dir, dist, output = map(Path, (raw_dir, dist, output))
    def read_raw(key):
        path = raw_dir / f'osm-{key}.json'
        return path.read_bytes() if path.exists() else gzip.decompress(path.with_suffix('.json.gz').read_bytes())
    raw_sources = {key: read_raw(key) for key in QUERIES}
    documents = {key: json.loads(raw) for key, raw in raw_sources.items()}
    source = {'attribution': '© OpenStreetMap contributors',
              'url': 'https://www.openstreetmap.org/copyright',
              'license': 'ODbL 1.0', 'license_url': 'https://opendatacommons.org/licenses/odbl/1-0/',
              'endpoint': ENDPOINT, 'retrieved_date': retrieved_date or datetime.now(timezone.utc).date().isoformat(),
              'datasets': [{'name': key, 'query': query,
                            'timestamp_osm_base': documents[key]['osm3s']['timestamp_osm_base'],
                            'sha256': hashlib.sha256(raw_sources[key]).hexdigest()}
                           for key, query in QUERIES.items()],
              'processing': 'WGS84 → EPSG:32652; city boundary + 1000 m buffer; Douglas–Peucker 30 m; 0.01 m rounding.',
              'simplification_m': SIMPLIFICATION_M}
    regions = {}
    for region in ['seoul', 'busan', 'jeju']:
        interaction = json.loads((dist / 'assets/interaction' / f'{region}.json').read_text())
        coords = interaction['coordinates']
        ox, oy = coords['utm_origin']; scale = coords['utm_to_world_scale']
        def ground(ring):
            return [(p[0] / scale + ox, p[1] / scale + oy) for p in ring]
        clip = unary_union([Polygon(ground(polygon['outer']), [ground(ring) for ring in polygon.get('holes', [])])
                            for polygon in interaction['polygons']]).buffer(1000)
        lines = []
        for key, document in documents.items():
            if region == 'seoul' and key == 'coasts':
                continue
            for element in document['elements']:
                if element.get('type') != 'way' or len(element.get('geometry', [])) < 2:
                    continue
                tags = element.get('tags', {})
                if key == 'rivers' and tags.get('name') != {'seoul': '한강', 'busan': '낙동강'}.get(region):
                    continue
                raw_line = LineString([transform.transform(point['lon'], point['lat']) for point in element['geometry']])
                geometry = raw_line.intersection(clip)
                if geometry.is_empty:
                    continue
                parts = [geometry] if geometry.geom_type == 'LineString' else list(geometry.geoms)
                for index, part in enumerate(parts):
                    if part.geom_type != 'LineString' or part.length < 60:
                        continue
                    part = part.simplify(SIMPLIFICATION_M, preserve_topology=True)
                    anchor = part.interpolate(.5, normalized=True)
                    lines.append({'id': f"osm-way-{element['id']}-{index}",
                                  'source_ids': [element['id']],
                                  'name': tags['name'] if key == 'rivers' else '해안선',
                                  'kind': 'river' if key == 'rivers' else 'coast',
                                  'points': [[round(x, 2), round(y, 2)] for x, y in part.coords],
                                  'anchor': [round(anchor.x, 2), round(anchor.y, 2)]})
        regions[region] = lines
    data = {'schema': 1, 'crs': 'EPSG:32652', 'source': source,
            'note': '위치 참고용 지형입니다. 강은 중심선이며 실제 물의 폭이나 야간광 관측값을 뜻하지 않습니다. 해안은 관측 연도별 해안 복원이 아닌 참고 지도입니다.',
            'regions': regions}
    output.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    return {rid: {'lines': len(lines), 'vertices': sum(len(line['points']) for line in lines)} for rid, lines in regions.items()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input-dir', required=True)
    parser.add_argument('--dist', default='dist')
    parser.add_argument('--out', default=str(Path(__file__).with_name('geography_context_source.json')))
    parser.add_argument('--download', action='store_true')
    parser.add_argument('--retrieved-date', help='Original download date when regenerating a saved response.')
    args = parser.parse_args()
    if args.download:
        import requests
        Path(args.input_dir).mkdir(parents=True, exist_ok=True)
        for key, query in QUERIES.items():
            response = requests.post(ENDPOINT, data={'data': query}, timeout=45)
            response.raise_for_status()
            (Path(args.input_dir) / f'osm-{key}.json').write_bytes(response.content)
    print(json.dumps(build(args.input_dir, args.dist, args.out, args.retrieved_date), ensure_ascii=False))
