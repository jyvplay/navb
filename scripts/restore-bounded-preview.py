"""Restore verified starter media and small historical TIGER/Line counties.
No source raster is re-encoded. No statewide downloads or commercial imagery storage.
Run from repo root: python3 scripts/restore-bounded-preview.py [media|tiger]
"""
import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path
from urllib.request import Request, urlopen
from concurrent.futures import ThreadPoolExecutor

ROOT = Path(__file__).resolve().parents[1]
DRIVE = 'https://drive.usercontent.google.com/download?export=download&id='
TIGER_INDEX_ID = '1Z0lzxBDEk1TDFYjJNAsvy4dMIOAO0OSr'
MAX_TILE = 400_000
MAX_COUNTY = 5_500_000
MAX_COUNTIES = 24_000_000
DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/'
AERIAL = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/'
FONT = 'https://raw.githubusercontent.com/google/fonts/main/ofl/manrope/Manrope%5Bwght%5D.ttf'
sha = lambda value: hashlib.sha256(value).hexdigest()

def read(path):
    return json.loads((ROOT / path).read_text())

def write(path, data):
    f = ROOT / path
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)

def json_write(path, data):
    write(path, (json.dumps(data, indent=2, ensure_ascii=False) + '\n').encode())

def http(url, ceiling):
    for _ in range(2):
        try:
            req = Request(url, headers={'User-Agent': 'WatchNavStudio/26 (bounded starter data)'})
            with urlopen(req, timeout=19) as response:
                if int(response.headers.get('Content-Length', 0)) > ceiling:
                    raise ValueError('Content-Length exceeds asset budget')
                value = response.read(ceiling + 1)
                if not value or len(value) > ceiling:
                    raise ValueError('asset size outside budget')
                return value
        except Exception as exc:
            err = exc
    raise err

def media():
    tiles = read('public/terrain/index.json')
    old = {row['path']: row['id'] for row in read('docs/reference-origin/drive-tree.json')}
    def terrain(row):
        rel = row['path'].lstrip('/')
        key = rel.removeprefix('terrain/')
        try:
            f = ROOT / 'public' / rel
            payload = f.read_bytes() if f.exists() else http(DEM + key, MAX_TILE)
            if len(payload) < 33 or payload[:8] != b'\x89PNG\r\n\x1a\n' or payload[16:24] != struct.pack('>II', 256, 256):
                raise ValueError('expected a 256px Terrarium PNG')
            if sha(payload) != row['sha256'] and 'public/' + rel in old:
                try:
                    candidate = http(DRIVE + old['public/' + rel], MAX_TILE)
                    if sha(candidate) == row['sha256']:
                        payload = candidate
                except Exception:
                    pass
            write('public/' + rel, payload)
            return {**row, 'bytes': len(payload), 'sha256': sha(payload), 'sourceUrl': DEM + key}
        except Exception as exc:
            print('DEM unavailable', key, str(exc))
            return None
    with ThreadPoolExecutor(max_workers=5) as pool:
        retained = [tile for tile in pool.map(terrain, tiles.get('tiles', [])) if tile]
    tiles.update(files=[tile['path'] for tile in retained], tiles=retained)
    json_write('public/terrain/index.json', tiles)
    manifest = [a['path'].removeprefix('/terrain/').removesuffix('.png') for a in retained]
    write('src/reference/data/geo/bundledTerrain.ts', ('// Verified, georeferenced Mapzen/Terrarium starter tiles.\nexport const BUNDLED_TERRAIN = new Set(' + json.dumps(manifest) + ');\nexport const DEM_CACHE_TILE_LIMIT = 12;\n').encode())

    aerial = read('public/demo-tiles/index.json')
    def pack(a):
        try:
            urls = [f"{AERIAL}{a['z']}/{a['y0'] + i // 3}/{a['x0'] + i % 3}" for i in range(9)]
            value = bytearray(b'WNJ1')
            for url in urls:
                jpeg = http(url, MAX_TILE)
                if not jpeg.startswith(b'\xff\xd8') or not jpeg.endswith(b'\xff\xd9'):
                    raise ValueError('not a complete JPEG')
                value.extend(struct.pack('>I', len(jpeg)))
                value.extend(jpeg)
            if len(value) > 650_000:
                raise ValueError('preview exceeds size budget')
            write('public' + a['url'], bytes(value))
            return {**a, 'bytes': len(value), 'sha256': sha(value), 'source': 'USGS The National Map / USDA aerial imagery', 'installed': True}
        except Exception as exc:
            print('Aerial unavailable', a['id'], str(exc))
            return {**a, 'installed': False}
    with ThreadPoolExecutor(max_workers=4) as pool:
        atlases = list(pool.map(pack, aerial))
    json_write('public/demo-tiles/index.json', atlases)
    write('src/reference/data/geo/demoImagery.ts', ('// USGS/USDA source JPEGs packed byte-for-byte in georeferenced WNJ1 windows.\nexport const GOLDEN_ATLASES = ' + json.dumps(atlases, indent=2) + ';\n').encode())
    write('public/fonts/manrope.ttf', http(FONT, 300_000))
    print('Verified starter media:', len(retained), 'DEM tiles and', sum(a['installed'] for a in atlases), 'aerial windows')

