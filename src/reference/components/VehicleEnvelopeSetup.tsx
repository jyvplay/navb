'use client';

import { useEffect, useState } from 'react';
import { Gauge, Save } from 'lucide-react';
import { readVehicleEnvelope, saveVehicleEnvelope, VEHICLE_ENVELOPE_EVENT, type VehicleEnvelope } from '../engine/vehicleEnvelope';
import {
  conservativeCornerInputs,
  DEFAULT_CORNER_TARGET_G,
  MAX_CORNER_TARGET_G,
  MIN_CORNER_TARGET_G,
  PUBLISHED_SKIDPAD_TESTS,
  SKIDPAD_CAP_FRACTION,
  SKIDPAD_REVIEW_DATE,
  testsForVehicle,
} from '../engine/skidpadEvidence';

export function useVehicleEnvelope(vehicleId: string): VehicleEnvelope {
  const [value, setValue] = useState<VehicleEnvelope>(() => readVehicleEnvelope(vehicleId));
  useEffect(() => {
    const refresh = () => setValue(readVehicleEnvelope(vehicleId));
    refresh();
    window.addEventListener(VEHICLE_ENVELOPE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(VEHICLE_ENVELOPE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [vehicleId]);
  return value;
}

export function VehicleEnvelopeSetup({ vehicleId }: { vehicleId: string }) {
  const current = useVehicleEnvelope(vehicleId);
  const [top, setTop] = useState(current.topMph?.toString() ?? '');
  const [g, setG] = useState(current.lateralG.toString());
  const [testId, setTestId] = useState(current.skidpadTestId ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    setTop(current.topMph?.toString() ?? '');
    setG(current.lateralG.toString());
    setTestId(current.skidpadTestId ?? '');
  }, [current]);

  const matchingTests = testsForVehicle(vehicleId);
  const preview = conservativeCornerInputs(vehicleId, {
    lateralG: Number(g),
    topMph: top.trim() ? Number(top) : null,
    skidpadTestId: testId || null,
  });
  const test = preview.matchedTest;

  return <section data-vehicle-envelope className="rounded-lg border border-amber-500/40 bg-amber-950/15 p-2 text-[10px] space-y-2">
    <h3 className="flex items-center gap-1 font-black text-amber-300"><Gauge size={13} /> VEHICLE MODEL SETUP</h3>
    <p className="text-[9px] text-zinc-300">A sprite covers multiple years/trims. It does not establish your vehicle&apos;s grip or speed limit. Reviewed {SKIDPAD_REVIEW_DATE}: {PUBLISHED_SKIDPAD_TESTS.length} individual instrumented test records, not an all-vehicle database.</p>
    <label className="block space-y-1">User-entered demo maximum (mph; optional)
      <input aria-label="Vehicle maximum simulation speed in mph" type="number" inputMode="decimal" min="10" max="350" step="0.1" value={top} onChange={e => setTop(e.target.value)} placeholder={test?.topSpeedMph ? `Source lists ${test.topSpeedMph} mph (${test.topSpeedBasis})` : 'Not configured'} className="block w-full rounded border border-zinc-600 bg-zinc-950 p-2 text-white" />
    </label>
    <label className="block space-y-1">Comfort model target g ({MIN_CORNER_TARGET_G}–{MAX_CORNER_TARGET_G}; default {DEFAULT_CORNER_TARGET_G})
      <input aria-label="Corner model lateral g" type="number" inputMode="decimal" min={MIN_CORNER_TARGET_G} max={MAX_CORNER_TARGET_G} step="0.01" value={g} onChange={e => setG(e.target.value)} className="block w-full rounded border border-zinc-600 bg-zinc-950 p-2 text-white" />
    </label>
    <label className="block space-y-1">Published skidpad test (exact year / trim / tires; optional)
      <select aria-label="Exact published skidpad test" value={testId} onChange={e => { setTestId(e.target.value); setConfirmed(false); }} className="block w-full rounded border border-zinc-600 bg-zinc-950 p-2 text-white">
        <option value="">No matching test confirmed</option>
        {matchingTests.map(row => <option key={row.id} value={row.id}>{row.year} {row.testedModel} · {row.measuredG.toFixed(2)}g</option>)}
      </select>
    </label>
    {test ? <div className="space-y-1 rounded border border-amber-500/35 p-1.5 text-[8px] text-zinc-200" data-skidpad-provenance>
      <p><b>Test, not a road limit:</b> {test.measuredG.toFixed(2)}g on a {test.skidpadDiameterFt}-ft skidpad; {test.tires}. One published vehicle/test, not an average of all cars.</p>
      <a href={test.sourceUrl} target="_blank" rel="noopener noreferrer" className="block text-sky-300 underline">Car and Driver test published {test.publishedOn} ↗</a>
      <p><b>Used for the corner display:</b> min({preview.comfortG.toFixed(2)}g comfort target, {SKIDPAD_CAP_FRACTION.toFixed(2)} × {test.measuredG.toFixed(2)}g = {preview.measuredCapG?.toFixed(3)}g) = <b>{preview.effectiveG.toFixed(3)}g</b>. The 20% factor is an app policy, not a published physical safety threshold.</p>
      <label className="flex items-start gap-1"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} aria-label="I confirmed the exact tested year trim and tires" /> I have checked the exact tested year, trim and tires. A different configuration must use “No matching test”.</label>
    </div> : <p className="text-[8px] text-zinc-400">{matchingTests.length ? 'No test selected. A generic multi-year sprite gets no measured skidpad g.' : 'No verified test for this sprite; no grip figure is guessed.'} {preview.comfortG.toFixed(2)}g is a conservative model preference, NOT the fleet-average g-limit.</p>}
    <button type="button" className="flex min-h-8 w-full items-center justify-center gap-1 rounded bg-amber-300 px-2 py-1 font-black text-black" onClick={() => {
      const speed = top.trim() ? Number(top) : null;
      const lateral = Number(g);
      if ((speed !== null && (!Number.isFinite(speed) || speed < 10 || speed > 350)) || !Number.isFinite(lateral) || lateral < MIN_CORNER_TARGET_G || lateral > MAX_CORNER_TARGET_G) {
        setMessage(`Use 10–350 mph or leave blank; comfort g must be ${MIN_CORNER_TARGET_G}–${MAX_CORNER_TARGET_G}.`);
        return;
      }
      if (testId && !confirmed && testId !== current.skidpadTestId) {
        setMessage('Confirm the exact year, trim and tires before saving a published test.');
        return;
      }
      try {
        saveVehicleEnvelope(vehicleId, { topMph: speed, lateralG: lateral, source: 'user', skidpadTestId: testId || null });
        setMessage('Saved on this device. Display model only—not a safe or legal corner speed.');
      } catch { setMessage('Device storage unavailable; settings were not saved.'); }
    }}><Save size={12} /> Save vehicle model</button>
    <p role="status" className="text-[8px] text-amber-100">{message || 'Road banking, current tire condition, weather, visibility, traffic, braking and closures are unmeasured. Obey posted limits and conditions. Max applies only to the demo.'}</p>
  </section>;
}
