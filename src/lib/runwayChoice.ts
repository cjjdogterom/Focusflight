// Which runway is in use? Schiphol: the preferential runway system from AIP
// Netherlands (EHAM AD 2.21/2.22) applied to the live wind. Destinations: the
// runway end with the best headwind that is really used for landings.
//
// AIP facts encoded here:
//  - most used departure runways, in order: 36L, 24, 36C, 18L, 18C, 09
//  - 18R is never used for departures (36L never for arrivals); 36R never for
//    departures (18L never for arrivals)
//  - night (22:30–06:30 local): 04/22 and 09/27 closed, no departures from
//    36C and 18L; supplementary night SIDs apply on 36L and 06
//  - outside the night two departure runways may be in use (outbound peak):
//    the second one takes the departures to the east and south
// Wind limits used by LVNL for runway selection: 20 kt crosswind, 7 kt
// tailwind; gusts only count when they exceed the mean wind by 10 kt.

import { ALL_SIDS, runwayEnds, type RunwayEnd, type SidDef } from './navdata'
import { distanceKm, bearing, type LngLat } from './geo'
import type { Wind } from './wind'

export interface RunwayOption {
  end: RunwayEnd
  /** + headwind / − tailwind, kt */
  headKt: number
  /** absolute crosswind, kt */
  crossKt: number
  allowed: boolean
  /** why a runway is not available (Dutch, UI text) */
  reason?: string
  /** departure only: the SID flown from this runway */
  sid?: SidDef
  /** the runway ATC would assign right now */
  auto?: boolean
}

const MAX_CROSS = 20
const MAX_TAIL = 7
const DEP_ORDER = ['36L', '24', '36C', '18L', '18C', '09', '27', '06', '22', '04']
const NIGHT_ORDER = ['36L', '24', '18C', '06']
const NIGHT_CLOSED = new Set(['04', '22', '09', '27', '36C', '18L'])
const NO_DEPARTURES = new Set(['18R', '36R'])
/** SID exits to the west / north-west: these stay on the primary runway */
const WEST_EXITS = new Set(['BERGI', 'WISPA', 'IDRID', 'VALKO', 'VOLLA', 'DENAG', 'BAHSI'])

export function windComponents(hdgTrue: number, wind: Wind): { head: number; cross: number } {
  if (wind.dirDeg == null || wind.speedKt < 1) return { head: 0, cross: 0 }
  const speed = wind.gustKt - wind.speedKt >= 10 ? wind.gustKt : wind.speedKt
  const ang = ((wind.dirDeg - hdgTrue) * Math.PI) / 180
  return { head: speed * Math.cos(ang), cross: Math.abs(speed * Math.sin(ang)) }
}

/** Schiphol night regime: 22:30–06:30 local time (2130–0530 UTC in winter) */
export function isNightAms(date: Date): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 12) % 24
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0)
  const min = h * 60 + m
  return min >= 22 * 60 + 30 || min < 6 * 60 + 30
}

/** the SID from this runway that leads to the route's first fix */
export function sidFor(rwyId: string, exit: string, night: boolean): SidDef | undefined {
  const cands = ALL_SIDS.filter((s) => s.rwy === rwyId && s.legs.some((l) => l.w === exit))
  if (!cands.length) return undefined
  const score = (s: SidDef) => {
    let v = 0
    // supplementary SIDs are for the night only, and then they take priority
    if (s.night) v += night ? 10 : -100
    // RWY 24: the RF procedures (…S/K) are standard, …Q/J the alternatives
    if (/[SK]$/.test(s.id)) v += 2
    if (/[QJ]$/.test(s.id)) v -= 2
    // where two SIDs reach the same exit, prefer the one named after it
    if (s.id.startsWith(exit.slice(0, 4))) v += 1
    if (/^(SPY|BETUS|IDRID)/.test(s.id)) v -= 1
    return v
  }
  return [...cands].sort((a, b) => score(b) - score(a))[0]
}

