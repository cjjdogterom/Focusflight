// Typed access to the navigation data built by scripts/navdata:
//  - ehamSids.json   every Schiphol SID with its coding table (AIP Netherlands)
//  - euRunways.json  all runways of AMS + destinations (OurAirports)
//  - euRoutes.json   real IFR routes AMS → large European airports

import sidsData from '../data/ehamSids.json'
import runwaysData from '../data/euRunways.json'
import routesData from '../data/euRoutes.json'
import { bearing, type LngLat } from './geo'
import { offsetM } from './procGeo'
import { FT } from './atmosphere'

export interface SidLeg {
  /** ARINC 424 path terminator: CA, CF, DF, TF, RF */
  t: string
  /** waypoint ident */
  w?: string
  /** fly-over waypoint */
  fo?: number
  /** true course */
  c?: number
  /** turn direction */
  d?: 'L' | 'R'
  /** altitude constraint, e.g. "+500" */
  a?: string
  /** speed constraint, e.g. "-220" */
  s?: string
  /** RF arc centre + radius (NM) */
  rc?: string
  rr?: number
}

export interface SidDef {
  id: string
  name: string
  rwy: string
  night?: number
  legs: SidLeg[]
}

const SIDS = sidsData as unknown as { source: string; wp: Record<string, [number, number]>; sids: SidDef[] }
export const SID_SOURCE = SIDS.source
export const SID_WAYPOINTS: Record<string, LngLat> = SIDS.wp
export const ALL_SIDS: SidDef[] = SIDS.sids

interface RawEnd {
  id: string
  lon: number
  lat: number
  elevFt: number
  dispM: number
}
interface RawRunway {
  lenM: number
  widM: number
  ends: [RawEnd, RawEnd]
}
const RUNWAYS = runwaysData as unknown as Record<string, { icao: string; elevFt: number; runways: RawRunway[] }>

/** one direction of a runway */
export interface RunwayEnd {
  airport: string
  /** e.g. "24" */
  id: string
  /** e.g. "06/24" */
  pair: string
  /** physical beginning of the pavement in this direction (takeoff starts here) */
  start: LngLat
  /** far end of the pavement */
  far: LngLat
  /** landing threshold (start + displacement) */
  thr: LngLat
  /** true heading */
  hdg: number
  lenM: number
  widM: number
  dispM: number
  elevM: number
}

const endsCache = new Map<string, RunwayEnd[]>()
export function runwayEnds(iata: string): RunwayEnd[] {
  const hit = endsCache.get(iata)
  if (hit) return hit
  const out: RunwayEnd[] = []
  for (const r of RUNWAYS[iata]?.runways ?? []) {
    for (const [a, b] of [
      [r.ends[0], r.ends[1]],
      [r.ends[1], r.ends[0]],
    ] as [RawEnd, RawEnd][]) {
      const start: LngLat = [a.lon, a.lat]
      const far: LngLat = [b.lon, b.lat]
      const hdg = bearing(start, far)
      out.push({
        airport: iata,
        id: a.id,
        pair: `${r.ends[0].id}/${r.ends[1].id}`,
        start,
        far,
        thr: a.dispM > 0 ? offsetM(start, hdg, a.dispM) : start,
        hdg,
        lenM: r.lenM,
        widM: r.widM,
        dispM: a.dispM,
        elevM: a.elevFt * FT,
      })
    }
  }
  endsCache.set(iata, out)
  return out
}

export function airportElevM(iata: string): number {
  return (RUNWAYS[iata]?.elevFt ?? 0) * FT
}

export interface EuRoute {
  icao: string
  city: string
  name: string
  /** first fix of the route = where the SID ends */
  exit: string
  /** [lon, lat, ident, airway used to reach the fix] */
  fixes: [number, number, string, string][]
}
export const EU_ROUTES = routesData as unknown as Record<string, EuRoute>