def tiger():
    entries = {row['path']: row['id'] for row in read('docs/reference-origin/drive-tree.json')}
    current = read('public/tiger/index.json')
    historical = json.loads(http(DRIVE + TIGER_INDEX_ID, 2_000_000))
    local = {c['fips']: c for c in current['counties']}
    candidates = sorted(historical['counties'], key=lambda c: (c.get('rank') or 9999, c['fips']))
    pending = []
    budget = 0
    for row in candidates:
        ref = 'public' + (row.get('file') or '')
        if row.get('country') != 'US' or row.get('tigerYear') != 2024 or ref not in entries or row['bytes'] > MAX_COUNTY or budget + row['bytes'] > MAX_COUNTIES:
            continue
        pending.append((row, ref, entries[ref]))
        budget += row['bytes']
    def restore(item):
        row, ref, key = item
        try:
            data = http(DRIVE + key, MAX_COUNTY)
            if len(data) != row['bytes'] or sha(data) != row['sha256']:
                raise ValueError('historical digest mismatch')
            raw = zlib.decompressobj(-15).decompress(data, 32_000_000)
            if raw[:4] != b'TGR1' or len(raw) != row['rawBytes']:
                raise ValueError('unexpected bounded TGR1 payload')
            size = int.from_bytes(raw[4:8], 'little')
            head = json.loads(raw[8:8 + size])
            if head.get('fips') != row['fips'] or head.get('roads') != row['roads']:
                raise ValueError('county identity mismatch')
            write(ref, data)
            return {**local.get(row['fips'], {}), **row, 'installed': True, 'codec': 'TGR1', 'workspaceOrigin': 'historical Drive payload verified against the matching TIGER/Line 2024 reference index'}
        except Exception as exc:
            print('TIGER unavailable', row['fips'], str(exc))
            return None
    with ThreadPoolExecutor(max_workers=8) as pool:
        restored = [r for r in pool.map(restore, pending) if r]
    for row in current['counties']:
        f = ROOT / ('public' + (row.get('file') or ''))
        row['installed'] = bool(row.get('file') and f.is_file() and f.stat().st_size == row.get('bytes') and sha(f.read_bytes()) == row.get('sha256'))
    for row in restored:
        local[row['fips']] = row
    current['counties'] = list(local.values())
    json_write('public/tiger/index.json', current)
    print('Restored', len(restored), 'verified Census county payloads,', sum(r['bytes'] for r in restored), 'bytes before TGR2 conversion')

mode = sys.argv[1:2]
if not mode or mode == ['media']:
    media()
if not mode or mode == ['tiger']:
    tiger()
