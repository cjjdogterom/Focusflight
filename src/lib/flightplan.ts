// The flight plan: runway in use → published SID → real airway route →
// vectors onto the ILS of the landing runway, as one continuous flyable path,
// plus the simulated 737-800 profile that gives the real flight time.

import type { Airport } from '../types'
import { airportByIata } from '../data/airports'
import { bearing, distanceKm, smoothTurns, splitAtAntimeridian, type LngLat } from './geo'
import { offsetM, turnJoin, rfArc, angDiff } from './procGeo'
import {
  EU_ROUTES,
  SID_WAYPOINTS,
  airportElevM,
  type RunwayEnd,
  type SidDef,
} from './navdata'
import { arrivalOptions, departureOptions, type RunwayOption } from './runwayChoice'
import {
  buildProfile738,
  distanceToAltitudeM,
  landingRollM,
  GLIDE_INTERCEPT_M,
  TOUCHDOWN_OFFSET_M,
  type PerfInput,
} from './perf'
import { FT } from './atmosphere'
import { CALM, type Wind } from './wind'
import type { Route, RouteWaypoint } from './routeEngine'
import type { RunwayInfo } from './runwayGeo'

export const ORIGIN_IATA = 'AMS'

export interface FlightPlan {
  dest: string
  depRwy: string
  sidId: string
  sidName: string
  /** where the SID hands over to the en-route structure */
  exit: string
  arrRwy: string
  /** ICAO-style route string */
  routeText: string
  cruiseFL: number
  durationSec: number
  /** length of the flown path (brake release → standstill) */
  pathKm: number
  /** path distance where the SID ends / the approach vectors begin */
  sidEndKm: number
  arrStartKm: number
  perf: PerfInput
  wind: { dep: Wind; arr: Wind }
}

export interface EuDestination {
  iata: string
  icao: string
  city: string
  name: string
  airport: Airport
  /** great-circle distance from Schiphol */
  gcKm: number
}

export const EU_DESTINATIONS: EuDestination[] = Object.entries(EU_ROUTES)
  .map(([iata, r]) => {
    const a = airportByIata(iata)
    const ams = airportByIata(ORIGIN_IATA)
    if (!a || !ams) return null
    return {
      iata,
      icao: r.icao,
      city: r.city,
      name: r.name,
      airport: { ...a, city: r.city },
      gcKm: distanceKm([ams.lon, ams.lat], [a.lon, a.lat]),
    }
  })
  .filter((d): d is EuDestination => d !== null)
  .sort((a, b) => a.gcKm - b.gcKm)

const DEST_BY_IATA = new Map(EU_DESTINATIONS.map((d) => [d.iata, d]))
export const isSupportedDestination = (iata: string | null | undefined): boolean =>
  !!iata && DEST_BY_IATA.has(iata)
export const euDestination = (iata: string): EuDestination | undefined => DEST_BY_IATA.get(iata)

/**
 * Fly-by turn radius at 25° bank for the speed a 737 has this far from the
 * runway: ~220 kt just after departure (3 km) up to cruise TAS (13 km).
 * R = V² / (g · tan 25°).
 */
const turnRadiusKm = (dNearKm: number) => Math.min(13, 2.4 + 0.085 * dNearKm)

// ---------------------------------------------------------------- SID

interface NamedFix {
  id: string
  pos: LngLat
}

/** final approach: how far out the straight-in starts, before the threshold */
const FINAL_M = GLIDE_INTERCEPT_M + 6000

