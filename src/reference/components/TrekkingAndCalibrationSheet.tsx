import { useRef as useHelpRef } from 'react';
import { useHelpCollapse } from './useHelpCollapse';
import { Compass as CompassGlyph, MapPin as PinGlyph } from 'lucide-react';
import { IconTabs } from './IconTabs';
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Footprints,
  MapPin,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import { destinationPoint, haversineKm, initialBearingDeg } from '../engine/continentalRouter';
import { finalizeCalibrationRun, InertialPdrSensor } from '../engine/inertialPdr';
import { sampleOfflineElevationMeters } from '../engine/powerGovernor';
import {
  CalibrationProtocol,
  SemiGpsState,
  StrideCalibration,
  TrekLandmarkCategory,
  TrekWaypoint,
} from '../types/navigation';

interface TrekkingAndCalibrationSheetProps {
  initialTab?: 'LANDMARKS' | 'CALIBRATE';
  waypoints: TrekWaypoint[];
  semiGps: SemiGpsState;
  calibration: StrideCalibration;
  pdrSensor: InertialPdrSensor;
  onCheckWaypoint: (waypointId: string) => void;
  onToggleWaypointUnchecked: (waypointId: string) => void;
  onAddWaypoint: (wp: Omit<TrekWaypoint, 'id' | 'order' | 'checked'>) => void;
  onDeleteWaypoint: (id: string) => void;
  onArmMapTapWaypoint: () => void;
  onUpdateCalibration: (cal: StrideCalibration) => void;
  onRequestImuPermission: () => Promise<void>;
  onJumpToCoord: (lat: number, lon: number, zoomSpan?: number) => void;
  onClose: () => void;
}

const CATEGORY_BADGE: Record<TrekLandmarkCategory, { label: string; color: string }> = {
  RIVER: { label: 'River/Ford', color: 'text-sky-400 border-sky-500/40' },
  VALLEY: { label: 'Valley/Saddle', color: 'text-emerald-400 border-emerald-500/40' },
  PEAK: { label: 'Peak/Ridge', color: 'text-amber-300 border-amber-500/40' },
  MARKER: { label: 'Visible Marker', color: 'text-fuchsia-300 border-fuchsia-500/40' },
  STRUCTURE: { label: 'Man-Made POI', color: 'text-orange-300 border-orange-500/40' },
  WATER: { label: 'Spring/Water', color: 'text-cyan-300 border-cyan-500/40' },
};

