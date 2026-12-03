// Regression checks from the engine review: level cruise must read level,
// no speed step at top of descent, short hops stay continuous, a closed
// runway is never the fallback, overrides respect the wind limits.
import { buildProfile738 } from '../../src/lib/perf'
import { planFlight } from '../../src/lib/flightplan'
import { departureOptions } from '../../src/lib/runwayChoice'
import { offsetM } from '../../src/lib/procGeo'
import { bearing, distanceKm } from '../../src/lib/geo'
import { runwayEnds } from '../../src/lib/navdata'
import { KT } from '../../src/lib/atmosphere'
import type { Wind } from '../../src/lib/wind'
const w = (dir: number | null, kt: number): Wind => ({ dirDeg: dir, speedKt: kt, gustKt: kt, source: 'model', atMs: 0 })
let fail = 0
const ok = (c: boolean, msg: string) => { if (!c) { fail++; console.log('FAIL', msg) } }

for (const km of [35, 60, 120, 190, 400, 1300, 2300]) {
  const p = buildProfile738({ pathM: km * 1000, depElevM: -3, arrElevM: 20, trackDeg: 200 })
  let maxVsCruise = 0, maxGsStep = 0, prev = p.at(0), backwards = 0, maxAltStep = 0
  for (let t = 1; t <= p.durationSec; t += 1) {
    const s = p.at(t)
    if (s.phase === 'cruise') maxVsCruise = Math.max(maxVsCruise, Math.abs(s.vsFpm))
    maxGsStep = Math.max(maxGsStep, Math.abs(s.gsMs - prev.gsMs) / KT)
    maxAltStep = Math.max(maxAltStep, Math.abs(s.altM - prev.altM))
    if (s.s < prev.s - 1e-6) backwards++
    prev = s
  }
  console.log(`${km} km: FL${p.cruiseFL} ${(p.durationSec / 60).toFixed(1)} min | cruise |vs| ≤ ${maxVsCruise.toFixed(0)} fpm | max GS step ${maxGsStep.toFixed(1)} kt/s | max alt step ${maxAltStep.toFixed(1)} m/s | pathM ${Math.round(p.pathM)}`)
  ok(maxVsCruise < 5, `${km}: cruise vs`)
  ok(maxGsStep < 6, `${km}: gs step ${maxGsStep}`)
  ok(maxAltStep < 20, `${km}: alt step`)
  ok(backwards === 0, `${km}: backwards`)
  ok(Math.abs(p.pathM - km * 1000) < 1, `${km}: pathM`)
  ok(Math.abs(p.at(p.durationSec).s - p.pathM) < 1, `${km}: ends at path end`)
}
const night = new Date('2026-12-01T23:30:00Z')
const noon = new Date('2026-12-01T11:00:00Z')
for (let dir = 0; dir < 360; dir += 10) for (const kt of [24, 30, 45]) for (const exit of ['IDRID', 'BERGI', 'WOODY', 'ANDIK', 'ARNEM', 'LOPIK', 'EDUPO']) {
  const o = departureOptions(exit, w(dir, kt), night).find((x) => x.auto)!
  ok(o.reason !== "'s nachts gesloten", `closed runway ${o.end.id} auto at night ${dir}/${kt} ${exit}`)
}
const a = planFlight('LHR', { dep: w(270, 30), arr: w(270, 30) }, noon, { depRwy: '09', arrRwy: '09L' })!
ok(a.plan.depRwy !== '09' && a.plan.arrRwy !== '09L', `override outside limits flown: ${a.plan.depRwy}/${a.plan.arrRwy}`)
const b = planFlight('LHR', { dep: w(null, 0), arr: w(null, 0) }, noon, { depRwy: '24' })!
ok(b.plan.depRwy === '24', 'allowed override ignored')
for (const e of runwayEnds('AMS')) {
  const far = offsetM(e.start, e.hdg, e.lenM)
  ok(distanceKm(far, e.far) * 1000 < 3, `offsetM misses far end of ${e.id} by ${(distanceKm(far, e.far) * 1000).toFixed(1)} m`)
  const mid = offsetM(e.start, e.hdg, 1500)
  const d = Math.abs(bearing(e.start, mid) - e.hdg)
  ok(Math.min(d, 360 - d) < 0.01, `offsetM off heading on ${e.id}`)
}
console.log(fail ? `${fail} FAILED` : 'all review regressions pass')
