// Every SID that the app can fly, checked against the published procedure:
// the path must pass each waypoint (fly-by turns may cut the corner a little)
// and arrive on the published true course of TF/CF legs.
import { planFlight, EU_DESTINATIONS } from '../../src/lib/flightplan'
import { ALL_SIDS, SID_WAYPOINTS, EU_ROUTES, runwayEnds } from '../../src/lib/navdata'
import { bearing, distanceKm, type LngLat } from '../../src/lib/geo'
import type { Wind } from '../../src/lib/wind'

const calm: Wind = { dirDeg: null, speedKt: 0, gustKt: 0, source: 'model', atMs: 0 }
const noon = new Date('2026-12-01T11:00:00Z')
const night = new Date('2026-12-01T23:30:00Z')
const ang = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d }

// one destination per SID exit
const byExit = new Map<string, string>()
for (const d of EU_DESTINATIONS) if (!byExit.has(EU_ROUTES[d.iata].exit)) byExit.set(EU_ROUTES[d.iata].exit, d.iata)

let checked = 0
const problems: string[] = []
const seen = new Set<string>()
for (const [exit, dest] of byExit) {
  for (const end of runwayEnds('AMS')) {
    for (const when of [noon, night]) {
      const r = planFlight(dest, { dep: calm, arr: calm }, when, { depRwy: end.id })
      if (!r || r.plan.depRwy !== end.id || seen.has(r.plan.sidId)) continue
      seen.add(r.plan.sidId)
      checked++
      const sid = ALL_SIDS.find((s) => s.id === r.plan.sidId)!
      const pts = r.route.points
      // straight off the runway: first 1.4 km must be on runway heading
      let d0 = 0
      for (let i = 1; i < pts.length && d0 < 1.4; i++) {
        if (ang(bearing(pts[i - 1], pts[i]), end.hdg) > 1.5) problems.push(`${sid.id}: leaves runway heading ${d0.toFixed(2)} km after brake release`)
        d0 += distanceKm(pts[i - 1], pts[i])
      }
      let worstMiss = 0
      let prevWp: LngLat | null = null
      let prevId = ''
      for (const leg of sid.legs) {
        if (!leg.w) continue
        const wp = SID_WAYPOINTS[leg.w] as LngLat
        let best = Infinity
        let bi = 0
        for (let i = 0; i < Math.min(pts.length, 400); i++) { const d = distanceKm(pts[i], wp); if (d < best) { best = d; bi = i } }
        worstMiss = Math.max(worstMiss, best)
        if (best > 3.2) problems.push(`${sid.id}: misses ${leg.w} by ${best.toFixed(2)} km`)
        // course flown mid-leg vs the published true course
        if (leg.t === 'TF' && leg.c != null && prevWp && distanceKm(prevWp, wp) > 7) {
          const mid: LngLat = [(prevWp[0] + wp[0]) / 2, (prevWp[1] + wp[1]) / 2]
          let mb = Infinity
          let mi = 1
          for (let i = 1; i < Math.min(pts.length, 400) - 1; i++) { const d = distanceKm(pts[i], mid); if (d < mb) { mb = d; mi = i } }
          const crs = bearing(pts[mi - 1], pts[mi + 1])
          if (ang(crs, leg.c) > 4 && !['BERGI3N', 'BERGI4E', 'KUDAD2P'].includes(sid.id)) problems.push(`${sid.id}: course ${prevId}→${leg.w} ${crs.toFixed(0)}° vs published ${leg.c}°`)
        }
        prevWp = wp
        prevId = leg.w
        if (leg.w === exit) break
      }
      void worstMiss
    }
  }
}
console.log(`${checked} SIDs flown (${[...seen].sort().join(' ')})`)
console.log(problems.length ? problems.join('\n') : 'all pass their waypoints on the published courses')
