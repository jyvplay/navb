/** Read helpers for build scripts: the bundled geodata modules are raw-DEFLATE packed (scripts/pack-geo-modules.mjs). */
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

export function readPackedText(file) {
  const s = fs.readFileSync(file, 'utf8');
  const m = s.match(/const Z = ("(?:[^"\\]|\\.)*");/);
  if (!m) { // not packed (fresh generator output): fall back to the legacy literal
    const legacy = s.match(/(?:NA_PLACES_TEXT|NA_NATURAL_TEXT) = ("(?:[^"\\]|\\.)*");/);
    if (!legacy) throw new Error(`No packed or legacy text payload in ${file}`);
    return JSON.parse(legacy[1]);
  }
  return inflateRawSync(Buffer.from(JSON.parse(m[1]), 'base64')).toString('utf8');
}
export const readPlacesText = (root = '.') => readPackedText(path.join(root, 'src/reference/data/geo/naPlaces.generated.ts'));
export const readNaturalText = (root = '.') => readPackedText(path.join(root, 'src/reference/data/geo/naNatural.generated.ts'));
