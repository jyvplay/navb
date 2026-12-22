import {
  AdvOsmRegionPackId,
  OfflineMapPack,
  StrideCalibration,
  TrekLandmarkCategory,
  TrekWaypoint,
} from '../types/navigation';

/**
 * Zero-RAM-Spike Garmin .IMG Header & FAT Inspector
 * Reads ONLY a 64KB slice via Blob.slice(0, 65536) so even a 3,500 MB AdvOSM .IMG
 * uses < 64 KB transient heap on Apple Watch Series 6!
 */
export async function inspectGarminImgFile(file: File): Promise<OfflineMapPack> {
  const SLICE_BYTES = Math.min(file.size, 65536);
  const buf = await file.slice(0, SLICE_BYTES).arrayBuffer();
  const raw = new Uint8Array(buf);

  // Garmin IMG byte 0x00 is the XOR mask (0x00 on unencrypted mkgmap / AdvOSM maps)
  const xorMask = raw.length > 0 ? raw[0] : 0;
  const decodeAscii = (start: number, end: number): string => {
    let out = '';
    const limit = Math.min(end, raw.length);
    for (let i = start; i < limit; i++) {
      const b = raw[i] ^ xorMask;
      if (b === 0) break;
      if (b >= 32 && b <= 126) out += String.fromCharCode(b);
    }
    return out.trim();
  };

  const sig = decodeAscii(0x10, 0x17);
  const dskimgValid = sig.startsWith('DSKIMG');
  const descPart1 = decodeAscii(0x49, 0x5d);
  const descPart2 = decodeAscii(0x65, 0x83);
  const headerDesc = `${descPart1} ${descPart2}`.trim();

  // Scan initial FAT entries (starting at 0x200 or 0x400, 512-byte FAT blocks)
  const subfileSet = new Set<string>();
  const knownTypes = ['TRE', 'RGN', 'LBL', 'NET', 'NOD', 'SRT', 'TYP', 'MDR'];
  for (let offset = 0x200; offset + 16 <= raw.length; offset += 512) {
    const flag = raw[offset] ^ xorMask;
    if (flag !== 1) continue;
    const ext = decodeAscii(offset + 9, offset + 12).toUpperCase();
    if (knownTypes.includes(ext)) {
      subfileSet.add(ext);
    }
  }

  const lowerName = file.name.toLowerCase();
  const hasContours = !lowerName.includes('nocontour');
  const isHdAutomotive = lowerName.includes('_hd');
  const region: AdvOsmRegionPackId = lowerName.includes('east')
    ? 'USA_East'
    : lowerName.includes('central')
      ? 'USA_Central'
      : lowerName.includes('west')
        ? 'USA_West'
        : 'Custom_IMG';

  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    fileName: file.name,
    format: 'IMG',
    region,
    sizeMB: Math.max(1, Math.round((file.size / (1024 * 1024)) * 10) / 10),
    hasContours,
    isHdAutomotive,
    hasTransTrailOverlay: lowerName.includes('usa') || lowerName.includes('canada') || lowerName.includes('australia'),
    dskimgSignatureValid: dskimgValid,
    mapDescription:
      headerDesc.length > 2
        ? headerDesc
        : `${file.name.replace(/\.img$/i, '')} (${dskimgValid ? 'Verified Garmin DSKIMG' : 'Offline Binary Tile Pack'})`,
    subfiles:
      subfileSet.size > 0
        ? Array.from(subfileSet)
        : [],
    customWaypointsCount: 0,
    customTrackPoints: null,
    // Header inspection does not import or activate a map or routing graph.
    enabled: false,
  };
}

function inferLandmarkCategory(nameAndDesc: string): TrekLandmarkCategory {
  const s = nameAndDesc.toLowerCase();
  if (s.includes('river') || s.includes('ford') || s.includes('creek') || s.includes('stream')) {
    return 'RIVER';
  }
  if (s.includes('valley') || s.includes('gulch') || s.includes('saddle') || s.includes('canyon')) {
    return 'VALLEY';
  }
  if (s.includes('peak') || s.includes('summit') || s.includes('mtn') || s.includes('ridge') || s.includes('hill')) {
    return 'PEAK';
  }
  if (s.includes('spring') || s.includes('water') || s.includes('lake') || s.includes('tank')) {
    return 'WATER';
  }
  if (s.includes('tower') || s.includes('cabin') || s.includes('bridge') || s.includes('ruin')) {
    return 'STRUCTURE';
  }
  return 'MARKER';
}