function buildSid(
  rwy: RunwayEnd,
  sid: SidDef,
  exit: string,
): { pts: LngLat[]; fixes: NamedFix[]; speedLimitFix: string | null } {
  const pts: LngLat[] = [rwy.start]
  const fixes: NamedFix[] = []
  let speedLimitFix: string | null = null
  let cur: LngLat = rwy.start
  let hdg = rwy.hdg
  let join = false // next leg starts with a turn (after CA or a fly-over fix)
  let turn: 'L' | 'R' | null = null
  let leftRunway = false
  let lastLegKm = Infinity

  const passRunwayEnd = (target: LngLat) => {
    // a fix on the extended centreline beyond the pavement: mark the runway
    // end so no turn is ever anticipated over the runway itself
    if (leftRunway) return
    leftRunway = true
    if (distanceKm(rwy.start, target) * 1000 > rwy.lenM + 200) {
      pts.push(rwy.far)
      cur = rwy.far
    }
  }

  for (const leg of sid.legs) {
    if (leg.t === 'CA') {
      // climb on runway heading to the turn altitude (e.g. 500 ft AMSL):
      // the turn begins where the simulated aircraft really gets there
      const ft = Number((leg.a ?? '+500').replace('+', '')) || 500
      const first = cur === rwy.start
      const d = distanceToAltitudeM(rwy.elevM, ft * FT)
      const p = first ? offsetM(rwy.start, rwy.hdg, d) : offsetM(cur, hdg, 400)
      pts.push(p)
      cur = p
      leftRunway = true
      join = true
      turn = leg.d ?? null
      continue
    }
    if (!leg.w) continue
    const target = SID_WAYPOINTS[leg.w]
    if (!target) continue
    if (leg.t === 'RF' && leg.rc && SID_WAYPOINTS[leg.rc] && leg.d) {
      const arc = rfArc(cur, target, SID_WAYPOINTS[leg.rc], leg.d)
      pts.push(...arc)
      const prev = arc.length > 1 ? arc[arc.length - 2] : cur
      hdg = bearing(prev, target)
    } else {
      if (!join) passRunwayEnd(target)
      // a fly-by needs room before and after the fix (R·tan(θ/2)); where the
      // legs are too short or the turn is a near-reversal the aircraft cannot
      // anticipate it — it passes the fix and turns back onto the next leg
      let overshoot = false
      if (!join && fixes.length) {
        const theta = angDiff(hdg, bearing(cur, target))
        const need = 2.6 * Math.tan((Math.min(theta, 170) * Math.PI) / 360)
        if (theta > 110 || (theta > 60 && need > 0.9 * Math.min(lastLegKm, distanceKm(cur, target)))) {
          join = true
          overshoot = true
        }
      }
      if (join) {
        // lift-off turns are flown at ~170 kt (1.8 km radius at 25° bank)
        const radius = fixes.length ? 2.4 : 1.8
        const dir = turn ?? leg.d ?? null
        // "course to fix": roll out on the published course a little before
        // the fix instead of pointing straight at it
        const legKm = distanceKm(cur, target)
        const lead =
          leg.t === 'CF' && leg.c != null
            ? offsetM(target, leg.c + 180, 2500)
            : // after passing a fix: come back onto the published leg track
              (overshoot || fixes.length) && leg.t === 'TF' && legKm > 8
              ? offsetM(cur, bearing(cur, target), Math.min(legKm * 0.5, 6.5) * 1000)
              : null
        let arc = lead ? turnJoin(cur, hdg, lead, radius, dir) : []
        if (lead && arc.length) {
          pts.push(...arc, lead)
          cur = lead
        } else {
          arc = turnJoin(cur, hdg, target, radius, dir)
          pts.push(...arc)
          if (arc.length) cur = arc[arc.length - 1]
        }
      }
      pts.push(target)
      hdg = bearing(cur, target)
    }
    lastLegKm = distanceKm(cur, target)
    cur = target
    join = !!leg.fo
    turn = null
    leftRunway = true
    fixes.push({ id: leg.w, pos: target })
    if (leg.s === '-220') speedLimitFix = leg.w
    if (leg.w === exit) break
  }
  return { pts, fixes, speedLimitFix }
}

// ---------------------------------------------------------------- arrival

function buildArrival(
  rwy: RunwayEnd,
  lastFix: LngLat,
  rollM: number,
): LngLat[] {
  const inbound = (rwy.hdg + 180) % 360
  const fap = offsetM(rwy.thr, inbound, FINAL_M)
  const pts: LngLat[] = []
  // built backwards from the final so the aircraft rolls out exactly on the
  // extended centreline: leave the final-approach point on the reciprocal
  // course, turn (4 km radius ≈ 210 kt) towards the last fix, then reverse
  pts.push(...turnJoin(fap, inbound, lastFix, 4).reverse())
  pts.push(fap)
  pts.push(offsetM(rwy.thr, inbound, GLIDE_INTERCEPT_M * 0.5))
  pts.push(rwy.thr)
  const td = offsetM(rwy.thr, rwy.hdg, TOUCHDOWN_OFFSET_M)
  pts.push(td)
  pts.push(offsetM(td, rwy.hdg, rollM * 0.5))
  pts.push(offsetM(td, rwy.hdg, rollM))
  return pts
}

