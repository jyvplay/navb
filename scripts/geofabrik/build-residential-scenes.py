#!/usr/bin/env python3
"""Build small, checksum-indexed residential scene packs from a verified regional OSM PBF.

Run: PYTHONPATH=/path/to/osmium python3 scripts/geofabrik/build-residential-scenes.py <region> [...]
The source PBF must have been extracted with extract.py and match its sourceSha256.
Packs contain closed, single-way OSM building footprints only. Multipolygon relations
and unmapped buildings are not invented. Height defaults remain explicitly unknown;
the renderer applies a labeled type-based approximation where no height is mapped.
© OpenStreetMap contributors, ODbL. Each pack records the source PBF hash.
"""
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import zlib
from pathlib import Path

import osmium

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'public' / 'scenes'
MANIFEST = ROOT / 'src' / 'reference' / 'data' / 'geo' / 'residentialScenes.generated.json'

# Small metro samples, not complete city or state coverage. [west, south, east, north].
AREAS = {
    'district-of-columbia': [('dc-georgetown-residential', [-77.074, 38.900, -77.054, 38.914])],
    'delaware': [('wilmington-residential', [-75.575, 39.737, -75.555, 39.751])],
    'rhode-island': [('providence-residential', [-71.428, 41.817, -71.408, 41.831])],
    'vermont': [('burlington-residential', [-73.228, 44.471, -73.208, 44.485])],
    'new-hampshire': [('manchester-residential', [-71.477, 42.985, -71.457, 42.999])],
    'maine': [('portland-me-residential', [-70.279, 43.650, -70.259, 43.664])],
    'mississippi': [('jackson-residential', [-90.203, 32.296, -90.183, 32.310])],
    'west-virginia': [('charleston-wv-residential', [-81.645, 38.340, -81.625, 38.354])],
}


def sha256(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1048576), b''):
            h.update(block)
    return h.hexdigest()


def parse_length(value):
    value = (value or '').strip()
    ftin = re.fullmatch(r"(\d+(?:\.\d+)?)'(?:((?:\d+(?:\.\d+)?))\")?", value)
    normal = re.fullmatch(r'(\d+(?:\.\d+)?)\s*(m|meters?|metres?|ft|feet|foot)?', value, re.I)
    if ftin:
        n = float(ftin.group(1)) * .3048 + float(ftin.group(2) or 0) * .0254
    elif normal:
        n = float(normal.group(1)) * (.3048 if (normal.group(2) or '').lower() in ('ft', 'feet', 'foot') else 1)
    else:
        return None
    return n if 0 <= n <= 1000 else None


def dimensions(tags):
    kind = (tags.get('building') if tags.get('building') not in (None, 'no') else tags.get('building:part', '')).strip().lower()
    height = parse_length(tags.get('height'))
    estimated = parse_length(tags.get('est_height'))
    levels_raw = tags.get('building:levels', '')
    levels = float(levels_raw) if re.fullmatch(r'\d+(?:\.\d+)?', levels_raw) else 0
    level_estimate = levels * 3 + (parse_length(tags.get('roof:height')) or 0) if 0 < levels <= 200 else None
    recorded = height if height and height > 0 else level_estimate if level_estimate else estimated or 0
    min_height = parse_length(tags.get('min_height')) or 0
    if min_height > 0 and min_height >= recorded:
        return {'heightM': 0, 'minHeightM': 0, 'heightSource': 'unknown', 'buildingType': kind or None}
    source = 'height' if height and height > 0 else 'levels' if level_estimate else 'estimate' if recorded > 0 else 'unknown'
    return {'heightM': recorded, 'minHeightM': min_height, 'heightSource': source, 'buildingType': kind or None}


