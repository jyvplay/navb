import { useEffect, useState } from 'react';
import { illustrateSheetFlowMm, KM_PER_MILE, weatherProfileFresh, type WeatherCheckpoint, type WeatherRouteProfile, type WetRisk } from '../engine/weatherRisk';
import { nextWeatherNotices } from '../engine/routeWeather';
import { CURB_WEIGHT_PRESETS, parseTireSize, vehicleSpeedAdvice } from '../engine/hydroplaning';
import { HydroplaneSign } from './HydroplaneSign';
import { hydroSeverity } from '../engine/hazardSign';

const riskColor: Record<WetRisk | 'Beyond route', string> = {
  Low: 'text-emerald-300', Medium: 'text-amber-300', High: 'text-rose-300', Unknown: 'text-zinc-300', 'Beyond route': 'text-zinc-400',
};
export function weatherEncounter(p: WeatherCheckpoint, progressKm: number, estimateElapsedMin = 0): string {
  const mi = Math.max(0, p.alongKm - progressKm) / KM_PER_MILE;
  return mi < 0.25 ? 'Near here' : `${mi < 10 ? mi.toFixed(1) : mi.toFixed(0)} mi · ~${Math.max(1, Math.round(p.etaMin - estimateElapsedMin))} min`;
}
const noticeLabel = (p: WeatherCheckpoint) => p.storm === 'Official warning'
  ? (p.alert?.event ?? 'NWS storm warning') : p.storm ?? 'Storm signal';

