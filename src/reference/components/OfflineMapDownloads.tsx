import {FieldLibrary} from './FieldLibrary';
import type {GeofabrikRegionCatalog,TigerCountyCatalog} from '../engine/tigerStreets';
/** One device library for the desktop studio and the watch; same verified receipts and save/delete operations. */
export function OfflineMapDownloads(_props:{graphs:GeofabrikRegionCatalog[];counties:TigerCountyCatalog[];isLight:boolean}) {return <FieldLibrary compact/>;}
