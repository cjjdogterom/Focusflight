// Live surface wind for runway selection. Schiphol uses the real METAR when
// the app runs on Vercel (api/metar.js proxies aviationweather.gov, which has
// no CORS headers); everywhere else, and for destinations, the Open-Meteo
// forecast model (free, CORS-enabled, no key). Failing both: calm.

export interface Wind {
  /** direction the wind blows FROM, degrees true; null = variable / calm */
  dirDeg: number | null
  speedKt: number
  gustKt: number
  source: 'metar' | 'model' | 'calm'
  /** raw METAR text when the source is a METAR */
  raw?: string
  atMs: number
}

export const CALM: Wind = { dirDeg: null, speedKt: 0, gustKt: 0, source: 'calm', atMs: 0 }

const TTL_MS = 10 * 60_000
const cache = new Map<string, { w: Wind; at: number }>()

async function getJSON(url: string, timeoutMs: number): Promise<unknown> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!(res.headers.get('content-type') ?? '').includes('json')) throw new Error('not json')
    return await res.json()
  } finally {
    clearTimeout(t)
  }
}

interface MetarRow {
  rawOb?: string
  wdir?: number | string
  wspd?: number
  wgst?: number
}

async function metarWind(icao: string): Promise<Wind | null> {
  try {
    const rows = (await getJSON(`/api/metar?id=${icao}`, 5000)) as MetarRow[]
    const m = Array.isArray(rows) ? rows[0] : null
    if (!m || typeof m.wspd !== 'number') return null
    const dir = typeof m.wdir === 'number' ? m.wdir : null // "VRB" = variable
    return {
      dirDeg: m.wspd < 1 ? null : dir,
      speedKt: m.wspd,
      gustKt: m.wgst ?? m.wspd,
      source: 'metar',
      raw: m.rawOb,
      atMs: Date.now(),
    }
  } catch {
    return null
  }
}

interface OpenMeteo {
  current?: { wind_speed_10m?: number; wind_direction_10m?: number; wind_gusts_10m?: number }
  hourly?: { wind_speed_10m?: number[]; wind_direction_10m?: number[]; wind_gusts_10m?: number[] }
}

async function modelWind(lat: number, lon: number, hoursAhead: number): Promise<Wind | null> {
  try {
    const vars = 'wind_speed_10m,wind_direction_10m,wind_gusts_10m'
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
      `&current=${vars}&hourly=${vars}&forecast_hours=8&wind_speed_unit=kn`
    const d = (await getJSON(url, 6000)) as OpenMeteo
    const i = Math.max(0, Math.min(7, Math.round(hoursAhead)))
    const h = d.hourly
    const speed = (i > 0 ? h?.wind_speed_10m?.[i] : undefined) ?? d.current?.wind_speed_10m
    const dir = (i > 0 ? h?.wind_direction_10m?.[i] : undefined) ?? d.current?.wind_direction_10m
    const gust = (i > 0 ? h?.wind_gusts_10m?.[i] : undefined) ?? d.current?.wind_gusts_10m
    if (typeof speed !== 'number' || typeof dir !== 'number') return null
    return {
      dirDeg: speed < 1 ? null : Math.round(dir / 10) * 10,
      speedKt: Math.round(speed),
      gustKt: Math.round(gust ?? speed),
      source: 'model',
      atMs: Date.now(),
    }
  } catch {
    return null
  }
}

/**
 * Surface wind at an airport. `hoursAhead` picks the forecast hour (use the
 * expected arrival time for the destination); `preferMetar` tries the real
 * observation first.
 */
export async function fetchWind(
  key: string,
  icao: string,
  lat: number,
  lon: number,
  opts: { hoursAhead?: number; preferMetar?: boolean } = {},
): Promise<Wind> {
  const hours = opts.hoursAhead ?? 0
  const ck = `${key}:${Math.round(hours)}`
  const hit = cache.get(ck)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.w
  let w: Wind | null = null
  if (opts.preferMetar && hours < 0.75) w = await metarWind(icao)
  if (!w) w = await modelWind(lat, lon, hours)
  if (!w) return hit?.w ?? CALM
  cache.set(ck, { w, at: Date.now() })
  return w
}

/** "240° / 12 kt" style label; gusts only when they matter */
export function windLabel(w: Wind): string {
  if (w.source === 'calm') return 'windstil (geen data)'
  if (w.dirDeg == null || w.speedKt < 1) return w.speedKt < 1 ? 'windstil' : `variabel ${w.speedKt} kt`
  const g = w.gustKt - w.speedKt >= 8 ? `, vlagen ${w.gustKt}` : ''
  return `${String(w.dirDeg).padStart(3, '0')}° / ${w.speedKt} kt${g}`
}
