import assert from 'node:assert/strict';
import { GlideEvidenceTracker } from '../src/reference/engine/glideEvidence';

async function main(){
  const originalWindow=(globalThis as typeof globalThis & {window?:unknown}).window;
  const fakeWindow=new EventTarget() as EventTarget & {DeviceMotionEvent?:unknown};
  const Motion=function DeviceMotionEvent(){} as unknown as {requestPermission:()=>Promise<string>};
  Motion.requestPermission=async()=> 'granted';
  Object.defineProperty(fakeWindow,'DeviceMotionEvent',{value:Motion,configurable:true});
  (globalThis as typeof globalThis & {window?:unknown}).window=fakeWindow;
  const tracker=new GlideEvidenceTracker();
  assert.equal(await tracker.enable(),'LISTENING');
  const base=performance.now()+100;
  let fix=1000,along=10;
  const sample=(seconds:number,changes:{coastAdvisory?:boolean;accuracyM?:number;simulated?:boolean;accel?:number}={})=>{
    const ms=base+seconds*1000;
    tracker.ingestLinearAcceleration(changes.accel??0.1,0,0,ms);
    tracker.observeGps({fixTimestampMs:fix+=1000,alongKm:along+=0.02,speedMps:20,accuracyM:changes.accuracyM??5,
      coastAdvisory:changes.coastAdvisory??true,liveGps:true,simulated:changes.simulated??false,observedAtMs:ms});
  };
  // Initial GPS fix is a baseline. Three independent 20 m / 1 s segments are required.
  tracker.ingestLinearAcceleration(0.1,0,0,base);
  tracker.observeGps({fixTimestampMs:fix,alongKm:along,speedMps:20,accuracyM:5,coastAdvisory:true,liveGps:true,simulated:false,observedAtMs:base});
  sample(1);sample(2);
  assert.equal(tracker.snapshot(base+2000).totalDistanceM,0,'an unconfirmed coast window must not count');
  sample(3);
  assert.ok(Math.abs(tracker.snapshot(base+3000).totalDistanceM-60)<0.1,'only measured route distance is credited after 3 seconds');
  sample(4);
  assert.ok(Math.abs(tracker.snapshot(base+4000).totalDistanceM-80)<0.1);
  assert.ok(Math.abs(tracker.snapshot(base+4000).totalTimeSec-4)<1e-9);
  sample(5,{accel:1.2});sample(6,{accuracyM:100});sample(7,{coastAdvisory:false});sample(8,{simulated:true});
  assert.ok(Math.abs(tracker.snapshot(base+8000).totalDistanceM-80)<0.1,'bad fixes, acceleration, lost advisory and simulation cannot add totals');
  const gravityEvent=new Event('devicemotion');
  Object.defineProperties(gravityEvent,{acceleration:{value:null},accelerationIncludingGravity:{value:{x:0,y:0,z:9.81}}});
  fakeWindow.dispatchEvent(gravityEvent);
  assert.equal(tracker.snapshot().status,'MOTION_ONLY','gravity-only events are not linear acceleration proof');
  tracker.dispose();

  const deniedWindow=new EventTarget() as EventTarget & {DeviceMotionEvent?:unknown};
  const DeniedMotion=function DeviceMotionEvent(){} as unknown as {requestPermission:()=>Promise<string>};
  DeniedMotion.requestPermission=async()=> 'denied';
  Object.defineProperty(deniedWindow,'DeviceMotionEvent',{value:DeniedMotion,configurable:true});
  (globalThis as typeof globalThis & {window?:unknown}).window=deniedWindow;
  const denied=new GlideEvidenceTracker();assert.equal(await denied.enable(),'DENIED');denied.dispose();
  if(originalWindow===undefined)delete (globalThis as typeof globalThis & {window?:unknown}).window;
  else (globalThis as typeof globalThis & {window?:unknown}).window=originalWindow;
  console.log('PASS glide evidence: tap-gated permission, 3s linear-IMU/GPS confirmation, exact route deltas/time, bad-fix/simulation/gravity-only rejection.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
