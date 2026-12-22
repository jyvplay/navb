'use client';
import React, { useEffect, useState } from 'react';
import { getMemoryBudgetProfile, memoryGovernorStats, setMemoryBudgetProfile, type MemoryBudgetProfile } from '../engine/memoryGovernor';
import { ground3dStats } from '../engine/ground3d';
import { getGround3dWebGLBytes } from '../engine/ground3dWebGL';
import { getImageryMemoryBytes, getWarmBlobStats } from '../engine/imageryCache';
import { getTerrainMemoryBytes } from '../engine/terrainTiles';
import { residentBuildingStats } from '../engine/neighborhoodBuildings';

function snapshot() {
  return { profile: getMemoryBudgetProfile(false), governor: memoryGovernorStats(false), frame: { ...ground3dStats },
    textures: getImageryMemoryBytes(), gpu: getGround3dWebGLBytes(), dem: getTerrainMemoryBytes(),
    compressed: getWarmBlobStats(), structures: residentBuildingStats() };
}
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MiB`;
export function RuntimeDiagnostics() {
  const [value, setValue] = useState<ReturnType<typeof snapshot> | null>(null);
  useEffect(() => { const poll = () => { if (!document.hidden) setValue(snapshot()); }; poll(); const t = setInterval(poll, 1500); return () => clearInterval(t); }, []);
  const frame = value?.frame;
  return <section className="console-card coverage-table" aria-label="Runtime graphics diagnostics" style={{ marginTop: 16 }}>
    <h2>Rendering &amp; working-set cache</h2>
    <p>More retained decoded data can avoid repeat work. These are cache targets, not a RAM reservation or a guarantee that watchOS permits 512 MB.</p>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
      {([['S6_24M', 'Conservative · 24 MB'], ['ULTRA_128M', 'Balanced · 128 MB'], ['ULTRA_512M', 'Performance · 512 MB']] as const).map(([id, label]) => <button
        className="quiet-btn" key={id} aria-pressed={value?.profile === id} onClick={() => {
          setMemoryBudgetProfile(id as MemoryBudgetProfile); setValue(snapshot());
        }} style={{ border: value?.profile === id ? '1px solid #9bbd66' : undefined }}>{label}</button>)}
    </div>
    {[
      ['Ground renderer', frame ? `${frame.renderer}${frame.softwareRenderer ? ' · software GPU (not hardware acceleration)' : ''} · ${frame.anisotropy}× anisotropic filtering` : 'Waiting'],
      ['Last scene / drape / buildings', frame ? `${frame.frameMs.toFixed(1)} / ${frame.drapeMs.toFixed(1)} / ${frame.buildingMs.toFixed(1)} ms (CPU submission, not GPU timing)` : '—'],
      ['World-anchored terrain', frame ? `${frame.terrainMeshTris.toLocaleString()} triangles · build ${frame.meshBuildMs.toFixed(2)} ms · ${frame.terrainSampleHits.toLocaleString()} cached / ${frame.terrainSampleMisses.toLocaleString()} new height samples` : '—'],
      ['Retained terrain patches / decoded DEM', value ? `${mb(value.frame.terrainCacheBytes)} / ${mb(value.dem)}` : '—'],
      ['Tracked decoded imagery / compressed imagery', value ? `${mb(value.textures)} / ${mb(value.compressed.bytes)}` : '—'],
      ['Estimated GPU allocations', value ? `${mb(value.gpu)} (texture mip chains + buffers; driver overhead / MSAA may add more)` : '—'],
      ['Mapped structures', value ? `${value.structures.cells} resident cells · ${mb(value.structures.estimatedBytes)} estimated · ${value.structures.pending} loading · ${frame?.extrudedBuildings ?? 0} extrusions this frame` : '—'],
    ].map(([label, detail]) => <div className="coverage-line" key={label}><span>{label}</span><b>{detail}</b></div>)}
    <p>Full 3D geometry and native texture resolution are retained within bounded caches. Unmapped buildings, missing terrain and unsaved map areas are never invented. Browser memory figures exclude some native and driver allocations; physical Apple Watch testing remains open.</p>
  </section>;
}
