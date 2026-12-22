import React from 'react';
import { Caravan, Church, Fuel, GraduationCap, LifeBuoy, MapPin, Martini, Mountain, Pill, Landmark, School, Search, ShoppingBag, Tent, Trees, Utensils, Wrench, X } from 'lucide-react';
import type { PoiRecord } from '../types/navigation';
import { nearbyChoices, type NearbyCategory } from '../engine/nearbyPlaces';
import { compareToAreaAverage, formatGasPrice, GAS_GRADES, type GasPriceSettings, type GasReferencePrice } from '../engine/gasPrices';

const CATEGORY_ICON: Record<NearbyCategory, React.ComponentType<{ className?: string }>> = {
  food: Utensils, fuel: Fuel, landmark: Mountain, service: LifeBuoy, campus: GraduationCap, nightlife: Martini, faith: Church, school: School, mall: ShoppingBag, park: Trees, rvpark: Caravan, campsite: Tent, autorepair: Wrench, pharmacy24: Pill, cityhall: Landmark,
};

export interface NearbyPanelProps {
  category: NearbyCategory | null;
  points: PoiRecord[];
  message: string;
  busy: boolean;
  onSearch: (category: NearbyCategory) => void;
  onShowMap: () => void;
  onSelect: (place: PoiRecord) => void;
  onClear: () => void;
  gasSettings?: GasPriceSettings;
  onChangeGasSettings?: (next: GasPriceSettings) => void;
  gasReference?: GasReferencePrice | null;
  gasBusy?: boolean;
}

export function NearbySearchPanel({ category, points, message, busy, onSearch, onShowMap, onSelect, onClear, gasSettings, onChangeGasSettings, gasReference, gasBusy }: NearbyPanelProps) {
  const showGas = category === 'fuel';
  return <section aria-label="Search around" data-nearby-search className="rounded-md border border-teal-800/80 bg-teal-950/30 p-2 text-[10px] text-zinc-100">
    <header className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 font-black text-teal-200" title="Online searches send an approximate location to the map provider; saved packs stay on the device."><Search className="h-3.5 w-3.5" aria-hidden /> Nearby</span>
      {category && <button type="button" aria-label="Clear nearby places" className="p-1" onClick={onClear}><X className="h-3 w-3" /></button>}
    </header>
    <div role="group" aria-label="Place type" className="mt-1.5 grid grid-cols-5 gap-1">
      {nearbyChoices.map(c => { const Icon = CATEGORY_ICON[c.id]; const on = category === c.id; return (
        <button type="button" key={c.id} aria-pressed={on} aria-label={c.label} title={c.label} onClick={() => onSearch(c.id)}
          className={`flex h-9 flex-col items-center justify-center rounded border ${on ? 'border-teal-400 bg-teal-800 text-white' : 'border-zinc-700 bg-zinc-900 text-zinc-200'}`}>
          <Icon className="h-4 w-4" aria-hidden />
          {on && <span className="text-[7.5px] font-black leading-none">{c.label}</span>}
        </button>); })}
    </div>
    {showGas && gasSettings && onChangeGasSettings && (
      <div className="mt-2 rounded border border-cyan-800/70 bg-cyan-950/40 p-1.5" data-gas-settings>
        <div className="text-[8.5px] font-black text-cyan-200">⛽ FUEL GRADE & COMPARISON</div>
        <div className="mt-1 grid grid-cols-4 gap-1">
          {GAS_GRADES.map(g => (
            <button
              key={g.id}
              type="button"
              aria-pressed={gasSettings.grade === g.id}
              onClick={() => onChangeGasSettings({ ...gasSettings, grade: g.id })}
              className={`rounded border px-1 py-1 text-[8px] font-bold ${gasSettings.grade === g.id ? 'border-cyan-400 bg-cyan-700 text-white' : 'border-zinc-700 bg-zinc-900 text-zinc-300'}`}
            >
              {g.label}
            </button>
          ))}
        </div>
        <div className="mt-1 flex items-center justify-between gap-1 text-[8.5px]">
          <span className="text-zinc-400">Compare within</span>
          <div className="flex gap-1">
            {[5, 10, 20, 50].map(mi => (
              <button
                key={mi}
                type="button"
                aria-pressed={gasSettings.radiusMi === mi}
                onClick={() => onChangeGasSettings({ ...gasSettings, radiusMi: mi })}
                className={`rounded border px-1.5 py-0.5 font-bold ${gasSettings.radiusMi === mi ? 'border-cyan-400 bg-cyan-700 text-white' : 'border-zinc-700 bg-zinc-900 text-zinc-300'}`}
              >
                {mi} mi
              </button>
            ))}
          </div>
        </div>
        <p className="mt-1 text-[8px] leading-snug text-cyan-100/90" role="status">
          {gasBusy
            ? 'Fetching EIA regional weekly average…'
            : gasReference
              ? `${gasReference.regionLabel ?? 'EIA'} (${gasReference.grade}): ${formatGasPrice(gasReference.priceUsdPerGallon)}${gasReference.regionalDeltaUsd !== null && gasReference.regionalDeltaUsd !== undefined ? ` · ${gasReference.regionalDeltaUsd <= 0 ? `▼ $${Math.abs(gasReference.regionalDeltaUsd).toFixed(2)} below` : `▲ $${gasReference.regionalDeltaUsd.toFixed(2)} above`} US avg` : ''}${gasReference.weekEnding ? ` · wk ${gasReference.weekEnding}` : ''}. Station pump prices within ${gasSettings.radiusMi} mi require a licensed feed and are not published here.`
              : 'EIA weekly average unavailable. Station pump prices require a licensed feed and are not published here.'}
        </p>
      </div>
    )}
    {category && <p role="status" aria-live="polite" className="my-1.5 text-[9px] text-teal-100">{message || (busy?'Searching mapped places…':'No results yet')}</p>}
    {points.length > 0 && <>
      <button type="button" className="mb-1 flex w-full items-center justify-center gap-1.5 rounded bg-teal-600 py-1.5 font-black text-white" onClick={onShowMap}><MapPin className="h-3 w-3" /> Show nearby markers</button>
      <ul className="watch-scroll max-h-28 divide-y divide-zinc-800 overflow-y-auto">
        {points.map(p => {
          const isFuel = p.kind === 'fuel';
          const comparison = isFuel ? compareToAreaAverage(null, gasReference?.priceUsdPerGallon ?? null) : 'UNKNOWN';
          return (
            <li key={p.id}>
              <button type="button" onClick={()=>onSelect(p)} className="block w-full rounded px-1.5 py-1 text-left hover:bg-zinc-800">
                <span className="block break-words font-bold">{isFuel ? '⛽ ' : p.kind === 'food' ? '🍽 ' : ''}{p.name}</span>
                <span className="text-[8px] text-zinc-400">{p.sub}</span>
                {isFuel && (
                  <span className="block text-[8px] text-cyan-200/90">
                    {gasReference?.priceUsdPerGallon !== null && gasReference?.priceUsdPerGallon !== undefined
                      ? `EIA avg ${formatGasPrice(gasReference.priceUsdPerGallon)} · station price not published · ${comparison === 'UNKNOWN' ? 'comparison unavailable' : comparison}`
                      : 'Station price not published · EIA avg unavailable'}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </>}
  </section>;
}
