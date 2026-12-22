import { useEffect, useRef, useState } from 'react';
import { ArrowDownUp, ArrowRight, Bookmark, Check, CarFront, Footprints, LocateFixed, MapPin, Navigation, Route, Search, ShieldCheck } from 'lucide-react';
import { searchPlacesEverywhere } from '../engine/geocoder';
import type { GeocodedPlace } from '../types/navigation';
import type { WatchExternalControls } from './WatchApp';
import { GOLDEN_JOURNEY, type JourneyInput, type JourneyPoint } from '@/lib/journeys';

type Props = { ctrl: WatchExternalControls | null; initial?: JourneyInput; onClose: () => void };
export function WorkspacePlanner({ ctrl, initial = GOLDEN_JOURNEY, onClose }: Props) {
  const [points, setPoints] = useState<[JourneyPoint | null, JourneyPoint | null]>([initial.origin, initial.destination]);
  const [queries, setQueries] = useState([initial.origin.label, initial.destination.label]);
  const [profile, setProfile] = useState<JourneyInput['profile']>(initial.profile);
  const [results, setResults] = useState<{ field: number; places: GeocodedPlace[] } | null>(null);
  const [searching, setSearching] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState(initial.name);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  // Geolocation has no cancel API. This generation binds every callback to the
  // exact user intent that requested it, independently of React's render timing.
  const generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; request.current?.abort(); };
  }, []);
  const reset = () => { setReady(false); setSaved(false); setError(''); };
  const cancelLookup = () => {
    generation.current++;
    request.current?.abort();
    request.current = null;
    setSearching(null);
    setResults(null);
  };
  const updateQuery = (field: number, value: string) => {
    cancelLookup();
    setQueries(old => old.map((query, i) => i === field ? value : query));
    setPoints(old => { const next: [JourneyPoint | null, JourneyPoint | null] = [...old]; next[field] = null; return next; });
    reset();
  };
  const choose = (field: number, value: JourneyPoint) => {
    cancelLookup();
    setPoints(old => { const next: [JourneyPoint | null, JourneyPoint | null] = [...old]; next[field] = value; return next; });
    setQueries(old => old.map((query, i) => i === field ? value.label : query));
    reset();
  };
  const search = async (field: number) => {
    if (busy || queries[field].trim().length < 2) return;
    cancelLookup();
    const version = generation.current;
    const controller = new AbortController();
    request.current = controller;
    setSearching(field); setError('');
    try {
      const places = await searchPlacesEverywhere(queries[field], { limit: 6, biasLat: points[0]?.lat ?? 39.75, biasLon: points[0]?.lon ?? -105.22, signal: controller.signal });
      if (controller.signal.aborted || !mounted.current || version !== generation.current) return;
      setResults({ field, places });
      if (!places.length) setError('No matching place found. Try a more specific location or enter latitude, longitude.');
    } catch {
      if (!controller.signal.aborted && mounted.current && version === generation.current) setError('Search is unavailable. You can still enter exact coordinates.');
    } finally {
      if (!controller.signal.aborted && mounted.current && version === generation.current) setSearching(null);
    }
  };
  const locate = () => {
    if (!navigator.geolocation) { setError('This browser does not expose location. Enter an origin instead.'); return; }
    cancelLookup();
    const version = generation.current;
    setSearching(0); setError('');
    navigator.geolocation.getCurrentPosition(position => {
      if (!mounted.current || version !== generation.current) return;
      const { latitude, longitude, accuracy } = position.coords;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 85.051129 || Math.abs(longitude) > 180) {
        setSearching(null); setError('This location cannot be displayed on the map. Enter another origin.'); return;
      }
      choose(0, { lat: latitude, lon: longitude, label: Number.isFinite(accuracy) ? `My location (±${Math.ceil(accuracy)} m)` : 'My location (accuracy unknown)' });
    }, () => {
      if (mounted.current && version === generation.current) { setError('Location permission was denied or a fix was unavailable. Enter your origin manually.'); setSearching(null); }
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 });
  };
  const calculate = async () => {
    if (!ctrl || !points[0] || !points[1]) { setError('Search and select both endpoints first. Coordinates are also supported.'); return; }
    if (points[0].lat === points[1].lat && points[0].lon === points[1].lon) { setError('Origin and destination must be different.'); return; }
    cancelLookup(); setBusy(true); setError(''); setReady(false); setSaved(false);
    try {
      const ok = await ctrl.prepareWorkspaceRoute(points[0], points[1], profile);
      if (mounted.current) { setReady(ok); if (!ok) setError('No usable route was prepared. Check network access, endpoint locations, and downloaded graph coverage. No road connection was invented.'); }
    } catch { if (mounted.current) setError('Route preparation failed. Please try again.'); }
    finally { if (mounted.current) setBusy(false); }
  };
  const save = async () => {
    if (!points[0] || !points[1] || saving) return;
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/journeys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() || points[1].label, origin: points[0], destination: points[1], profile }) });
      const body = await response.json();
      if (!response.ok) throw Error(body.error || 'Could not save route.');
      if (mounted.current) setSaved(true);
    } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : 'The route could not be saved.'); }
    finally { if (mounted.current) setSaving(false); }
  };
  return <div className="workspace-planner">
    <div className="planner-intro"><span className="planner-icon"><Route size={23} /></span><div><h2>A new way to get there.</h2><p>Choose your endpoints. We’ll find the road.</p></div></div>
    <div className="travel-profiles" aria-label="Travel profile">
      <button className={profile === 'AUTO_FAST' ? 'selected' : ''} aria-pressed={profile === 'AUTO_FAST'} disabled={busy} onClick={() => { cancelLookup(); setProfile('AUTO_FAST'); reset(); }}><CarFront size={17} /> Auto navigation</button>
      <button className={profile === 'TOPO_TREK' ? 'selected' : ''} aria-pressed={profile === 'TOPO_TREK'} disabled={busy} onClick={() => { cancelLookup(); setProfile('TOPO_TREK'); reset(); }}><Footprints size={17} /> Trek &amp; trails</button>
    </div>
    <div className="planner-endpoints">
      {[0, 1].map(field => <div className="planner-field" key={field}>
        <label htmlFor={`route-endpoint-${field}`}>{field === 0 ? 'STARTING POINT' : 'DESTINATION'} {points[field] && <Check size={12} />}</label>
        <form onSubmit={event => { event.preventDefault(); void search(field); }} className="place-input"><MapPin size={17} /><input id={`route-endpoint-${field}`} autoComplete="off" maxLength={200} value={queries[field]} disabled={busy} placeholder={field === 0 ? 'City, address, or coordinates' : 'Where would you like to go?'} onChange={event => updateQuery(field, event.target.value)} /><button type="submit" disabled={busy || searching !== null || queries[field].trim().length < 2} aria-label={`Search ${field === 0 ? 'origin' : 'destination'}`}>{searching === field ? <span className="small-spinner" /> : <Search size={16} />}</button></form>
        {points[field] && <small className="point-coordinates">{points[field]!.lat.toFixed(5)}, {points[field]!.lon.toFixed(5)}</small>}
        {results?.field === field && results.places.length > 0 && <div className="place-results" aria-label="Location results">{results.places.map(place => <button key={place.id} onClick={() => choose(field, { lat: place.lat, lon: place.lon, label: place.name })}><MapPin size={15} /><span><b>{place.name}</b><small>{place.subtitle}</small></span><ArrowRight size={14} /></button>)}</div>}
      </div>)}
      <button className="swap-endpoints" aria-label="Swap origin and destination" disabled={busy} onClick={() => { cancelLookup(); setPoints([points[1], points[0]]); setQueries([queries[1], queries[0]]); reset(); }}><ArrowDownUp size={16} /></button>
    </div>
    <button className="locate-link" onClick={locate} disabled={busy || searching !== null}><LocateFixed size={14} /> Use my current location</button>
    <div className="planner-disclosure"><ShieldCheck size={17} /><p>Routing uses available mapped roads. Online requests share endpoints with the routing provider. Offline routing requires a connected, saved graph. Always follow local signs and restrictions.</p></div>
    {error && <div className="workspace-error" role="alert">{error}</div>}
    {ready ? <div className="prepared-route"><div className="prepared-heading"><Check size={18} /><b>Route preview ready</b><span>{ctrl?.routeInfo ? (ctrl.routeInfo.km * .621371).toFixed(1) + ' mi' : ''}</span></div><label htmlFor="journey-name">Name this route</label><input id="journey-name" maxLength={100} value={name} onChange={event => { setName(event.target.value); setSaved(false); }} /><div className="prepared-actions"><button className="quiet-btn" onClick={save} disabled={saved || saving}>{saved ? <Check size={15} /> : <Bookmark size={15} />} {saved ? 'Saved to your library' : saving ? 'Saving…' : 'Save endpoints'}</button><button className="primary-act" onClick={onClose}>View route <ArrowRight size={15} /></button></div><small>Saved endpoints are private to this browser’s workspace. They are not an offline map download.</small></div> : <button className="primary-act calculate-route" onClick={calculate} disabled={busy || !ctrl || !points[0] || !points[1]}>{busy ? <span className="small-spinner" /> : <Navigation size={16} />} {busy ? 'Finding a mapped route…' : 'Calculate route'} {!busy && <ArrowRight size={16} />}</button>}
  </div>;
}
