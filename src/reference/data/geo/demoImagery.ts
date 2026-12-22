// USGS/USDA CONUS aerial JPEGs packed byte-for-byte in bounded, georeferenced WNJ1 windows.
// Installed only when the exact payload exists on this server; source dates/resolution vary.
export const GOLDEN_ATLASES = [
  {
    "id": "approach",
    "z": 16,
    "x0": 13615,
    "y0": 24874,
    "n": 3,
    "url": "/demo-tiles/golden-approach.jpgs",
    "bytes": 304741,
    "sha256": "5765b2217a41dff4eedd760900b7b31c05b6e06dfe40e65ce0f4cd1be778231a",
    "source": "USGS The National Map / USDA NAIP (CONUS; year varies)",
    "installed": true,
    "fetchedAt": "2026-12-18T07:34:54.197Z",
    "bounds": [
      -105.2105712890625,
      39.719863485497626,
      -105.194091796875,
      39.73253798438173
    ]
  },
  {
    "id": "destination",
    "z": 16,
    "x0": 13612,
    "y0": 24867,
    "n": 3,
    "url": "/demo-tiles/golden-destination.jpgs",
    "bytes": 318123,
    "sha256": "ca9574a356a10ce28a417959e5bdaaf3f7749c9678e427fa4ce1c4bc51392cf2",
    "source": "USGS The National Map / USDA NAIP (CONUS; year varies)",
    "installed": true,
    "fetchedAt": "2026-12-18T07:34:54.342Z",
    "bounds": [
      -105.22705078125,
      39.74943369178246,
      -105.2105712890625,
      39.76210275375138
    ]
  },
  {
    "id": "region",
    "z": 12,
    "x0": 850,
    "y0": 1553,
    "n": 3,
    "url": "/demo-tiles/golden-region.jpgs",
    "bytes": 228488,
    "sha256": "77f18a6ba07f1529e85e1d088496c480e352a15073a86081b6ef24fd087c1b9d",
    "source": "USGS The National Map / USDA NAIP (CONUS; year varies)",
    "installed": true,
    "fetchedAt": "2026-12-18T07:34:54.451Z",
    "bounds": [
      -105.29296875,
      39.6395375643667,
      -105.029296875,
      39.84228602074339
    ]
  },
  {
    "id": "corridor",
    "z": 14,
    "x0": 3403,
    "y0": 6217,
    "n": 3,
    "url": "/demo-tiles/golden-corridor.jpgs",
    "bytes": 286624,
    "sha256": "55b5197df23b93bce06ef1305b663e2d642c31d4a3da212c5d84d0e77764c847",
    "source": "USGS The National Map / USDA NAIP (CONUS; year varies)",
    "installed": true,
    "fetchedAt": "2026-12-18T07:34:54.617Z",
    "bounds": [
      -105.22705078125,
      39.70718665682655,
      -105.1611328125,
      39.75787999202175
    ]
  }
];
