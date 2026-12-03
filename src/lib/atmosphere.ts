// International Standard Atmosphere + airspeed conversions. Everything in SI
// (metres, m/s, kelvin, pascal) with unit constants for the aviation units.

export const KT = 0.514444 // m/s per knot
export const FT = 0.3048 // metres per foot
export const NM = 1852 // metres per nautical mile
export const FPM = FT / 60 // m/s per ft/min

const G = 9.80665
const R = 287.05287
const T0 = 288.15
const P0 = 101325
const LAPSE = 0.0065
const A0 = 340.294 // speed of sound at sea level, m/s
const TROPO = 11000

/** ISA pressure (Pa) and speed of sound (m/s) at a geopotential altitude */
export function isa(hM: number): { p: number; a: number; T: number } {
  const h = Math.max(-500, hM)
  if (h <= TROPO) {
    const T = T0 - LAPSE * h
    return { T, p: P0 * Math.pow(T / T0, G / (LAPSE * R)), a: Math.sqrt(1.4 * R * T) }
  }
  const T = T0 - LAPSE * TROPO
  const p11 = P0 * Math.pow(T / T0, G / (LAPSE * R))
  return { T, p: p11 * Math.exp((-G * (h - TROPO)) / (R * T)), a: Math.sqrt(1.4 * R * T) }
}

/** Mach number for a calibrated airspeed (m/s) at altitude — compressible */
export function casToMach(casMs: number, hM: number): number {
  const { p } = isa(hM)
  const qc = P0 * (Math.pow(1 + 0.2 * (casMs / A0) ** 2, 3.5) - 1)
  return Math.sqrt(5 * (Math.pow(qc / p + 1, 2 / 7) - 1))
}

export function casToTas(casMs: number, hM: number): number {
  return casToMach(casMs, hM) * isa(hM).a
}

export function machToTas(mach: number, hM: number): number {
  return mach * isa(hM).a
}

export function tasToMach(tasMs: number, hM: number): number {
  return tasMs / isa(hM).a
}

export function tasToCas(tasMs: number, hM: number): number {
  const { p, a } = isa(hM)
  const m = tasMs / a
  const qc = p * (Math.pow(1 + 0.2 * m * m, 3.5) - 1)
  return A0 * Math.sqrt(5 * (Math.pow(qc / P0 + 1, 2 / 7) - 1))
}