export const TrekkingAndCalibrationSheet: React.FC<TrekkingAndCalibrationSheetProps> = ({
  initialTab = 'LANDMARKS',
  waypoints,
  semiGps,
  calibration,
  pdrSensor,
  onCheckWaypoint,
  onToggleWaypointUnchecked,
  onAddWaypoint,
  onDeleteWaypoint,
  onArmMapTapWaypoint,
  onUpdateCalibration,
  onRequestImuPermission,
  onJumpToCoord,
  onClose,
}) => {
  const [tab, setTab] = useState<'LANDMARKS' | 'CALIBRATE'>(initialTab);
  const helpRef = useHelpRef<HTMLDivElement>(null);
  const helpClick = useHelpCollapse(helpRef);
  const [showAddForm, setShowAddForm] = useState(false);

  // Add Waypoint Form State
  const [wpName, setWpName] = useState('Pine Creek Confluence');
  const [wpCat, setWpCat] = useState<TrekLandmarkCategory>('RIVER');
  const [wpNotes, setWpNotes] = useState('Visible white-water bend & willow thicket');
  const [projMode, setProjMode] = useState<'SIGHT_BEARING' | 'HERE'>('SIGHT_BEARING');
  const [sightBearing, setSightBearing] = useState<number>(Math.round(semiGps.headingDeg));
  const [sightDistM, setSightDistM] = useState<number>(450);

  // Calibration Wizard State
  const [protocol, setProtocol] = useState<CalibrationProtocol>(calibration.protocol);
  const [targetSteps, setTargetSteps] = useState<number>(20);
  const [stepRefDistM, setStepRefDistM] = useState<number>(15.2);
  const [knownDistM, setKnownDistM] = useState<number>(50);
  const [calRunning, setCalRunning] = useState<boolean>(false);
  const [calStepsCounted, setCalStepsCounted] = useState<number>(0);
  const [calElapsedSec, setCalElapsedSec] = useState<number>(0);
  const calStartTsRef = useRef<number>(0);

  // Subscribe to live accelerometer steps during active calibration run
  useEffect(() => {
    if (!calRunning) return;
    const unsub = pdrSensor.onStep(() => {
      setCalStepsCounted((prev) => {
        const next = prev + 1;
        if (protocol === 'STEPS_20' && next >= targetSteps) {
          const elapsed = Math.max(1, (performance.now() - calStartTsRef.current) / 1000);
          const result = finalizeCalibrationRun({
            protocol: 'STEPS_20',
            stepsRecorded: next,
            elapsedSeconds: elapsed,
            knownDistanceMeters: stepRefDistM,
          });
          onUpdateCalibration(result);
          setCalRunning(false);
        }
        return next;
      });
    });

    const timer = window.setInterval(() => {
      setCalElapsedSec(Math.round(((performance.now() - calStartTsRef.current) / 1000) * 10) / 10);
    }, 200);

    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, [calRunning, protocol, targetSteps, stepRefDistM, pdrSensor, onUpdateCalibration]);

  const startCalibration = async () => {
    await onRequestImuPermission();
    calStartTsRef.current = performance.now();
    setCalStepsCounted(0);
    setCalElapsedSec(0);
    setCalRunning(true);
  };

  const finishCalibrationManually = () => {
    const elapsed = Math.max(1, (performance.now() - calStartTsRef.current) / 1000);
    const dist = protocol === 'STEPS_20' ? stepRefDistM : knownDistM;
    const stepsUsed =
      calStepsCounted > 0
        ? calStepsCounted
        : protocol === 'STEPS_20'
          ? targetSteps
          : Math.round(dist / 0.76);
    const result = finalizeCalibrationRun({
      protocol,
      stepsRecorded: stepsUsed,
      elapsedSeconds: elapsed,
      knownDistanceMeters: dist,
    });
    onUpdateCalibration(result);
    setCalRunning(false);
  };

  const sortedWaypoints = [...waypoints].sort((a, b) => a.order - b.order);
  const nextWaypoint = sortedWaypoints.find((w) => !w.checked);

  const handleCreateManualWaypoint = () => {
    const coords =
      projMode === 'HERE'
        ? { lat: semiGps.estLat, lon: semiGps.estLon }
        : destinationPoint(semiGps.estLat, semiGps.estLon, sightDistM, sightBearing);
    const ele = sampleOfflineElevationMeters(coords.lat, coords.lon);
    onAddWaypoint({
      name: wpName.trim() || `${wpCat} Fix`,
      category: wpCat,
      notes: wpNotes.trim(),
      lat: Math.round(coords.lat * 100000) / 100000,
      lon: Math.round(coords.lon * 100000) / 100000,
      ele,
    });
    setShowAddForm(false);
  };

  return (
    <div className="absolute inset-0 z-30 watch-sheet bg-black/95 flex flex-col text-[11px] leading-tight">
      {/* Header */}
      <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5 border-b border-zinc-800 bg-zinc-950 shrink-0">
        <div className="flex items-center gap-1 font-bold text-emerald-400">
          <Footprints className="w-3.5 h-3.5" />
          <span>TREK &amp; SEMI-GPS</span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="w-6 h-6 rounded-full bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center text-zinc-200"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <IconTabs
        active={tab}
        onChange={setTab}
        accent={tab === 'CALIBRATE' ? 'bg-amber-500 text-black' : 'bg-emerald-500 text-black'}
        className="bg-zinc-950"
        tabs={[
          { id: 'LANDMARKS', label: 'Places', icon: <PinGlyph />, badge: `${waypoints.filter((w) => w.checked).length}/${waypoints.length}` },
          { id: 'CALIBRATE', label: 'IMU', icon: <CompassGlyph /> },
        ]}
      />

      <div ref={helpRef} onClick={helpClick} className="flex-1 overflow-y-auto watch-scroll p-2 space-y-2">
        {tab === 'LANDMARKS' && (
          <>
            {/* Active Next Landmark Guidance Card */}
            {nextWaypoint ? (
              <div className="p-2 rounded bg-emerald-950/35 border border-emerald-500/40 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[9px] font-bold uppercase text-emerald-300">
                    Next Visual Fix #{nextWaypoint.order}
                  </span>
                  <span className="text-[9px] font-mono text-amber-300">
                    Drift ±{Math.round(semiGps.driftRadiusM)}m
                  </span>
                </div>
                <div className="font-bold text-white text-[12px]">{nextWaypoint.name}</div>
                <div className="text-[9.5px] text-zinc-300">{nextWaypoint.notes}</div>
                {(() => {
                  const distM = Math.round(
                    haversineKm(
                      semiGps.estLat,
                      semiGps.estLon,
                      nextWaypoint.lat,
                      nextWaypoint.lon
                    ) * 1000
                  );
                  const brng = Math.round(
                    initialBearingDeg(
                      semiGps.estLat,
                      semiGps.estLon,
                      nextWaypoint.lat,
                      nextWaypoint.lon
                    )
                  );
                  const etaMin = Math.max(
                    1,
                    Math.round(distM / Math.max(0.4, calibration.calibratedSpeedMps) / 60)
                  );
                  const estSteps = Math.round(distM / calibration.strideLengthM);
                  return (
                    <div className="grid grid-cols-3 gap-1 bg-black/70 p-1.5 rounded text-center tabular-nums">
                      <div>
                        <div className="text-[8px] text-zinc-400">DIST</div>
                        <div className="font-bold text-amber-300">
                          {distM >= 1000 ? `${(distM / 1000).toFixed(2)}km` : `${distM}m`}
                        </div>
                      </div>
                      <div>
                        <div className="text-[8px] text-zinc-400">BEARING</div>
                        <div className="font-bold text-sky-300">{brng}°</div>
                      </div>
                      <div>
                        <div className="text-[8px] text-zinc-400">EST STEPS</div>
                        <div className="font-bold text-emerald-300">
                          ~{estSteps} ({etaMin}m)
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <button
                  onClick={() => onCheckWaypoint(nextWaypoint.id)}
                  className="w-full py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-black font-extrabold flex items-center justify-center gap-1"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>CHECK LANDMARK (SNAP POS)</span>
                </button>
              </div>
            ) : (
              <div className="p-2 rounded bg-zinc-900 border border-zinc-700 text-center text-emerald-300 font-bold">
                All Trekking Waypoints Checked!
              </div>
            )}

            {/* Add New Natural / Man-Made Landmark Actions */}
            <div className="grid grid-cols-2 gap-1">
              <button
                onClick={() => setShowAddForm((v) => !v)}
                className="py-1.5 px-1.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 font-bold text-amber-300 flex items-center justify-center gap-1 text-[10px]"
              >
                <Plus className="w-3 h-3" />
                <span>Input Landmark</span>
              </button>
              <button
                onClick={() => {
                  onArmMapTapWaypoint();
                  onClose();
                }}
                className="py-1.5 px-1.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 font-bold text-sky-300 flex items-center justify-center gap-1 text-[10px]"
              >
                <MapPin className="w-3 h-3" />
                <span>Tap on Map</span>
              </button>
            </div>

            {showAddForm && (
              <div className="p-2 rounded bg-zinc-950 border border-amber-500/40 space-y-1.5">
                <div className="font-bold text-amber-300 text-[10px]">
                  Manual Natural / Man-Made Landmark
                </div>
                <input
                  type="text"
                  value={wpName}
                  onChange={(e) => setWpName(e.target.value)}
                  placeholder="Name (e.g. Granite River Bend)"
                  className="w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white"
                />
                <select
                  value={wpCat}
                  onChange={(e) => setWpCat(e.target.value as TrekLandmarkCategory)}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white"
                >
                  <option value="RIVER">River / Stream / Ford</option>
                  <option value="VALLEY">Valley / Saddle / Gulch</option>
                  <option value="PEAK">Visible Peak / Ridge</option>
                  <option value="MARKER">Cairn / Blaze / Visible Marker</option>
                  <option value="STRUCTURE">Man-Made Cabin / Tower / Bridge</option>
                  <option value="WATER">Spring / Water Source</option>
                </select>
                <input
                  type="text"
                  value={wpNotes}
                  onChange={(e) => setWpNotes(e.target.value)}
                  placeholder="Visual cue description"
                  className="w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white"
                />

                <div className="grid grid-cols-2 gap-1 text-[9.5px]">
                  <button
                    onClick={() => setProjMode('SIGHT_BEARING')}
                    className={`py-1 rounded border ${
                      projMode === 'SIGHT_BEARING'
                        ? 'border-amber-400 bg-amber-500/20 text-amber-200 font-bold'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                    }`}
                  >
                    Sight Bearing+Dist
                  </button>
                  <button
                    onClick={() => setProjMode('HERE')}
                    className={`py-1 rounded border ${
                      projMode === 'HERE'
                        ? 'border-amber-400 bg-amber-500/20 text-amber-200 font-bold'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                    }`}
                  >
                    At Current Pos
                  </button>
                </div>

                {projMode === 'SIGHT_BEARING' && (
                  <div className="grid grid-cols-2 gap-1">
                    <label className="block">
                      <span className="text-[8.5px] text-zinc-400">Bearing (0-359°)</span>
                      <input
                        type="number"
                        min={0}
                        max={359}
                        value={sightBearing}
                        onChange={(e) => setSightBearing(Number(e.target.value))}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white tabular-nums"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[8.5px] text-zinc-400">Est. Dist (m)</span>
                      <input
                        type="number"
                        min={10}
                        max={50000}
                        value={sightDistM}
                        onChange={(e) => setSightDistM(Number(e.target.value))}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white tabular-nums"
                      />
                    </label>
                  </div>
                )}

                <button
                  onClick={handleCreateManualWaypoint}
                  className="w-full py-1.5 rounded bg-amber-500 text-black font-extrabold"
                >
                  SAVE OFFLINE WAYPOINT
                </button>
              </div>
            )}

            {/* Full Waypoint Checklist */}
            <div className="space-y-1">
              {sortedWaypoints.map((wp) => {
                const badge = CATEGORY_BADGE[wp.category];
                return (
                  <div
                    key={wp.id}
                    className={`p-1.5 rounded border ${
                      wp.checked
                        ? 'bg-emerald-950/20 border-emerald-800/60'
                        : 'bg-zinc-950 border-zinc-800'
                    } space-y-1`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <button
                        onClick={() => {
                          onJumpToCoord(wp.lat, wp.lon, 0.05);
                          onClose();
                        }}
                        className="text-left font-bold text-white no-trunc flex-1"
                      >
                        {wp.order}. {wp.name}
                      </button>
                      <span
                        className={`text-[8.5px] px-1 py-0.5 rounded border shrink-0 ${badge.color}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <div className="text-[9px] text-zinc-400">{wp.notes}</div>
                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[8.5px] font-mono text-zinc-500">
                        {wp.ele}m • {wp.lat.toFixed(4)},{wp.lon.toFixed(4)}
                      </span>
                      <div className="flex items-center gap-1">
                        {wp.checked ? (
                          <button
                            onClick={() => onToggleWaypointUnchecked(wp.id)}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 text-[9px] text-zinc-300 flex items-center gap-0.5"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            <span>Undo</span>
                          </button>
                        ) : (
                          <button
                            onClick={() => onCheckWaypoint(wp.id)}
                            className="px-2 py-0.5 rounded bg-emerald-600 text-[9px] text-white font-bold"
                          >
                            ✓ Check
                          </button>
                        )}
                        <button
                          onClick={() => onDeleteWaypoint(wp.id)}
                          className="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-500 hover:text-red-400 text-[9px]"
                        >
                          Del
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {tab === 'CALIBRATE' && (
          <div className="space-y-2">
            {/* Current Calibration Readout */}
            <div className="p-2 rounded bg-zinc-950 border border-zinc-800 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-bold text-amber-300 flex items-center gap-1">
                  <Activity className="w-3 h-3" />
                  <span>STRIDE &amp; PACE</span>
                </span>
                <span className="text-[9px] font-mono text-emerald-400">
                  {calibration.confidencePct}% Conf
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 text-center bg-black p-1.5 rounded tabular-nums">
                <div>
                  <div className="text-[8px] text-zinc-500">STRIDE</div>
                  <div className="font-bold text-white">{calibration.strideLengthM}m</div>
                </div>
                <div>
                  <div className="text-[8px] text-zinc-500">SPEED</div>
                  <div className="font-bold text-amber-300">
                    {calibration.calibratedSpeedMps}m/s
                  </div>
                </div>
                <div>
                  <div className="text-[8px] text-zinc-500">CADENCE</div>
                  <div className="font-bold text-sky-300">{calibration.cadenceSpm}spm</div>
                </div>
              </div>
              <div className="text-[8.5px] text-zinc-400 text-center tabular-nums">
                Rough Pace: {(calibration.calibratedSpeedMps * 3.6).toFixed(1)} km/h (
                {(calibration.calibratedSpeedMps * 2.23694).toFixed(1)} mph)
              </div>
            </div>

            {/* Choose Calibration Protocol */}
            <div className="grid grid-cols-2 gap-1 text-[9.5px] font-bold">
              <button
                disabled={calRunning}
                onClick={() => setProtocol('STEPS_20')}
                className={`py-1.5 px-1 rounded border ${
                  protocol === 'STEPS_20'
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                }`}
              >
                20-Step Walk
              </button>
              <button
                disabled={calRunning}
                onClick={() => setProtocol('KNOWN_DISTANCE')}
                className={`py-1.5 px-1 rounded border ${
                  protocol === 'KNOWN_DISTANCE'
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                }`}
              >
                Known Distance
              </button>
            </div>

            {/* Configuration + Prompted Execution */}
            {!calRunning ? (
              <div className="p-2 rounded bg-zinc-950 border border-zinc-800 space-y-2">
                {protocol === 'STEPS_20' ? (
                  <>
                    <div className="text-[9.5px] text-zinc-300 leading-snug">
                      Walk the set number of steps at your normal pace to measure stride length and walking speed.
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block">
                        <span className="text-[8.5px] text-zinc-400">Prompt Steps</span>
                        <select
                          value={targetSteps}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            setTargetSteps(n);
                            setStepRefDistM(Math.round(n * 0.76 * 10) / 10);
                          }}
                          className="mt-0.5 w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white"
                        >
                          <option value={10}>10 Steps (Quick)</option>
                          <option value={20}>20 Steps (Standard)</option>
                          <option value={40}>40 Steps (High Acc)</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-[8.5px] text-zinc-400">Ground Dist (m)</span>
                        <input
                          type="number"
                          step="0.5"
                          min={4}
                          max={120}
                          value={stepRefDistM}
                          onChange={(e) => setStepRefDistM(Number(e.target.value))}
                          className="mt-0.5 w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white tabular-nums"
                        />
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-[9.5px] text-zinc-300 leading-snug">
                      Walk between two markers of a known distance and tap Finish to calibrate stride and pace.
                    </div>
                    <label className="block">
                      <span className="text-[8.5px] text-zinc-400">Known Distance (meters)</span>
                      <div className="grid grid-cols-4 gap-1 my-1">
                        {[20, 50, 100, 200].map((d) => (
                          <button
                            key={d}
                            onClick={() => setKnownDistM(d)}
                            className={`py-1 rounded text-[9.5px] font-mono border ${
                              knownDistM === d
                                ? 'border-amber-400 bg-amber-500/20 text-amber-300'
                                : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                            }`}
                          >
                            {d}m
                          </button>
                        ))}
                      </div>
                      <input
                        type="number"
                        min={5}
                        max={5000}
                        value={knownDistM}
                        onChange={(e) => setKnownDistM(Number(e.target.value))}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1 text-white tabular-nums"
                      />
                    </label>
                  </>
                )}

                <button
                  onClick={startCalibration}
                  className="w-full py-2 rounded bg-amber-500 hover:bg-amber-400 text-black font-extrabold"
                >
                  {protocol === 'STEPS_20'
                    ? `START ${targetSteps}-STEP CALIBRATION`
                    : `START ${knownDistM}m WALK`}
                </button>
              </div>
            ) : (
              /* Active Live Calibration Prompt Box */
              <div className="p-2.5 rounded bg-amber-950/40 border-2 border-amber-400 space-y-2 text-center">
                <div className="text-[10px] font-extrabold text-amber-300 uppercase tracking-wide animate-pulse">
                  {protocol === 'STEPS_20'
                    ? `WALK ${targetSteps} NATURAL STEPS NOW`
                    : `WALK STEADILY FOR ${knownDistM} METERS`}
                </div>

                <div className="grid grid-cols-2 gap-1 bg-black/80 p-2 rounded tabular-nums">
                  <div>
                    <div className="text-[8px] text-zinc-400">STEPS DETECTED</div>
                    <div className="text-[16px] font-extrabold text-emerald-400">
                      {calStepsCounted}
                      {protocol === 'STEPS_20' ? ` / ${targetSteps}` : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-[8px] text-zinc-400">ELAPSED</div>
                    <div className="text-[16px] font-extrabold text-white">{calElapsedSec}s</div>
                  </div>
                </div>

                {/* Manual / Pace Tap Fallback Button for non-IMU browsers or glove step-counting */}
                <button
                  onClick={() => pdrSensor.injectSimulatedStep(2.5)}
                  className="w-full py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-white font-bold text-[10px]"
                >
                  +1 STEP PULSE (MANUAL / TEST TAP)
                </button>

                <div className="grid grid-cols-2 gap-1">
                  <button
                    onClick={finishCalibrationManually}
                    className="py-1.5 rounded bg-emerald-500 text-black font-extrabold text-[10px]"
                  >
                    MARK FINISH
                  </button>
                  <button
                    onClick={() => setCalRunning(false)}
                    className="py-1.5 rounded bg-zinc-900 text-zinc-400 font-bold text-[10px]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
