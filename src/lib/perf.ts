// Boeing 737-800 flight profile, simulated second by second along the real
// route geometry. Nothing is stretched to fit a session: the simulated flight
// time IS the session length, so ground speed, altitude and position on the
// map are the real ones for the whole flight.
//
// Performance figures follow the EUROCONTROL Aircraft Performance Database for
// the B738 (V2 145 kt, initial climb 3000 ft/min, 250 kt below FL100, 290 kt /
// Mach 0.78 climb, Mach 0.78 cruise, 280 kt descent, Vapp 140 kt) and normal
// airline procedure (NADP 2 thrust reduction at 1500 ft, 3° glide path,
// 50 ft over the threshold, autobrake + reversers on the roll-out).

import { KT, FT, FPM, casToTas, casToMach, machToTas, tasToCas, tasToMach } from './atmosphere'

export interface PerfInput {
  /** arc length of the full route geometry: brake release → standstill */
  pathM: number
  depElevM: number
  arrElevM: number
  /** great-circle track departure → arrival; decides odd/even cruise levels */
  trackDeg: number
  /** path distance up to which the SID's "MAX 220 KIAS" restriction applies */
  speedLimitEndM?: number
  /** runway remaining beyond the touchdown point, metres */
  landingAvailM?: number
  /** fixed cruise flight level — chosen from the route length when omitted */
  cruiseFL?: number
}

export type Phase =
  | 'roll'
  | 'initial'
  | 'climb'
  | 'cruise'
  | 'descent'
  | 'approach'
  | 'landing'
  | 'arrived'

export interface FlightState {
  /** metres flown along the route geometry */
  s: number
  distFrac: number
  altM: number
  /** height above the departure (first half) / arrival (second half) field */
  aglM: number
  gsMs: number
  casKt: number
  mach: number
  vsFpm: number
  phase: Phase
}

export interface Profile738 {
  durationSec: number
  cruiseFL: number
  pathM: number
  tLiftoff: number
  sLiftoff: number
  tToc: number
  sToc: number
  tTod: number
  sTod: number
  tTouchdown: number
  sTouchdown: number
  at(tSec: number): FlightState
  /** vertical profile for charts: [distance km, altitude ft] */
  chart: [number, number][]
}

const VR = 145 // rotation, kt CAS
const V_INITIAL = 165 // V2 + 20 to the thrust-reduction altitude
const V_LOW = 250 // below FL100
const V_SID_MAX = 220
const V_CLIMB = 290
const MACH = 0.78
const V_DESC = 290 // same schedule as the climb: no speed step at top of descent
const V_TD = 135 // touchdown
const THRUST_RED_M = 1500 * FT
const FL100_M = 10000 * FT
const TAN3 = Math.tan((3 * Math.PI) / 180)
/** where the 3° glide path meets the 3000 ft intercept altitude */
export const GLIDE_INTERCEPT_M = (3000 * FT) / TAN3
const LEVEL_SEGMENT_M = 4000
/** touchdown point beyond the landing threshold (50 ft crossing height) */
export const TOUCHDOWN_OFFSET_M = 300

type Tbl = [number, number][]
const ROC_250: Tbl = [[0, 3200], [5000, 2900], [10000, 2500]]
const ROC_HIGH: Tbl = [[10000, 2400], [20000, 2000], [28000, 1500], [33000, 1200], [37000, 900], [39000, 650], [41000, 350]]

function tbl(t: Tbl, x: number): number {
  if (x <= t[0][0]) return t[0][1]
  for (let i = 1; i < t.length; i++) {
    if (x <= t[i][0]) {
      const f = (x - t[i - 1][0]) / (t[i][0] - t[i - 1][0])
      return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * f
    }
  }
  return t[t.length - 1][1]
}

interface Sample {
  t: number
  s: number
  h: number
  gs: number
  vs: number
  cas: number // m/s
}

