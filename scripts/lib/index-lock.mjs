/** Cross-process exclusive lock for public/routing/index.json read-modify-write (pipeline + manual rebuilds). */
import fs from 'node:fs';
export function withIndexLock(indexPath, fn) {
  const lock = `${indexPath}.lock`;
  const deadline = Date.now() + 120000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 60000) fs.unlinkSync(lock); } catch { /* raced */ }
      if (Date.now() > deadline) throw new Error('index.json lock timeout');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : { version: 1, regions: [] };
    const result = fn(index);
    const tmp = `${indexPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(index, null, 2) + '\n');
    fs.renameSync(tmp, indexPath);
    return result;
  } finally { try { fs.unlinkSync(lock); } catch { /* already gone */ } }
}
