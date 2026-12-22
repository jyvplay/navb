"""Restore bounded, attributed imagery/DEM and install icons omitted by the Drive export.

Run from any directory with Python 3 and the workspace's Node/Next dependencies.
A provider change is not silently accepted for byte-pinned assets: review its
source, update the index and receipt together, and rerun the rendering tests.
"""
import concurrent.futures
import datetime
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import time
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / 'public'
AGENT = 'WatchNavStudio/26 (bounded reference asset restoration)'
AWS_DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/'
FONT = 'https://raw.githubusercontent.com/google/fonts/main/ofl/manrope/Manrope%5Bwght%5D.ttf'


def load(name):
    return json.loads((ROOT / name).read_text())


def download(url, max_bytes=512 * 1024):
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={'User-Agent': AGENT})
            with urllib.request.urlopen(request, timeout=20) as response:
                data = response.read(max_bytes + 1)
            if not 0 < len(data) <= max_bytes:
                raise ValueError(f'Unexpected byte length from {url}')
            return data
        except OSError:
            if attempt == 2:
                raise
            time.sleep(attempt + 1)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check(data, expected):
    if len(data) != expected['bytes'] or sha(data) != expected['sha256']:
        raise ValueError(f"Provider content no longer matches {expected.get('path', expected.get('sourceUrl'))}")
    return data


def write(path, data, source):
    out = PUBLIC / path.lstrip('/')
    out.parent.mkdir(parents=True, exist_ok=True)
    pending = out.with_suffix(out.suffix + '.tmp')
    pending.write_bytes(data)
    pending.replace(out)
    return {'path': path, 'source': source, 'bytes': len(data), 'sha256': sha(data)}


def aerial(window):
    tiles = [check(download(row['sourceUrl']), row) for row in window['tiles']]
    if len(tiles) != 9 or not all(t.startswith(b'\xff\xd8\xff') for t in tiles):
        raise ValueError('Expected nine original imagery JPEGs')
    data = b'WNJ1' + b''.join(struct.pack('>I', len(tile)) + tile for tile in tiles)
    return write(window['path'], check(data, window), 'USGS National Map / USDA NAIP; acquisition year varies')


def terrain(row):
    url = AWS_DEM + row['path'].removeprefix('/terrain/')
    data = check(download(url), row)
    if not data.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError('Expected Terrarium PNG')
    return write(row['path'], data, url)


def icons():
    raster = """
    const side = Number(process.argv[1]);
    require('sharp')('public/icon.svg', {density: 192})
      .resize(side, side).flatten({background: '#000000'}).png()
      .toBuffer().then(data => process.stdout.write(data), err => { console.error(err); process.exitCode = 1; });
    """
    for name, side in [('apple-touch-icon.png', 180), ('icon-192.png', 192), ('icon-512.png', 512)]:
        data = subprocess.check_output(['node', '-e', raster, str(side)], cwd=ROOT)
        yield write('/' + name, data, 'Rasterized original icon.svg')


def main():
    jobs = [(aerial, row) for row in load('docs/golden-aerial-receipt.json')['windows']]
    jobs += [(terrain, row) for row in load('docs/terrain-restoration.json')['restored']]
    results, errors = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=7) as pool:
        handles = {pool.submit(fn, row): row['path'] for fn, row in jobs}
        for handle in concurrent.futures.as_completed(handles):
            try:
                results.append(handle.result())
            except Exception as error:
                errors.append({'path': handles[handle], 'error': str(error)})
    font = download(FONT)
    if not font.startswith(b'\x00\x01\x00\x00'):
        raise ValueError('Expected Manrope TrueType font')
    results.append(write('/fonts/manrope.ttf', font, FONT + ' (OFL)'))
    results.extend(icons())
    receipt = {'restoredAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'assets': sorted(results, key=lambda r: r['path']), 'unavailable': errors}
    (ROOT / 'docs' / 'STARTER_ASSETS_RECEIPT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(f'Restored {len(results)} assets; {len(errors)} unavailable')
    for item in errors:
        print(item)
    if errors:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