/** brake release → cruise altitude. `stopAtAltM` cuts the run short (helpers). */
function simulateClimb(inp: PerfInput, cruiseAltM: number, stopAtAltM?: number): { samples: Sample[]; tLiftoff: number; sLiftoff: number } {
  const elev = inp.depElevM
  const limEnd = inp.speedLimitEndM ?? 0
  const out: Sample[] = []
  let t = 0
  let s = 0
  let h = elev
  let tas = 0
  let cas = 0
  out.push({ t, s, h, gs: 0, vs: 0, cas: 0 })

  // takeoff roll: thrust lapse + drag make the acceleration fall off with speed
  const vr = VR * KT
  const dtG = 0.5
  while (cas < vr) {
    const a = 2.45 - 0.7 * (cas / vr) ** 2
    s += tas * dtG + 0.5 * a * dtG * dtG
    tas += a * dtG
    cas = tasToCas(tas, elev)
    t += dtG
    out.push({ t, s, h, gs: tas, vs: 0, cas })
  }
  // rotation: nose comes up, main gear leaves the runway ~3 s later
  for (let k = 0; k < 6; k++) {
    const a = 1.6
    s += tas * dtG + 0.5 * a * dtG * dtG
    tas += a * dtG
    cas = tasToCas(tas, elev)
    t += dtG
    out.push({ t, s, h, gs: tas, vs: 0, cas })
  }
  const tLiftoff = t
  const sLiftoff = s

  const dt = 1
  let airT = 0
  for (let guard = 0; guard < 6000; guard++) {
    const aal = h - elev
    const hFt = h / FT
    let target: number
    let acc: number
    if (aal < THRUST_RED_M) {
      target = V_INITIAL * KT
      acc = 1.0
    } else if (h < FL100_M) {
      target = (s < limEnd ? V_SID_MAX : V_LOW) * KT
      acc = 0.6
    } else {
      target = V_CLIMB * KT
      acc = 0.45
    }
    let accelerating = cas < target - 0.5
    cas = Math.min(target, cas + acc * dt)
    if (casToMach(cas, h) > MACH) {
      // above the crossover altitude the climb is flown at constant Mach
      tas = machToTas(MACH, h)
      cas = tasToCas(tas, h)
      accelerating = false
    } else {
      tas = casToTas(cas, h)
    }

    let roc: number
    if (aal < THRUST_RED_M) roc = 3000 * Math.min(1, (airT + 1) / 7)
    else if (accelerating) roc = h < FL100_M ? 1800 : 1300
    else roc = h < FL100_M ? tbl(ROC_250, hFt) : tbl(ROC_HIGH, hFt)
    let vs = roc * FPM
    const rem = cruiseAltM - h
    if (rem <= 0.5) {
      if (!accelerating) break
      vs = 0
    } else {
      vs = Math.min(vs, Math.max(rem / 10, 0.6))
    }
    h = Math.min(cruiseAltM, h + vs * dt)
    const gs = Math.sqrt(Math.max(tas * tas - vs * vs, (0.8 * tas) ** 2))
    s += gs * dt
    t += dt
    airT += dt
    out.push({ t, s, h, gs, vs, cas })
    if (stopAtAltM != null && h >= stopAtAltM) break
  }
  return { samples: out, tLiftoff, sLiftoff }
}

/** touchdown ← cruise altitude, integrated BACKWARDS from the runway so the
 *  aircraft arrives exactly on the 3° glide path. t/s count back from touchdown. */