export function RouteWeatherReadout({ profile, busy = false, showVehicle = false }: { profile: WeatherRouteProfile | null; busy?: boolean; showVehicle?: boolean }) {
  const ready = weatherProfileFresh(profile) && nextProfileOnline();
  const first = ready ? nextWeatherNotices(profile, profile.startKm) : {};
  const peakHistory = ready ? profile.checkpoints.reduce<number | null>((v, p) => p.past72hMm === null ? v : Math.max(v ?? 0, p.past72hMm), null) : null;
  const peakRain = ready ? profile.checkpoints.reduce<number | null>((v, p) => p.arrivalHourMm === null ? v : Math.max(v ?? 0, p.arrivalHourMm), null) : null;
  return <div data-route-weather className="space-y-2 text-[10px] text-zinc-300">
    {!ready ? <div role="status" className="rounded border border-zinc-700 bg-zinc-950/70 p-2">
      {busy ? 'Checking route weather…' : profile ? 'Live route weather is stale or offline. Check official warnings before travel.' : 'Plan a route and sync to check 72-hour rain history and conditions ahead. Live data needs internet.'}
    </div> : <>
      <div className="flex flex-wrap gap-x-2 gap-y-0.5 font-mono text-[8.5px] text-zinc-400" role="status">
        <span>{((profile.endKm - profile.startKm) / KM_PER_MILE).toFixed(1)} mi scanned</span>
        <span>{new Date(profile.fetchedAt).toISOString().slice(11,16)} UTC</span>
        <span>Model: {profile.modelStatus}</span>
        <span>{profile.officialStatus === 'checked' ? 'NWS polygons checked' : profile.officialStatus === 'outside' ? 'NWS not available here' : 'NWS unavailable'}</span>
      </div>
      {first.storm && <div className="rounded border border-rose-600/70 bg-rose-950/60 p-2 text-rose-100" data-route-storm>
        <b>Serious storm ahead: {noticeLabel(first.storm)}</b><div>{weatherEncounter(first.storm, profile.startKm)} · first sampled point</div>
      </div>}
      {first.wet && <div className="rounded border border-amber-500/60 bg-amber-950/60 p-2 text-amber-100" data-route-water>
        <span className="flex items-center gap-1.5"><HydroplaneSign severity={hydroSeverity(first.wet.risk, Boolean(first.wet.alert?.flood))} size={26} /><b>{first.wet.risk} hydroplaning risk</b> · {weatherEncounter(first.wet, profile.startKm)}</span>
        <div>{first.wet.alert?.flood ? 'NWS flood warning at a sampled point.' : first.wet.hydro ? first.wet.hydro.reasons.join(' · ') : 'Modeled rain; roadway water depth is unknown.'}</div>
        {first.wet.hydro && <div className="text-[9px] text-amber-200/80">Gallaway film {first.wet.hydro.filmMm} mm (reference pavement){first.wet.hydro.onsetMph ? ` · onset ≈${first.wet.hydro.onsetMph} mph @32 psi, 4/32 in tread` : ''} · 72 h API {first.wet.hydro.apiMm} mm</div>}
      </div>}
      <dl className="divide-y divide-zinc-800 rounded border border-zinc-700 bg-zinc-950/80" aria-label="Hydroplaning exposure by look-ahead distance">
        {profile.horizons.map(row => <div key={row.miles} className="flex items-center justify-between px-2 py-1" data-weather-horizon={row.miles}>
          <dt>Next {row.miles} mi <span className="ml-1 text-[8px] text-zinc-500">{row.modeled}/{row.samples} modeled</span></dt>
          <dd className={`font-bold ${riskColor[row.risk]}`}>{row.risk}{(() => { const hit = profile.checkpoints.find(p => p.distanceKm <= row.miles * KM_PER_MILE + 0.01 && p.risk === row.risk && (row.risk === 'High' || row.risk === 'Medium')); return hit ? <span className="ml-1 font-normal text-[8.5px] text-zinc-400">in {weatherEncounter(hit, profile.startKm)}</span> : null; })()}</dd>
        </div>)}
      </dl>
      <div className="text-[9px] text-zinc-400">Max at sampled points: 72h liquid rain {peakHistory === null ? 'unknown' : `${peakHistory} mm`} · arrival-hour liquid rain {peakRain === null ? 'unknown' : `${peakRain} mm`}. Estimates use normal route ETA, not demo speed.</div>
      <div className="text-[9px] leading-snug text-zinc-400">High: consider delaying or avoiding the area. Medium: expect possible wet pavement and adjust to observed conditions. Open-Meteo historical model hours and forecast, not pavement readings. U.S. NWS polygons matched only at sampled points and estimated arrival times. No alert is not proof of safety. Hydroplaning is possible even at low speeds; <b className="text-zinc-200">never drive into floodwater.</b></div>
    </>}
    {showVehicle && <WetWeatherVehicle profile={ready ? profile : null} />}
  </div>;
}

function nextProfileOnline() { return typeof navigator === 'undefined' || navigator.onLine !== false; }
const PREF = 'watchnav.wet-vehicle.v1';
const EMPTY = { model: '', tire: '', passengers: '', luggage: '', placardLbs: '', placardPsi: '', measuredPsi: '', curbLbs: '', treadIn32: '' };