class SceneExtractor(osmium.SimpleHandler):
    def __init__(self, areas):
        super().__init__()
        self.areas = areas
        self.items = {name: [] for name, _ in areas}
        self.skipped_invalid = 0

    def way(self, way):
        tags = way.tags
        if not (tags.get('building') or tags.get('building:part')) or tags.get('building') == 'no' or tags.get('building:part') == 'no':
            return
        nodes = way.nodes
        if len(nodes) < 4 or nodes[0].ref != nodes[-1].ref:
            return
        points = []
        west, south, east, north = 180.0, 90.0, -180.0, -90.0
        for node in nodes:
            if not node.location.valid():
                self.skipped_invalid += 1
                return
            lat, lon = round(node.location.lat, 7), round(node.location.lon, 7)
            if not math.isfinite(lat) or not math.isfinite(lon):
                self.skipped_invalid += 1
                return
            points.extend((lat, lon))
            west, south, east, north = min(west, lon), min(south, lat), max(east, lon), max(north, lat)
        matches = [name for name, b in self.areas if west <= b[2] and east >= b[0] and south <= b[3] and north >= b[1]]
        if not matches:
            return
        d = dimensions({tag.k: tag.v for tag in tags})
        footprint = {'id': way.id, 'points': points, 'bbox': [west, south, east, north],
                     'isPart': bool(tags.get('building:part')), **d}
        for name in matches:
            self.items[name].append(footprint)


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile('w', encoding='utf8', dir=path.parent, delete=False) as f:
        json.dump(value, f, ensure_ascii=False, indent=2)
        f.write('\n')
        tmp = f.name
    os.replace(tmp, path)


def main(regions):
    if not regions or any(r not in AREAS for r in regions):
        raise SystemExit('Pass supported region(s): ' + ', '.join(AREAS))
    OUT.mkdir(parents=True, exist_ok=True)
    existing = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else []
    entries = {row['id']: row for row in existing}
    for region in regions:
        pbf = ROOT / 'data' / 'geofabrik' / f'{region}.osm.pbf'
        stats_path = ROOT / 'data' / 'geofabrik' / region / 'stats.json'
        if not pbf.is_file() or not stats_path.is_file():
            raise RuntimeError(f'{region}: missing PBF or extract stats')
        source_hash = sha256(pbf)
        if json.loads(stats_path.read_text())['sourceSha256'] != source_hash:
            raise RuntimeError(f'{region}: source hash differs from extracted graph; refusing to publish')
        ex = SceneExtractor(AREAS[region])
        ex.apply_file(str(pbf), locations=True)
        for name, bbox in AREAS[region]:
            buildings = ex.items[name]
            if not buildings:
                raise RuntimeError(f'{name}: zero mapped buildings; refusing to publish empty scene')
            raw = json.dumps({'version': 1, 'buildings': buildings}, ensure_ascii=False, separators=(',', ':')).encode()
            if len(raw) > 2600000:
                raise RuntimeError(f'{name}: {len(raw)} decoded bytes exceed scene limit; split its bbox')
            compressor = zlib.compressobj(9, zlib.DEFLATED, -15)
            packed = compressor.compress(raw) + compressor.flush()
            if zlib.decompress(packed, -15) != raw:
                raise RuntimeError(f'{name}: deflate roundtrip failed')
            digest = hashlib.sha256(packed).hexdigest()
            relative = f'/scenes/{name}.{digest[:12]}.deflate'
            (ROOT / 'public' / relative.lstrip('/')).write_bytes(packed)
            entries[name] = {
                'id': name, 'bbox': bbox, 'buildings': len(buildings),
                'recordedHeights': sum(b['heightSource'] in ('height', 'levels') for b in buildings),
                'sourceUrl': f'https://download.geofabrik.de/north-america/us/{region}-latest.osm.pbf',
                'sourceSha256': source_hash,
                'asset': {'path': relative, 'bytes': len(packed), 'rawBytes': len(raw), 'sha256': digest},
            }
            print(json.dumps({'scene': name, 'buildings': len(buildings), 'bytes': len(packed),
                              'rawBytes': len(raw), 'skippedInvalid': ex.skipped_invalid}), flush=True)
        atomic_json(MANIFEST, list(entries.values()))
        index = ROOT / 'public' / 'scenes' / 'index.json'
        doc = json.loads(index.read_text()) if index.exists() else {'version': 1, 'files': []}
        doc['files'] = sorted(set(doc.get('files', [])) | {v['asset']['path'] for v in entries.values()})
        atomic_json(index, doc)


if __name__ == '__main__':
    main(sys.argv[1:])
