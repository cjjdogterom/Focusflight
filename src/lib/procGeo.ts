// Geometry primitives for instrument procedures: offsets along a course,
// constant-radius turns onto a fix (DF/CF after a fly-over or an altitude
// leg) and published radius-to-fix arcs (RF legs). Flat-earth maths in a
// local kilometre frame — exact enough at terminal-area scales.

import type { LngLat } from './geo'

// same sphere as lib/geo (bearing / distanceKm), so offsets, bearings and
// distances agree to the metre — a runway roll stays on its centreline
const R_M = 6371008.8
const M_PER_DEG_LAT = (R_M * Math.PI) / 180
const mPerDegLon = (lat: number) => Math.max(1e-6, M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180))
const wrapLon = (lon: number) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon)

/** great-circle destination point: `distM` from `p` on the initial course */
export function offsetM(p: LngLat, headingDeg: number, distM: number): LngLat {
  const brg = (headingDeg * Math.PI) / 180
  const lat1 = (p[1] * Math.PI) / 180
  const lon1 = (p[0] * Math.PI) / 180
  const dr = distM / R_M
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(dr) + Math.cos(lat1) * Math.sin(dr) * Math.cos(brg))
  const lon2 =
    lon1 +
    Math.atan2(Math.sin(brg) * Math.sin(dr) * Math.cos(lat1), Math.cos(dr) - Math.sin(lat1) * Math.sin(lat2))
  return [wrapLon((lon2 * 180) / Math.PI), (lat2 * 180) / Math.PI]
}

export function angDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

/** local km frame centred on `o` */
function toLocal(o: LngLat, p: LngLat): [number, number] {
  let dLon = p[0] - o[0]
  if (dLon > 180) dLon -= 360
  if (dLon < -180) dLon += 360
  return [(dLon * mPerDegLon(o[1])) / 1000, ((p[1] - o[1]) * M_PER_DEG_LAT) / 1000]
}
function fromLocal(o: LngLat, x: number, y: number): LngLat {
  return [wrapLon(o[0] + (x * 1000) / mPerDegLon(o[1])), o[1] + (y * 1000) / M_PER_DEG_LAT]
}

/**
 * Turn-then-straight join, the way an aircraft flies "direct to": bank into a
 * constant-radius arc until the nose points at the target, roll out, fly
 * straight. Returns the arc samples only (the straight leg to `to` is
 * implicit). `turn` forces the published turn direction; without it the
 * shorter way round is taken. Empty = the target lies inside the turn circle.
 */
export function turnJoin(
  from: LngLat,
  fromDirDeg: number,
  to: LngLat,
  radiusKm: number,
  turn?: 'L' | 'R' | null,
): LngLat[] {
  const [tx, ty] = toLocal(from, to)
  const h = (fromDirDeg * Math.PI) / 180
  const ux = Math.sin(h)
  const uy = Math.cos(h)
  // +1 = left (counter-clockwise), -1 = right
  const pref = ux * ty - uy * tx >= 0 ? 1 : -1
  // a published turn direction only matters for a real turn: a fix almost
  // dead ahead is simply flown to, never orbited "the long way round"
  const off = Math.abs(Math.atan2(ux * ty - uy * tx, ux * tx + uy * ty))
  const forced = off > (25 * Math.PI) / 180 ? turn : null
  const sides = forced === 'L' ? [1, -1] : forced === 'R' ? [-1, 1] : [pref, -pref]

  for (const side of sides) {
    const cx = -uy * side * radiusKm
    const cy = ux * side * radiusKm
    const dx = tx - cx
    const dy = ty - cy
    const d = Math.hypot(dx, dy)
    if (d <= radiusKm * 1.02) continue
    const beta = Math.atan2(dy, dx)
    const gamma = Math.acos(radiusKm / d)
    for (const cand of [beta + gamma, beta - gamma]) {
      const qx = cx + radiusKm * Math.cos(cand)
      const qy = cy + radiusKm * Math.sin(cand)
      const tanX = side === 1 ? -Math.sin(cand) : Math.sin(cand)
      const tanY = side === 1 ? Math.cos(cand) : -Math.cos(cand)
      const gx = tx - qx
      const gy = ty - qy
      const gl = Math.hypot(gx, gy)
      if (gl < 1e-6 || (tanX * gx + tanY * gy) / gl < 0.999) continue
      const theta0 = Math.atan2(-cy, -cx)
      let sweep = side === 1 ? cand - theta0 : theta0 - cand
      sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
      if (sweep < 0.01) return []
      const steps = Math.max(2, Math.ceil((sweep * 180) / Math.PI / 5))
      const pts: LngLat[] = []
      for (let k = 1; k <= steps; k++) {
        const th = theta0 + (side * (sweep * k)) / steps
        pts.push(fromLocal(from, cx + radiusKm * Math.cos(th), cy + radiusKm * Math.sin(th)))
      }
      return pts
    }
  }
  return []
}

/** published RF leg: arc from `a` to `b` around `centre`, turning L or R.
 *  Returns the samples after `a` up to and including `b`. */
export function rfArc(a: LngLat, b: LngLat, centre: LngLat, turn: 'L' | 'R'): LngLat[] {
  const [ax, ay] = toLocal(centre, a)
  const [bx, by] = toLocal(centre, b)
  const ra = Math.hypot(ax, ay)
  const rb = Math.hypot(bx, by)
  const tha = Math.atan2(ay, ax)
  const thb = Math.atan2(by, bx)
  let sweep = turn === 'L' ? thb - tha : tha - thb
  sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const steps = Math.max(2, Math.ceil((sweep * 180) / Math.PI / 5))
  const pts: LngLat[] = []
  for (let k = 1; k < steps; k++) {
    const f = k / steps
    const th = tha + (turn === 'L' ? 1 : -1) * sweep * f
    const r = ra + (rb - ra) * f
    pts.push(fromLocal(centre, r * Math.cos(th), r * Math.sin(th)))
  }
  pts.push(b)
  return pts
}
