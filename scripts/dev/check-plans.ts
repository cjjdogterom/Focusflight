import { EU_DESTINATIONS, planFlight } from '../../src/lib/flightplan'
import { bearing, distanceKm } from '../../src/lib/geo'
import { ALL_SIDS, runwayEnds } from '../../src/lib/navdata'
import type { Wind } from '../../src/lib/wind'

const w = (dir: number | null, kt: number): Wind => ({ dirDeg: dir, speedKt: kt, gustKt: kt, source: 'model', atMs: 0 })
const noon = new Date('2026-12-01T11:00:00Z')
const night = new Date('2026-12-01T23:30:00Z')
const fmt = (s: number) => `${Math.floor(s / 3600)}:${String(Math.round((s % 3600) / 60)).padStart(2, '0')}`

function maxKink(pts: [number, number][]) {
  let worst = 0
  let at = 0
  for (let i = 1; i < pts.length - 1; i++) {
    if (distanceKm(pts[i - 1], pts[i]) < 0.01 || distanceKm(pts[i], pts[i + 1]) < 0.01) continue
    let d = Math.abs(bearing(pts[i - 1], pts[i]) - bearing(pts[i], pts[i + 1])) % 360
    if (d > 180) d = 360 - d
    if (d > worst) { worst = d; at = i }
  }
  return { worst, at }
}

console.log('== all destinations, calm, midday')
for (const d of EU_DESTINATIONS) {
  const r = planFlight(d.iata, { dep: w(null, 0), arr: w(null, 0) }, noon)
  if (!r) { console.log(d.iata, 'NO PLAN'); continue }
  const k = maxKink(r.route.points)
  console.log(`${d.iata} ${d.city.padEnd(18)} gc ${Math.round(d.gcKm)} path ${Math.round(r.plan.pathKm)} km  ${fmt(r.plan.durationSec)}  FL${r.plan.cruiseFL}  kink ${k.worst.toFixed(0)}°@${k.at}/${r.route.points.length}  ${r.plan.routeText.slice(0, 95)}`)
}

console.log('\n== runway logic for a few winds (dest LHR=west, FRA=east)')
for (const [label, wind, when] of [
  ['calm day', w(null, 0), noon], ['N 010/12', w(10, 12), noon], ['SW 230/15', w(230, 15), noon], ['S 170/13', w(170, 13), noon],
  ['E 090/18', w(90, 18), noon], ['W 270/28', w(270, 28), noon], ['SW 230/15 night', w(230, 15), night], ['N 360/10 night', w(360, 10), night],
] as [string, Wind, Date][]) {
  const out: string[] = []
  for (const dest of ['LHR', 'FRA', 'EDI', 'CPH', 'BCN']) {
    const r = planFlight(dest, { dep: wind, arr: wind }, when)
    out.push(r ? `${dest}: ${r.plan.depRwy} ${r.plan.sidId} → ${r.plan.arrRwy}` : `${dest}: none`)
  }
  console.log(label.padEnd(18), out.join(' | '))
}

console.log('\n== every SID builds (kink check on the SID geometry, calm)')
const bad: string[] = []
for (const d of EU_DESTINATIONS.filter((x) => ['LHR', 'EDI', 'BRU', 'FRA', 'ZRH', 'CPH', 'VIE'].includes(x.iata))) {
  for (const end of runwayEnds('AMS')) {
    for (const when of [noon, night]) {
      const r = planFlight(d.iata, { dep: w(null, 0), arr: w(null, 0) }, when, { depRwy: end.id })
      if (!r || r.plan.depRwy !== end.id) continue
      const k = maxKink(r.route.points)
      const sidPts = r.route.points.filter((_, i) => i < 400)
      void sidPts
      if (k.worst > 14) bad.push(`${d.iata} ${end.id} ${r.plan.sidId}: kink ${k.worst.toFixed(0)}° at ${k.at}/${r.route.points.length} (${(distanceKm(r.route.points[0], r.route.points[k.at])).toFixed(1)} km from start)`)
    }
  }
}
console.log(bad.length ? bad.join('\n') : 'all smooth (<14°)')
console.log('SIDs', ALL_SIDS.length)
