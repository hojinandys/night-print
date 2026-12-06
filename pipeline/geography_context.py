"""Transform the pinned geographic reference layer without GIS dependencies."""
from __future__ import annotations
import hashlib
import json
import math
from pathlib import Path

SOURCE = Path(__file__).with_name('geography_context_source.json')


def build(region, coordinates):
    raw = SOURCE.read_bytes()
    source = json.loads(raw)
    if source.get('schema') != 1 or source.get('crs') != 'EPSG:32652':
        raise ValueError('Invalid geographic context source CRS.')
    scale = coordinates['utm_to_world_scale']
    ox, oy = coordinates['utm_origin']
    if coordinates.get('source_crs') != source['crs'] or not math.isfinite(scale) or scale <= 0:
        raise ValueError('Geographic context coordinate mismatch.')
    def point(value):
        return [round((value[0] - ox) * scale, 8), round((value[1] - oy) * scale, 8)]
    lines = [{**line, 'points': [point(p) for p in line['points']], 'anchor': point(line['anchor'])}
             for line in source['regions'].get(region, [])]
    return {'schema': 1, 'coordinates': 'original_relief_world_xy',
            'lines': lines, 'source': {**source['source'], 'prepared_sha256': hashlib.sha256(raw).hexdigest()},
            'note': source['note']}


def validate(context, region, coordinates):
    if context != build(region, coordinates):
        raise ValueError('Geographic context differs from the pinned source or observation coordinate transform.')