function WetWeatherVehicle({ profile }: { profile: WeatherRouteProfile | null }) {
  const [vehicle, setVehicle] = useState(EMPTY);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const data = JSON.parse(localStorage.getItem(PREF) ?? '{}');
      setVehicle(Object.fromEntries(Object.keys(EMPTY).map(k => [k, typeof data?.[k] === 'string' ? data[k].slice(0, 72) : ''])) as typeof EMPTY);
    } catch { /* private browsing */ }
    setReady(true);
  }, []);
  useEffect(() => { if (ready) try { localStorage.setItem(PREF, JSON.stringify(vehicle)); } catch { /* private browsing */ } }, [ready, vehicle]);
  const entry = (key: keyof typeof EMPTY, label: string, numeric = false) => <label className="block text-[9px] text-zinc-400" key={key}>{label}
    <input className="mt-0.5 block w-full min-w-0 rounded border border-zinc-700 bg-black px-1.5 py-1 text-[11px] text-white" maxLength={72} value={vehicle[key]}
      inputMode={numeric ? 'decimal' : 'text'} onChange={e => setVehicle(v => ({ ...v, [key]: e.target.value }))} />
  </label>;
  const value = (s: string, min: number, max: number) => s.trim() && /^\d+(\.\d+)?$/.test(s.trim()) && +s >= min && +s <= max ? +s : null;
  const passenger = value(vehicle.passengers, 0, 8000), cargo = value(vehicle.luggage, 0, 8000), limit = value(vehicle.placardLbs, 1, 12000);
  const psi = value(vehicle.measuredPsi, 1, 140), target = value(vehicle.placardPsi, 1, 140);
  const payload = passenger === null || cargo === null ? null : passenger + cargo;
  return <details className="rounded border border-sky-900 bg-black/60 p-2">
    <summary className="cursor-pointer font-bold text-sky-200">Vehicle &amp; wet-weather check</summary>
    <div className="mt-2 space-y-2">
      <label className="block text-[9px] text-zinc-400">Preset (approx. base-trim curb weight; edit to your exact trim)
        <select className="mt-0.5 block w-full rounded border border-zinc-700 bg-black px-1 py-1 text-[11px] text-white" value="" onChange={e => { const p = CURB_WEIGHT_PRESETS.find(x => x.name === e.target.value); if (p) setVehicle(v => ({ ...v, model: p.name, curbLbs: String(p.lbs), tire: v.tire || p.tire, placardPsi: v.placardPsi || String(p.psi) })); }}>
          <option value="">Choose…</option>{CURB_WEIGHT_PRESETS.map(p => <option key={p.name}>{p.name}</option>)}
        </select></label>
      {entry('model', 'Exact vehicle model and trim')}{entry('tire', 'Tire size / load index (e.g. 225/55R17 97)')}
      <div className="grid grid-cols-2 gap-2">{entry('curbLbs', 'Curb weight (lb, door/owner manual)', true)}{entry('treadIn32', 'Tread depth (1/32 in, measured)', true)}</div>
      <div className="grid grid-cols-2 gap-2">{entry('passengers', 'All occupants (lb)', true)}{entry('luggage', 'Cargo / added load (lb)', true)}{entry('placardLbs', 'Placard load limit (lb)', true)}{entry('placardPsi', 'Placard cold PSI (this tire)', true)}{entry('measuredPsi', 'Measured cold PSI (this tire)', true)}</div>
      {payload !== null && <div className={limit !== null && payload > limit ? 'text-rose-300' : 'text-zinc-300'}>Entered load {payload.toFixed(0)} lb{limit === null ? ' · enter placard limit to compare.' : payload > limit ? ' · exceeds your entered placard limit. Reduce load before departure.' : ' · within entered combined limit. Axle loads not checked.'}</div>}
      {psi !== null && target !== null && psi < target && <div className="text-amber-300">Measured pressure is below the entered placard value. Confirm the correct cold pressure for each axle before departing.</div>}
      <SpeedAdviceView vehicle={vehicle} profile={profile} payload={payload} />
      <p>Saved only on this device. This does not look up manufacturer specifications or certify a safe speed. On wet roads, slow before curves, leave more space and follow official instructions. If water covers the road, stop somewhere safe or turn around.</p>
      <SheetFlowExample />
    </div>
  </details>;
}

