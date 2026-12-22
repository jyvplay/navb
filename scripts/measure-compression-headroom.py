"""Measurement only: how much smaller could shard payloads get with a stronger LOSSLESS codec on the identical
decoded bytes? Writes docs/compression-headroom.json. Does not change shipped formats (watch decoder = raw DEFLATE)."""
import json, lzma, zlib, struct, pathlib
d = pathlib.Path('data/neighborhoods'); cur = 0; raw = 0; xz = 0; n = 0
for p in sorted(d.glob('*.wnz')):
    b = p.read_bytes(); m = struct.unpack('<I', b[4:8])[0]; o = 8 + m; k = b[o]; o += 1
    for _ in range(k):
        _, l = b[o], struct.unpack('<I', b[o+1:o+5])[0]; o += 5; payload = b[o:o+l]; o += l
        dec = zlib.decompress(payload, -15)
        assert zlib.decompress(payload, -15) == dec
        x = lzma.compress(dec, preset=9 | lzma.PRESET_EXTREME)
        assert lzma.decompress(x) == dec
        cur += l; raw += len(dec); xz += len(x); n += 1
r = {'parts': n, 'decodedBytes': raw, 'zopfliDeflateBytes': cur, 'xzExtremeBytes': xz,
     'xzVsCurrentPct': round((1 - xz / cur) * 100, 2),
     'note': 'Both lossless (round-trip asserted). XZ would need a new LZMA decoder on the watch and more decode CPU; not adopted.'}
pathlib.Path('docs/compression-headroom.json').write_text(json.dumps(r, indent=2) + '\n'); print(json.dumps(r))
