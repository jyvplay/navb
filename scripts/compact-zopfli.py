"""Build-time ONLY: smaller raw DEFLATE streams that decode with the existing watch decoder.
Uses zopfli when available (fallback to standard zlib level 9). Asserts exact raw-inflated byte equality."""
import sys, zlib, os
old = sys.stdin.buffer.read()
raw = zlib.decompress(old, -15)
candidates = [old]
c9 = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
p9 = c9.compress(raw) + c9.flush()
assert zlib.decompress(p9, -15) == raw
candidates.append(p9)
try:
    import zopfli.zlib
    pz = zopfli.zlib.compress(raw, numiterations=max(1, min(40, int(os.environ.get('WATCHNAV_ZOPFLI_ITERATIONS', '20')))))[2:-4]
    assert zlib.decompress(pz, -15) == raw
    candidates.append(pz)
except ImportError:
    pass
sys.stdout.buffer.write(min(candidates, key=len))