function simulateDescent(inp: PerfInput, cruiseAltM: number): Sample[] {
  const elev = inp.arrElevM
  const interceptAlt = elev + 3000 * FT
  const levelEnd = GLIDE_INTERCEPT_M + LEVEL_SEGMENT_M
  const out: Sample[] = []
  let t = 0
  let d = 0
  let h = elev
  let cas = V_TD * KT
  let tas = casToTas(cas, h)
  out.push({ t, s: d, h, gs: tas, vs: 0, cas })
  const dt = 1
  for (let guard = 0; guard < 8000; guard++) {
    const aal = h - elev
    let target: number
    if (d < 600) target = 137
    else if (aal < 1400 * FT) target = 142
    else if (aal < 2400 * FT) target = 160
    else if (d < levelEnd + 3000) target = 180
    else if (d < levelEnd + 14000) target = 210
    else if (h < FL100_M) target = V_LOW
    else target = V_DESC
    target *= KT
    const rate = (h < FL100_M ? 1.0 : 0.7) * KT
    let slowing = cas < target - 0.5 // seen forwards: still decelerating here
    cas = cas < target ? Math.min(target, cas + rate * dt) : Math.max(target, cas - rate * dt)
    if (casToMach(cas, h) > MACH) {
      tas = machToTas(MACH, h)
      cas = tasToCas(tas, h)
      slowing = false
    } else {
      tas = casToTas(cas, h)
    }

    let vs: number // positive = aircraft descending (forwards)
    if (d < GLIDE_INTERCEPT_M) {
      const hNext = Math.min(interceptAlt, elev + (d + tas * dt) * TAN3)
      vs = (hNext - h) / dt
    } else if (d < levelEnd) {
      vs = 0
    } else {
      let rod: number
      if (h < FL100_M) rod = slowing ? 900 : 1500
      else if (slowing) rod = 700
      else rod = h < 25000 * FT ? 2500 : 2200
      // ease into the descent at the top
      rod = Math.min(rod, 500 + ((cruiseAltM - h) / FT) * 1.5)
      vs = rod * FPM
    }
    if (d >= levelEnd && cruiseAltM - h <= 0.5) break
    h = Math.min(cruiseAltM, h + vs * dt)
    const gs = Math.sqrt(Math.max(tas * tas - vs * vs, (0.8 * tas) ** 2))
    d += gs * dt
    t += dt
    out.push({ t, s: d, h, gs, vs, cas })
    if (d >= levelEnd && cruiseAltM - h <= 0.5) break
  }
  return out
}

/** spoilers + autobrake + reversers: touchdown → standstill */
function simulateRollout(inp: PerfInput): Sample[] {
  const elev = inp.arrElevM
  let tas = casToTas(V_TD * KT, elev)
  const derot = 1.5 // seconds until the nose wheel is down and brakes bite
  const v1 = tas - 0.5 * derot
  const avail = inp.landingAvailM ?? 2400
  const need = (v1 * v1) / (2 * Math.max(300, avail - 150 - (tas * derot - 0.25 * derot * derot)))
  const brake = Math.min(3.2, Math.max(1.8, need))
  const out: Sample[] = []
  let t = 0
  let s = 0
  out.push({ t, s, h: elev, gs: tas, vs: 0, cas: V_TD * KT })
  const dt = 0.5
  while (tas > 0) {
    const a = t < derot ? 0.5 : brake
    const step = Math.min(dt, tas / a)
    s += tas * step - 0.5 * a * step * step
    tas = Math.max(0, tas - a * step)
    t += step
    out.push({ t, s, h: elev, gs: tas, vs: 0, cas: tasToCas(tas, elev) })
  }
  return out
}

/** distance from touchdown to standstill — the route geometry ends there */
export function landingRollM(arrElevM: number, landingAvailM: number): number {
  const r = simulateRollout({ pathM: 0, depElevM: 0, arrElevM, trackDeg: 0, landingAvailM })
  return r[r.length - 1].s
}

const climbDistCache = new Map<string, number>()
/** ground distance from brake release until passing `amslM` (e.g. the 500 ft
 *  turn altitude of a SID) — the turn on the map starts exactly there */
export function distanceToAltitudeM(depElevM: number, amslM: number): number {
  const key = `${Math.round(depElevM)}:${Math.round(amslM)}`
  const hit = climbDistCache.get(key)
  if (hit != null) return hit
  const target = Math.max(amslM, depElevM + 30)
  const { samples } = simulateClimb({ pathM: 0, depElevM, arrElevM: 0, trackDeg: 0 }, target + 3000, target)
  const d = samples[samples.length - 1].s
  climbDistCache.set(key, d)
  return d
}