/**
 * Parses Garmin Basecamp / AdvOSM GPX files into compact Float32Array track + TrekWaypoints
 * Applies stride decimation if point count exceeds S6 watch vertex budget.
 */
export async function parseGpxFile(
  file: File,
  maxPoints = 2500
): Promise<{ pack: OfflineMapPack; waypoints: TrekWaypoint[] }> {
  // Guard slice up to 8 MB text to protect watch RAM
  const text = await file.slice(0, 8 * 1024 * 1024).text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');

  const wptEls = Array.from(doc.getElementsByTagName('wpt'));
  const waypoints: TrekWaypoint[] = [];

  wptEls.slice(0, 64).forEach((el, idx) => {
    const lat = parseFloat(el.getAttribute('lat') || '');
    const lon = parseFloat(el.getAttribute('lon') || '');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const eleText = el.getElementsByTagName('ele')[0]?.textContent;
    const nameText = el.getElementsByTagName('name')[0]?.textContent?.trim() || `GPX Fix #${idx + 1}`;
    const descText =
      el.getElementsByTagName('desc')[0]?.textContent?.trim() ||
      el.getElementsByTagName('cmt')[0]?.textContent?.trim() ||
      'Imported offline GPX landmark';

    waypoints.push({
      id: `gpx-wp-${Date.now()}-${idx}`,
      order: idx + 1,
      name: nameText,
      category: inferLandmarkCategory(`${nameText} ${descText}`),
      notes: descText,
      lat,
      lon,
      ele: eleText ? Math.round(parseFloat(eleText)) : 1200,
      checked: false,
    });
  });

  const ptEls = [
    ...Array.from(doc.getElementsByTagName('trkpt')),
    ...Array.from(doc.getElementsByTagName('rtept')),
  ];

  const stride = Math.max(1, Math.ceil(ptEls.length / maxPoints));
  const coords: number[] = [];
  for (let i = 0; i < ptEls.length; i += stride) {
    const el = ptEls[i];
    const lat = parseFloat(el.getAttribute('lat') || '');
    const lon = parseFloat(el.getAttribute('lon') || '');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const ele = parseFloat(el.getElementsByTagName('ele')[0]?.textContent || '0') || 0;
    coords.push(lat, lon, ele);
  }

  const trackArray = coords.length > 0 ? new Float32Array(coords) : null;

  const pack: OfflineMapPack = {
    id: `gpx-${Date.now()}`,
    fileName: file.name,
    format: 'GPX',
    region: 'Custom_GPX',
    sizeMB: Math.max(0.1, Math.round((file.size / (1024 * 1024)) * 100) / 100),
    hasContours: false,
    isHdAutomotive: false,
    hasTransTrailOverlay: true,
    mapDescription: `Basecamp GPX (${Math.floor(coords.length / 3)} pts, ${waypoints.length} POIs)`,
    subfiles: ['GPX_TRK', 'GPX_WPT'],
    customWaypointsCount: waypoints.length,
    customTrackPoints: trackArray,
    enabled: true,
  };

  return { pack, waypoints };
}

/**
 * Ultra-lightweight IndexedDB Offline State Persistence
 * Stores waypoints, calibration, and map pack metadata locally on watchOS WebKit.
 */
const DB_NAME = 'advosm_watchnav_db_v26';
const STORE_NAME = 'kv_state';

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveOfflineRecord<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Fallback to localStorage if WebKit private container restricts IDB
    try {
      localStorage.setItem(`advosm_${key}`, JSON.stringify(value));
    } catch {
      // Ignore quota errors
    }
  }
}

export async function loadOfflineRecord<T>(key: string): Promise<T | null> {
  try {
    const db = await openOfflineDb();
    const res = await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    try {
      const raw = localStorage.getItem(`advosm_${key}`);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
}

export interface PersistedOfflineBundle {
  waypoints: TrekWaypoint[];
  calibration: StrideCalibration;
}
