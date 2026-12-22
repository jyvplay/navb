"""Time-boxed, byte-exact Zopfli recompression of bundled TGR2 county files (smallest first).
usage: python3 scripts/zopfli-tiger-budgeted.py <seconds> [workers]
Each candidate must inflate to exactly the same bytes as the shipped file and be smaller, otherwise the file is
left alone. The index is re-read and written once at the end; an entry is updated only if its SHA-256 is still the
one that was recompressed. Do not run other tools that write public/tiger/index.json while this runs."""
import hashlib, json, multiprocessing as mp, os, sys, time, zlib
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
INDEX = ROOT / 'public/tiger/index.json'

def work(row):
    import zopfli.zlib
    fips, rel, sha = row
    old = (ROOT / 'public' / rel.lstrip('/')).read_bytes()
    if hashlib.sha256(old).hexdigest() != sha:
        return fips, sha, None, len(old)
    raw = zlib.decompress(old, -15)
    new = zopfli.zlib.compress(raw, numiterations=10)[2:-4]
    if zlib.decompress(new, -15) != raw or len(new) >= len(old):
        return fips, sha, None, len(old)
    return fips, sha, new, len(old)

def main():
    budget = float(sys.argv[1]) if len(sys.argv) > 1 else 600
    workers = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    idx = json.loads(INDEX.read_text())
    rows = sorted([c for c in idx['counties'] if c.get('installed') and c.get('file') and c.get('sha256') and not c.get('zopfli')], key=lambda c: c['bytes'])
    deadline = time.time() + budget
    done = {}
    pool = mp.Pool(workers)
    it = pool.imap_unordered(work, [(c['fips'], c['file'], c['sha256']) for c in rows])
    tried = 0
    try:
        while True:
            left = deadline - time.time()
            if left <= 0: break
            try: fips, sha, new, old_len = it.next(timeout=left)
            except mp.TimeoutError: break
            except StopIteration: break
            tried += 1
            if new is not None: done[fips] = (sha, new, old_len)
    finally:
        pool.terminate(); pool.join()
    idx = json.loads(INDEX.read_text())
    before = after = applied = 0
    for c in idx['counties']:
        hit = done.get(c['fips'])
        if not hit or c.get('sha256') != hit[0]: continue
        sha, new, old_len = hit
        h = hashlib.sha256(new).hexdigest()
        rel = f"/tiger/{c['fips']}.{h[:12]}.tgr.bin"
        (ROOT / 'public' / rel.lstrip('/')).write_bytes(new)
        old_path = ROOT / 'public' / c['file'].lstrip('/')
        if old_path.name != Path(rel).name: old_path.unlink(missing_ok=True)
        c.update(file=rel, bytes=len(new), sha256=h, zopfli=True)
        before += old_len; after += len(new); applied += 1
    tmp = INDEX.with_suffix('.json.tmp'); tmp.write_text(json.dumps(idx, indent=1) + '\n'); os.replace(tmp, INDEX)
    installed = [c for c in idx['counties'] if c.get('installed')]
    receipt = {'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'budgetSeconds': budget, 'workers': workers, 'iterations': 10,
               'candidates': len(rows), 'finished': tried, 'recompressed': applied, 'bytesBefore': before, 'bytesAfter': after,
               'savedPct': round(100 * (1 - after / before), 2) if before else 0,
               'zopfliCounties': sum(1 for c in installed if c.get('zopfli')), 'installedCounties': len(installed),
               'installedBytes': sum(c['bytes'] for c in installed),
               'lossless': 'raw-inflated bytes asserted identical for every rewritten file'}
    (ROOT / 'docs/tiger-zopfli-receipt.json').write_text(json.dumps(receipt, indent=1) + '\n')
    print(json.dumps(receipt))
if __name__ == '__main__': main()