/** all Schiphol departure runways for this exit; [0] is the one in use */
export function departureOptions(exit: string, wind: Wind, date: Date): RunwayOption[] {
  const night = isNightAms(date)
  const opts: RunwayOption[] = []
  const closedIds = new Set<string>()
  const windOk = new Map<string, boolean>()
  for (const end of runwayEnds('AMS')) {
    if (NO_DEPARTURES.has(end.id)) continue
    const { head, cross } = windComponents(end.hdg, wind)
    const okWind = head >= -MAX_TAIL && cross <= MAX_CROSS
    const closed = night && NIGHT_CLOSED.has(end.id)
    windOk.set(end.id, okWind && !closed)
    const sid = sidFor(end.id, exit, night)
    if (!sid) continue
    let reason: string | undefined
    if (closed) reason = "'s nachts gesloten"
    else if (head < -MAX_TAIL) reason = `rugwind ${Math.round(-head)} kt`
    else if (cross > MAX_CROSS) reason = `zijwind ${Math.round(cross)} kt`
    opts.push({ end, headKt: head, crossKt: cross, allowed: !reason, reason, sid })
    if (closed) closedIds.add(end.id)
  }

  const east = !WEST_EXITS.has(exit)
  let order: string[]
  if (night) order = NIGHT_ORDER
  else if (windOk.get('36L')) order = east ? ['36C', '36L', ...DEP_ORDER] : ['36L', ...DEP_ORDER]
  else if (windOk.get('24')) order = east ? ['18L', '24', ...DEP_ORDER] : ['24', ...DEP_ORDER]
  else order = DEP_ORDER
  order = [...order, ...DEP_ORDER]

  let pick = order.map((id) => opts.find((o) => o.end.id === id && o.allowed)).find(Boolean)
  // nothing within limits (storm): the least bad OPEN runway, flagged as such
  if (!pick) {
    const open = opts.filter((o) => !closedIds.has(o.end.id))
    pick = [...(open.length ? open : opts)].sort(
      (a, b) => b.headKt - 0.5 * b.crossKt - (a.headKt - 0.5 * a.crossKt),
    )[0]
  }
  if (pick) pick.auto = true

  const rank = (o: RunwayOption) =>
    (o.auto ? 0 : o.allowed ? 100 : 200) + Math.max(0, DEP_ORDER.indexOf(o.end.id))
  return opts.sort((a, b) => rank(a) - rank(b))
}

/** runway ends really used for landings, where the layout dictates it */
const LANDING_ENDS: Record<string, string[]> = {
  FRA: ['07L', '25R', '07R', '25L'],
  MAD: ['32L', '32R', '18L', '18R'],
  CDG: ['26L', '27R', '08R', '09L'],
  ZRH: ['14', '28', '34'],
  FCO: ['16L', '16R', '34L', '34R'],
  CPH: ['22L', '04L', '12', '30'],
  BCN: ['24R', '06L'],
  MXP: ['35L', '35R'],
  ARN: ['01L', '01R', '19L', '19R', '26'],
  BUD: ['31R', '13R'],
  VIE: ['11', '16', '34'],
  MAN: ['23R', '05L'],
  LGW: ['26L', '08R'],
  PMI: ['24L', '06L'],
  NCE: ['04L', '22R'],
}

/** landing runways at a destination; [0] is the one in use for this wind */
export function arrivalOptions(iata: string, wind: Wind, inboundFix: LngLat): RunwayOption[] {
  const only = LANDING_ENDS[iata]
  const ends = runwayEnds(iata).filter((e) => e.lenM >= 2000 && (!only || only.includes(e.id)))
  const scored = ends.map((end) => {
    const { head, cross } = windComponents(end.hdg, wind)
    const allowed = head >= -8 && cross <= 30
    let reason: string | undefined
    if (head < -8) reason = `rugwind ${Math.round(-head)} kt`
    else if (cross > 30) reason = `zijwind ${Math.round(cross)} kt`
    // light winds: the runway that needs the least manoeuvring from the
    // arrival side, preferring the longer / nearer of parallel runways
    const inbound = bearing(inboundFix, end.thr)
    const align = Math.cos(((end.hdg - inbound) * Math.PI) / 180)
    // (in calm air Western Europe keeps its prevailing-wind westerly runways)
    const westerly = end.hdg >= 180 ? 1.5 : 0
    const score =
      head - 0.35 * cross + 3 * align + westerly + (end.lenM - 2500) / 2000 -
      distanceKm(end.thr, inboundFix) * 0.15
    return { opt: { end, headKt: head, crossKt: cross, allowed, reason } as RunwayOption, score }
  })
  scored.sort((a, b) => Number(b.opt.allowed) - Number(a.opt.allowed) || b.score - a.score)
  if (scored[0]) scored[0].opt.auto = true
  return scored.map((s) => s.opt)
}
