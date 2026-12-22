'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Database, RefreshCw, ChevronRight } from 'lucide-react';
type NetworkSnapshot = {
  schemaVersion: number; measuredAt: string; databaseMeasuredAt: string;
  database: { roadWayIds: number | null; taggedAddressNodes: number | null };
  counts: { regionalGraphs: number; neighborhoods: number; directedShards: number; countyFiles: number; countyCatalog: number; censusStateFiles: number; censusStateCatalog: number; connectedGroups: number; exactJoins: number; staleJoins: number; largestGroup: number };
  countries: Array<{code:string;availableSources:number;catalogSources:number;fullRegions:number;backbones:number}>;
  regions: Array<{id:string;parent:string;label:string;country:string;scope:string;graphBytes:number;ways:number;addresses:number;builtAt:string|null}>;
  compression: {before:number;after:number;saved:number;savedPct:number;exact:boolean} | null;
};
const number = (n: number | null | undefined) => n == null ? 'Not measured' : n.toLocaleString();
const country: Record<string,string> = {US:'United States',CA:'Canada',MX:'Mexico'};
export function NetworkStatus({ compact = false, onPickRegion, onRefresh }: {compact?:boolean;onPickRegion?:(name:string,cells?:boolean)=>void;onRefresh?:()=>void}) {
  const [data,setData]=useState<NetworkSnapshot|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[filter,setFilter]=useState('');
  const load=useCallback(async(signal?:AbortSignal)=>{
    setBusy(true);setError('');
    try{const r=await fetch('/network-status.json',{cache:'no-store',signal});if(!r.ok)throw Error('The measured inventory is unavailable.');const d=await r.json() as NetworkSnapshot;if(d.schemaVersion!==1||!d.measuredAt)throw Error('Inventory format unavailable.');setData(d);}
    catch(e){if(!signal?.aborted)setError(e instanceof Error?e.message:'Inventory unavailable.');}
    finally{if(!signal?.aborted)setBusy(false);}
  },[]);
  useEffect(()=>{const c=new AbortController();void load(c.signal);return()=>c.abort();},[load]);
  const matches=data?.regions.filter(r=>`${r.label} ${r.id} ${r.country}`.toLowerCase().includes(filter.trim().toLowerCase()))??[];
  return <details className={`network-status ${compact?'network-compact':''}`} open={compact?undefined:true} data-network-status>
    <summary><Database size={15}/><span><b>Offline network</b><small>{data?`${data.counts.regionalGraphs} graph files · ${data.counts.countyFiles} county maps`:'Measuring available data…'}</small></span><span className="network-partial">Partial coverage</span></summary>
    <div className="network-body">
      <div className="network-date"><span>{data?`Snapshot ${new Date(data.measuredAt).toLocaleString()}`:'No measured snapshot'}</span><button type="button" className="quiet-btn" aria-label="Refresh network inventory" disabled={busy} onClick={()=>{onRefresh?.();void load();}}><RefreshCw size={13} className={busy?'spin':''}/>Refresh</button></div>
      {error&&<p role="status">{error} {data?'Showing the last loaded snapshot.':''}</p>}
      {data&&<>
        <div className="network-metrics"><div><strong>{number(data.database.roadWayIds)}</strong><small>Unique OSM road-way IDs</small></div><div><strong>{number(data.database.taggedAddressNodes)}</strong><small>Exact tagged address nodes</small></div></div>
        <p className="network-note">Database measured {new Date(data.databaseMeasuredAt).toLocaleString()}. Physical road/address completeness: <b>unknown</b>, not 100%. Overlapping road layers are not added together.</p>
        <div className="network-countries">{data.countries.map(c=><div key={c.code}><b>{country[c.code]||c.code}</b><span>{c.availableSources}/{c.catalogSources} regional source areas</span><small>{c.fullRegions} full graphs · {c.backbones} highway layers</small></div>)}</div>
        <dl className="network-facts"><div><dt>Census primary/secondary sources</dt><dd>{data.counts.censusStateFiles}/{data.counts.censusStateCatalog}</dd></div><div><dt>Census county sources</dt><dd>{data.counts.countyFiles}/{data.counts.countyCatalog} ({(100*data.counts.countyFiles/data.counts.countyCatalog).toFixed(1)}%)</dd></div><div><dt>Hash-bound shard joins</dt><dd>{data.counts.exactJoins}</dd></div><div><dt>Separate graph groups</dt><dd>{data.counts.connectedGroups}</dd></div></dl>
        <p className="network-note">Source-file percentages are not real-world coverage. Census layers support display, named-street search and planning, not verified legal turns. Joins prove shared source geometry—not every possible route. Arbitrary continental A-to-B and local-only continental routing remain incomplete.</p>
        {data.counts.staleJoins>0&&<p className="network-warning">{data.counts.staleJoins} stale or unavailable joins excluded. No gap is bridged with an invented road.</p>}
        {data.compression&&<p className="network-compression"><CheckCircle2 size={14}/><span><b>{(data.compression.saved/1048576).toFixed(2)} MiB saved · {data.compression.savedPct.toFixed(2)}%</b><small>{data.compression.exact?'Byte-exact lossless round trips verified.':'Compression verification incomplete.'} Same watch decoder; no address interpolation.</small></span></p>}
        <details className="network-regions"><summary>Verified locations <ChevronRight size={13}/></summary><input value={filter} onChange={e=>setFilter(e.target.value)} aria-label="Search verified network locations" placeholder="Find a state, province or country…"/>
          <div className="network-region-list">{matches.map(r=><div key={r.id}><span><b>{r.label}</b><small>{r.scope==='backbone'?'Highway layer':r.scope==='subregion'?'Bounded local graph':'Regional road graph'} · {(r.graphBytes/1048576).toFixed(2)} MiB · {number(r.ways)} ways{r.addresses?` · ${number(r.addresses)} exact addresses`:''}</small></span>{onPickRegion&&<button type="button" className="quiet-btn" aria-label={`Find downloads for ${r.label}`} onClick={()=>onPickRegion(r.parent,r.scope==='subregion')}>View<ChevronRight size={12}/></button>}</div>)}{!matches.length&&<p>No verified source matches this search.</p>}</div>
        </details>
        <p className="network-note"><b>On the server ≠ on this device.</b> Use Save, then Verify saved files. SHA-256 readback checks bytes; browser storage can still be evicted. WatchOS retention and full-screen GPS require hardware testing.</p>
      </>}
    </div>
  </details>;
}