function SheetFlowExample() {
  const [inputs, set] = useState({ rain: '', length: '', slope: '', roughness: '' });
  const values = [inputs.rain, inputs.length, inputs.slope, inputs.roughness];
  const depth = values.every(v => v.trim()) ? illustrateSheetFlowMm(+values[0], +values[1], +values[2], +values[3]) : null;
  return <details className="rounded border border-zinc-700 p-2">
    <summary className="cursor-pointer text-zinc-200">Optional drainage illustration</summary>
    <p className="my-1">Manning sheet flow on a uniform slope (FHWA HEC-22). Enter measured assumptions. Not water depth on your route and not a model of puddles or blocked drains.</p>
    <div className="grid grid-cols-2 gap-1">{([['rain', 'Rain (mm/h)'], ['length', 'Flow path (m)'], ['slope','Slope (%)'], ['roughness','Manning n']] as const).map(([k,label]) => <label key={k}>{label}<input className="block w-full rounded border border-zinc-700 bg-black p-1" inputMode="decimal" value={inputs[k]} onChange={e=>set(v=>({...v,[k]:e.target.value.slice(0,12)}))} /></label>)}</div>
    {depth !== null && <div className="mt-1 text-sky-300">Idealized film: {depth.toFixed(2)} mm. Not a driving recommendation.</div>}
  </details>;
}

function SpeedAdviceView({ vehicle, profile, payload }: { vehicle: typeof EMPTY; profile: WeatherRouteProfile | null; payload: number | null }) {
  const num = (s: string, lo: number, hi: number) => /^\d+(\.\d+)?$/.test(s.trim()) && +s >= lo && +s <= hi ? +s : null;
  const tire = parseTireSize(vehicle.tire), curb = num(vehicle.curbLbs, 1200, 12000);
  const psi = num(vehicle.measuredPsi, 15, 110) ?? num(vehicle.placardPsi, 15, 110), tread = num(vehicle.treadIn32, 0, 20);
  if (!tire || curb === null || psi === null) return <div className="rounded border border-zinc-700 p-2 text-zinc-400">Enter tire size, curb weight and cold PSI for an illustrative vehicle check. A safe driving speed cannot be calculated from forecast data.</div>;
  const treadUsed = tread ?? 4;
  // Worst modeled point within the next 50 mi (rain at arrival, or water still draining from the last hour).
  const ahead = (profile?.checkpoints ?? []).filter(p => p.distanceKm <= 50 * KM_PER_MILE && p.hydro);
  const worst = ahead.reduce<WeatherCheckpoint | null>((w, p) => !w || (p.hydro!.filmMm > w.hydro!.filmMm || (p.hydro!.ponding && !w.hydro!.ponding)) ? p : w, null);
  if (!worst || !profile) return <div className="rounded border border-zinc-700 p-2 text-zinc-400">Route weather unavailable. Road water and hydroplaning risk are unknown; no speed recommendation is available.</div>;
  const rain = Math.max(worst.arrivalHourMm ?? 0, 0);
  const a = vehicleSpeedAdvice({ curbLbs: curb, payloadLbs: payload ?? 0, tire, psi, treadIn32: treadUsed }, rain, Boolean(worst?.hydro?.ponding));
  return <div className="rounded border border-sky-700 bg-sky-950/40 p-2 text-sky-100" data-speed-advice>
    <div className="font-bold">Road water depth is unknown. No safe speed can be determined.</div>
    <div className="text-[9px] text-sky-200/80">{worst ? `Worst point ${weatherEncounter(worst, profile!.startKm)} · ${rain} mm/h modeled` : 'No modeled route point within 50 mi'} · tread {treadUsed}/32{tread === null ? ' (assumed; enter measured)' : ''} · {psi} psi</div>
    <div className="text-[9px] text-sky-200/70">Approximate front tire load {a.perTireLbs} lb{a.tireCapacityLbs ? ` / ${a.tireCapacityLbs} lb estimated rating` : ''} · assumed footprint {a.patchLengthIn} in long (FAR {a.footprintAspect}).</div>
    {a.notes.filter(n => n.includes('exceeds') || n.startsWith('Tread')).map(n => <div key={n} className={a.overloaded && n.includes('exceeds') ? 'text-rose-300' : 'text-[9px] text-sky-200/70'}>{n}</div>)}
    <div className="text-[8.5px] text-zinc-400">The forecast does not measure pavement, puddles, tire condition or visibility. Slow for observed conditions and never drive into floodwater.</div>
  </div>;
}