// ---------------------------------------------------------------- plan

function pathLengthKm(pts: LngLat[]): number {
  let km = 0
  for (let i = 1; i < pts.length; i++) km += distanceKm(pts[i - 1], pts[i])
  return km
}

/** path distance (km) of the point on the polyline nearest to `p` */
function distanceAlong(pts: LngLat[], p: LngLat): number {
  let best = 0
  let bestD = Infinity
  let cum = 0
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) cum += distanceKm(pts[i - 1], pts[i])
    const d = distanceKm(pts[i], p)
    if (d < bestD) {
      bestD = d
      best = cum
    }
  }
  return best
}

const toRunwayInfo = (e: RunwayEnd, landing: boolean): RunwayInfo => ({
  headingDeg: e.hdg,
  ident: e.id,
  threshold: landing ? e.thr : e.start,
  end: e.far,
  lengthM: e.lenM,
  real: true,
})

export interface PlanChoice {
  depRwy?: string | null
  arrRwy?: string | null
}

export interface PlanResult {
  route: Route
  plan: FlightPlan
  depOptions: RunwayOption[]
  arrOptions: RunwayOption[]
}

/**
 * Plan AMS → `destIata` for the given winds and time. Without a choice the
 * runways are the ones ATC would have in use; `choice` overrides either end
 * (as long as that runway has a SID for the route / exists).
 */