function cruiseLevels(trackDeg: number, pathM: number): number[] {
  const east = ((trackDeg % 360) + 360) % 360 < 180
  const top = pathM >= 1_300_000 ? (east ? 390 : 380) : east ? 370 : 360
  const out: number[] = []
  for (let fl = top; fl >= 60; fl -= 20) out.push(fl)
  return out
}

export function buildProfile738(inp: PerfInput): Profile738 {
  const roll = simulateRollout(inp)
  const rollM = roll[roll.length - 1].s
  const levels = inp.cruiseFL ? [inp.cruiseFL] : cruiseLevels(inp.trackDeg, inp.pathM)
  let pick: { fl: number; climb: ReturnType<typeof simulateClimb>; desc: Sample[]; cruiseM: number } | null = null
  for (const fl of levels) {
    const alt = fl * 100 * FT
    const climb = simulateClimb(inp, alt)
    const desc = simulateDescent(inp, alt)
    const cruiseM = inp.pathM - rollM - climb.samples[climb.samples.length - 1].s - desc[desc.length - 1].s
    pick = { fl, climb, desc, cruiseM }
    // a real flight plan levels off for a meaningful stretch
    if (cruiseM >= Math.max(60_000, inp.pathM * 0.22)) break
  }
  const { fl, climb } = pick!
  let c = climb.samples
  let desc = pick!.desc
  let cruiseM = pick!.cruiseM
  let shortHop = false
  const sTouchdown = Math.max(1, inp.pathM - rollM)
  const pathM = sTouchdown + rollM
  if (cruiseM < 0) {
    // a hop too short to reach even the lowest level: climb until the climb
    // meets the descent path, then follow that down (no level segment)
    const descAltAt = (d: number): number => {
      for (let i = 1; i < desc.length; i++) {
        if (desc[i].s >= d) {
          const f = (d - desc[i - 1].s) / Math.max(1e-6, desc[i].s - desc[i - 1].s)
          return desc[i - 1].h + (desc[i].h - desc[i - 1].h) * f
        }
      }
      return Infinity
    }
    let cut = c.length - 1
    for (let i = 1; i < c.length; i++) {
      if (c[i].s >= sTouchdown || c[i].h >= descAltAt(sTouchdown - c[i].s)) {
        cut = i
        break
      }
    }
    c = c.slice(0, cut + 1)
    const dCut = Math.max(0, sTouchdown - c[c.length - 1].s)
    desc = desc.filter((p) => p.s < dCut)
    cruiseM = Math.max(0, dCut - (desc.length ? desc[desc.length - 1].s : 0))
    shortHop = true
  }
  // level flight between top of climb and top of descent: both boundary
  // samples carry the cruise state, so nothing drifts across the cruise
  const cEnd = c[c.length - 1]
  const dTop = desc[desc.length - 1]
  const cruiseGs = Math.max(cEnd.gs, 60)
  cEnd.vs = 0
  cEnd.gs = cruiseGs
  if (dTop) {
    dTop.vs = 0
    dTop.gs = cruiseGs
    dTop.cas = cEnd.cas
    dTop.h = cEnd.h
  }
  const tToc = cEnd.t
  const sToc = cEnd.s
  const tTod = tToc + Math.max(cruiseM / cruiseGs, 0.5)
  const sTod = sToc + cruiseM
  const tTouchdown = tTod + (dTop ? dTop.t : 0)

  const n = c.length + desc.length + roll.length
  const T = new Float64Array(n)
  const S = new Float64Array(n)
  const H = new Float64Array(n)
  const GS = new Float64Array(n)
  const VS = new Float64Array(n)
  const CAS = new Float64Array(n)
  let k = 0
  const put = (t: number, s: number, h: number, gs: number, vs: number, cas: number) => {
    T[k] = t; S[k] = s; H[k] = h; GS[k] = gs; VS[k] = vs; CAS[k] = cas
    k++
  }
  for (const p of c) put(p.t, p.s, p.h, p.gs, p.vs, p.cas)
  for (let i = desc.length - 1; i >= 0; i--) {
    const p = desc[i]
    put(tTouchdown - p.t, sTouchdown - p.s, p.h, p.gs, -p.vs, p.cas)
  }
  for (let i = 1; i < roll.length; i++) {
    const p = roll[i]
    put(tTouchdown + p.t, sTouchdown + p.s, p.h, p.gs, 0, p.cas)
  }
  const N = k
  // a very short flight starts down while still on the low-level speed
  // schedule: ease the indicated speeds over the first seconds of descent
  {
    const i0 = c.length
    const i1 = Math.min(k - 1, i0 + 40)
    if (i1 > i0 + 1 && Math.abs(GS[i0 + 1] - GS[i0]) > 2) {
      const g0 = GS[i0], g1 = GS[i1], c0 = CAS[i0], c1 = CAS[i1]
      for (let i = i0; i <= i1; i++) {
        const f = (i - i0) / (i1 - i0)
        GS[i] = g0 + (g1 - g0) * f
        CAS[i] = c0 + (c1 - c0) * f
      }
    }
  }
  if (shortHop) {
    // climb and descent meet at different speeds: ease the indicated speeds
    // across the seam (position is integrated separately and unaffected)
    const seam = c.length - 1
    const a = Math.max(0, seam - 45)
    const b = Math.min(N - 1, seam + 45)
    const g0 = GS[a], g1 = GS[b], c0 = CAS[a], c1 = CAS[b]
    for (let i = a; i <= b; i++) {
      const f = (i - a) / Math.max(1, b - a)
      GS[i] = g0 + (g1 - g0) * f
      CAS[i] = c0 + (c1 - c0) * f
    }
  }
  const durationSec = T[N - 1]
  const approachStartS = sTouchdown - (GLIDE_INTERCEPT_M + LEVEL_SEGMENT_M)
  const tInitialEnd = (() => {
    for (const p of c) if (p.h - inp.depElevM >= THRUST_RED_M) return p.t
    return climb.tLiftoff
  })()

  const chart: [number, number][] = []
  const stride = Math.max(1, Math.floor(N / 160))
  for (let i = 0; i < N; i += stride) chart.push([S[i] / 1000, H[i] / FT])
  chart.push([S[N - 1] / 1000, H[N - 1] / FT])

  const at = (tSec: number): FlightState => {
    const t = Math.max(0, Math.min(durationSec, tSec))
    let lo = 0
    let hi = N - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (T[mid] <= t) lo = mid
      else hi = mid
    }
    const span = T[hi] - T[lo]
    const f = span > 0 ? (t - T[lo]) / span : 0
    const L = (A: Float64Array) => A[lo] + (A[hi] - A[lo]) * f
    const s = L(S)
    const altM = L(H)
    const gs = L(GS)
    const cas = L(CAS)
    let phase: Phase
    if (t >= durationSec) phase = 'arrived'
    else if (t < climb.tLiftoff) phase = 'roll'
    else if (t < tInitialEnd) phase = 'initial'
    else if (t < tToc) phase = 'climb'
    else if (t < tTod) phase = 'cruise'
    else if (t >= tTouchdown) phase = 'landing'
    else if (s >= approachStartS) phase = 'approach'
    else phase = 'descent'
    const firstHalf = t < (tToc + tTod) / 2
    return {
      s,
      distFrac: Math.min(1, s / pathM),
      altM,
      aglM: Math.max(0, altM - (firstHalf ? inp.depElevM : inp.arrElevM)),
      gsMs: gs,
      casKt: cas / KT,
      mach: gs > 60 ? tasToMach(Math.hypot(gs, L(VS)), altM) : 0,
      vsFpm: L(VS) / FPM,
      phase,
    }
  }

  return {
    durationSec,
    cruiseFL: fl,
    pathM,
    tLiftoff: climb.tLiftoff,
    sLiftoff: climb.sLiftoff,
    tToc,
    sToc,
    tTod,
    sTod,
    tTouchdown,
    sTouchdown,
    at,
    chart,
  }
}
