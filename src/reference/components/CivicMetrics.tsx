import type { CivicManifest } from '../engine/civicPlaces';

export function CivicMetrics({
  civic,
  pharmacy24,
  museums,
}: {
  civic?: (CivicManifest & { verified?: boolean }) | null;
  pharmacy24?: (CivicManifest & { verified?: boolean }) | null;
  museums?: (CivicManifest & { verified?: boolean }) | null;
}) {
  if (!civic && !pharmacy24 && !museums) return null;
  return (
    <div style={{ display: 'grid', gap: 12, marginBottom: 14 }}>
      {pharmacy24 && (
        <section className="console-card" data-pharmacy24-inventory style={{ padding: '14px 16px' }}>
          <h3 style={{ fontWeight: 650, marginBottom: 8 }}>North America 24-hour pharmacies</h3>
          <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums' }}>
            <span><b>{pharmacy24.records.toLocaleString()}</b><small style={{ display: 'block', opacity: .65 }}>mapped 24/7 pharmacies</small></span>
            <span><b>{pharmacy24.withTaggedAddress.toLocaleString()}</b><small style={{ display: 'block', opacity: .65 }}>tagged addresses</small></span>
            <span><b>{(pharmacy24.bytes / 1024).toFixed(1)} KB</b><small style={{ display: 'block', opacity: .65 }}>compact WNC1 offline pack</small></span>
          </div>
          <details style={{ marginTop: 10, fontSize: 11, opacity: .8 }}>
            <summary>Coverage &amp; source</summary>
            <p>{pharmacy24.note} OSM data: {pharmacy24.sourceDataAt ?? 'timestamp unavailable'}. Save in Map library → Places for offline lookup.</p>
          </details>
        </section>
      )}
      {museums && (
        <section className="console-card" data-museum-inventory style={{ padding: '14px 16px' }}>
          <h3 style={{ fontWeight: 650, marginBottom: 8 }}>North America art, history &amp; science museums</h3>
          <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums' }}>
            <span><b>{museums.records.toLocaleString()}</b><small style={{ display: 'block', opacity: .65 }}>mapped museums &amp; galleries</small></span>
            <span><b>{museums.withTaggedAddress.toLocaleString()}</b><small style={{ display: 'block', opacity: .65 }}>tagged addresses</small></span>
            <span><b>{(museums.bytes / 1024).toFixed(1)} KB</b><small style={{ display: 'block', opacity: .65 }}>verified offline POI pack</small></span>
          </div>
          <details style={{ marginTop: 10, fontSize: 11, opacity: .8 }}>
            <summary>Categories, coverage &amp; source</summary>
            <p>{JSON.stringify((museums as CivicManifest & {counts?:Record<string,number>}).counts ?? {})}. {museums.note} Snapshot: {museums.sourceDataAt ?? 'timestamp unavailable'}. Real-world completeness is unknown.</p>
          </details>
        </section>
      )}
      {civic && (
        <section className="console-card" data-civic-inventory style={{ padding: '14px 16px' }}>
          <h3 style={{ fontWeight: 650, marginBottom: 8 }}>US city &amp; town halls</h3>
          <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums' }}>
            <span><b>{civic.records.toLocaleString()}</b><small style={{ display: 'block', opacity: .65 }}>mapped features</small></span>
            <span><b>{civic.withTaggedAddress.toLocaleString()}</b><small style={{ display: 'block', opacity: .65 }}>tagged addresses</small></span>
            <span><b>{Math.round(civic.bytes / 1024)} KB</b><small style={{ display: 'block', opacity: .65 }}>separate offline pack</small></span>
          </div>
          <details style={{ marginTop: 10, fontSize: 11, opacity: .8 }}>
            <summary>Coverage &amp; source</summary>
            <p>{civic.note} OSM data: {civic.sourceDataAt ?? 'timestamp unavailable'}. Real-world completeness: unknown. Get the checksum-verified pack in Maps → Places.</p>
          </details>
        </section>
      )}
    </div>
  );
}