export function planFlight(
  destIata: string,
  wind: { dep: Wind; arr: Wind } = { dep: CALM, arr: CALM },
  when: Date = new Date(),
  choice: PlanChoice = {},
): PlanResult | null {
  const dest = DEST_BY_IATA.get(destIata)
  const from = airportByIata(ORIGIN_IATA)
  const data = EU_ROUTES[destIata]
  if (!dest || !from || !data) return null

  // --- departure: runway + SID
  const depOptions = departureOptions(data.exit, wind.dep, when)
  // a chosen runway is flown only while it is within limits for this wind
  const depOpt =
    depOptions.find((o) => o.end.id === choice.depRwy && o.sid && o.allowed) ??
    depOptions.find((o) => o.auto) ??
    depOptions[0]
  if (!depOpt?.sid) return null
  const depRwy = depOpt.end
  const sid = buildSid(depRwy, depOpt.sid, data.exit)

  // --- en-route fixes after the SID exit
  const enroute = data.fixes.slice(1)
  const lastOfSid = sid.fixes[sid.fixes.length - 1]?.pos ?? sid.pts[sid.pts.length - 1]
  const inboundFix: LngLat = enroute.length
    ? [enroute[enroute.length - 1][0], enroute[enroute.length - 1][1]]
    : lastOfSid

  // --- arrival: landing runway + vectors to final
  const arrOptions = arrivalOptions(destIata, wind.arr, inboundFix)
  const arrOpt =
    arrOptions.find((o) => o.end.id === choice.arrRwy && o.allowed) ??
    arrOptions.find((o) => o.auto) ??
    arrOptions[0]
  if (!arrOpt) return null
  const arrRwy = arrOpt.end
  const landingAvail = arrRwy.lenM - arrRwy.dispM - TOUCHDOWN_OFFSET_M
  const rollM = landingRollM(arrRwy.elevM, landingAvail)

  // en-route fixes too close to the field leave no room for the turn onto
  // final — the sharper the turn, the earlier the vectors begin
  const fap = offsetM(arrRwy.thr, (arrRwy.hdg + 180) % 360, FINAL_M)
  const kept = [...enroute]
  while (kept.length) {
    const f = kept[kept.length - 1]
    const p: LngLat = [f[0], f[1]]
    const turnDeg = angDiff(bearing(p, fap), arrRwy.hdg)
    if (distanceKm(p, fap) >= 14 + (turnDeg / 180) * 22) break
    kept.pop()
  }
  const joinFix: LngLat = kept.length
    ? [kept[kept.length - 1][0], kept[kept.length - 1][1]]
    : lastOfSid
  const arrival = buildArrival(arrRwy, joinFix, rollM)

  // --- one continuous path; fly-by turns at every en-route corner
  const raw: LngLat[] = [...sid.pts, ...kept.map((f): LngLat => [f[0], f[1]]), ...arrival]
  const dedup: LngLat[] = []
  for (const p of raw) {
    const q = dedup[dedup.length - 1]
    if (!q || distanceKm(q, p) > 0.02) dedup.push(p)
  }
  // second pass rounds what the first could only partly round (short legs)
  const points = smoothTurns(smoothTurns(dedup, turnRadiusKm), turnRadiusKm)
  const pathKm = pathLengthKm(points)

  const speedLimitEndM = sid.speedLimitFix
    ? distanceAlong(points, SID_WAYPOINTS[sid.speedLimitFix]) * 1000
    : 0
  const depElevM = depRwy.elevM
  const arrElevM = arrRwy.elevM
  const perf: PerfInput = {
    pathM: pathKm * 1000,
    depElevM,
    arrElevM,
    trackDeg: bearing([from.lon, from.lat], [dest.airport.lon, dest.airport.lat]),
    speedLimitEndM,
    landingAvailM: landingAvail,
  }
  const profile = buildProfile738(perf)
  perf.cruiseFL = profile.cruiseFL

  const waypoints: RouteWaypoint[] = [
    ...sid.fixes.map((f) => ({
      lon: f.pos[0],
      lat: f.pos[1],
      id: f.id,
      type: (f.id.length === 3 ? 'VOR' : 'FIX') as RouteWaypoint['type'],
      segment: 'SID' as const,
      airway: depOpt.sid!.name,
    })),
    ...kept.map((f) => ({
      lon: f[0],
      lat: f[1],
      id: f[2],
      type: (f[2].length === 3 ? 'VOR' : 'FIX') as RouteWaypoint['type'],
      segment: 'ENROUTE' as const,
      airway: f[3],
    })),
  ]

  // ICAO route string: SID, then every airway change
  const parts: string[] = [`EHAM/${depRwy.id}`, depOpt.sid.id, data.exit]
  let lastAw = ''
  for (let i = 0; i < kept.length; i++) {
    const [, , id, aw] = kept[i]
    const next = kept[i + 1]?.[3]
    if (aw !== lastAw) {
      parts.push(aw)
      lastAw = aw
    }
    if (next !== aw || aw === 'DCT') parts.push(id)
  }
  parts.push(`${dest.icao}/${arrRwy.id}`)

  const sidEndKm = distanceAlong(points, lastOfSid)
  const arrStartKm = distanceAlong(points, joinFix)
  const plan: FlightPlan = {
    dest: destIata,
    depRwy: depRwy.id,
    sidId: depOpt.sid.id,
    sidName: depOpt.sid.name,
    exit: data.exit,
    arrRwy: arrRwy.id,
    routeText: parts.join(' '),
    cruiseFL: profile.cruiseFL,
    durationSec: profile.durationSec,
    pathKm,
    sidEndKm,
    arrStartKm,
    perf,
    wind,
  }

  const route: Route = {
    from: { ...from, city: 'Amsterdam' },
    to: dest.airport,
    points,
    segments: splitAtAntimeridian(points),
    waypoints,
    distanceKm: dest.gcKm,
    source: 'real',
    chart: true,
    runways: { dep: toRunwayInfo(depRwy, false), arr: toRunwayInfo(arrRwy, true) },
    groundM: { dep: profile.sLiftoff, arr: rollM },
    fp: plan,
  }
  return { route, plan, depOptions, arrOptions }
}

const quickCache = new Map<string, number>()
/** flight time in minutes with the preferred runways in calm wind — for lists */
export function typicalFlightMinutes(destIata: string): number {
  const hit = quickCache.get(destIata)
  if (hit != null) return hit
  // midday: both ends on their preferred daytime runways
  const noon = new Date()
  noon.setUTCHours(11, 0, 0, 0)
  const r = planFlight(destIata, { dep: CALM, arr: CALM }, noon)
  const min = r ? Math.round(r.plan.durationSec / 60) : 0
  quickCache.set(destIata, min)
  return min
}

export { airportElevM }
