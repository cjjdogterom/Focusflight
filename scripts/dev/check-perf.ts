import { buildProfile738, distanceToAltitudeM, landingRollM } from '../../src/lib/perf'
import { FT, KT } from '../../src/lib/atmosphere'

for (const km of [190, 420, 900, 1500, 2300]) {
  const p = buildProfile738({ pathM: km * 1000, depElevM: -3, arrElevM: 25, trackDeg: 200 })
  const row = (t: number) => {
    const s = p.at(t)
    return `${Math.round(t)}s s=${(s.s / 1000).toFixed(1)}km alt=${Math.round(s.altM / FT)}ft gs=${Math.round(s.gsMs / KT)}kt cas=${Math.round(s.casKt)} vs=${Math.round(s.vsFpm)} M${s.mach.toFixed(2)} ${s.phase}`
  }
  console.log(`--- ${km} km: FL${p.cruiseFL} dur ${(p.durationSec / 60).toFixed(1)} min, liftoff ${p.tLiftoff.toFixed(1)}s/${Math.round(p.sLiftoff)}m, ToC ${(p.tToc / 60).toFixed(1)}min/${Math.round(p.sToc / 1000)}km, ToD ${Math.round((p.pathM - p.sTod) / 1000)}km before, desc ${((p.tTouchdown - p.tTod) / 60).toFixed(1)}min, roll ${Math.round(p.pathM - p.sTouchdown)}m/${(p.durationSec - p.tTouchdown).toFixed(1)}s`)
  if (km === 900) for (const t of [10, 30, 38, 45, 60, 90, 120, 180, 300, 600, 900, p.tToc + 60, p.tTod + 120, p.tTouchdown - 600, p.tTouchdown - 300, p.tTouchdown - 120, p.tTouchdown - 30, p.tTouchdown - 4, p.tTouchdown + 10, p.durationSec]) console.log('   ', row(t))
  let prev = -1
  let bad = 0
  for (let t = 0; t <= p.durationSec; t += 5) { const s = p.at(t).s; if (s < prev) bad++; prev = s }
  if (bad || Math.abs(p.at(p.durationSec).distFrac - 1) > 1e-6) console.log('  !! monotonic/dist problem', bad, p.at(p.durationSec).distFrac)
}
console.log('500ft at', Math.round(distanceToAltitudeM(-3, 500 * FT)), 'm; landing roll', Math.round(landingRollM(0, 3000)), 'm')
