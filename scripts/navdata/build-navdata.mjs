#!/usr/bin/env node
// Build the app's navigation data from the sources in this folder:
//   eham-sids.txt + eham-waypoints.json  (AIP Netherlands, EHAM AD 2.22)
//   routes-raw.json                      (fetch-routes.mjs)
//   cache/runways.csv + cache/airports.csv (OurAirports, public domain:
//     https://davidmegginson.github.io/ourairports-data/)
// Output: src/data/ehamSids.json, src/data/euRunways.json, src/data/euRoutes.json
//
//   node scripts/navdata/build-navdata.mjs

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '../..')
const DATA = join(ROOT, 'src/data')
const D2R = Math.PI / 180

function bearing(a, b) {
  const la1 = a[1] * D2R
  const la2 = b[1] * D2R
  const dl = (b[0] - a[0]) * D2R
  const y = Math.sin(dl) * Math.cos(la2)
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dl)
  return ((Math.atan2(y, x) / D2R) + 360) % 360
}
function distKm(a, b) {
  const s =
    Math.sin(((b[1] - a[1]) * D2R) / 2) ** 2 +
    Math.cos(a[1] * D2R) * Math.cos(b[1] * D2R) * Math.sin(((b[0] - a[0]) * D2R) / 2) ** 2
  return 2 * 6371.0088 * Math.asin(Math.sqrt(s))
}
const angDiff = (a, b) => {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

// ---------------------------------------------------------------- SIDs
const wpRaw = JSON.parse(readFileSync(join(HERE, 'eham-waypoints.json'), 'utf8'))
const wp = Object.fromEntries(Object.entries(wpRaw).map(([k, v]) => [k, v.lonlat]))
const sids = []
let warnings = 0
for (const line of readFileSync(join(HERE, 'eham-sids.txt'), 'utf8').split('\n')) {
  if (!line || line.startsWith('#')) continue
  const [id, rwyRaw, legStr] = line.split('|')
  const night = rwyRaw.endsWith('*')
  const rwy = rwyRaw.replace('*', '')
  let prev = null
  const legs = legStr.split(';').map((s) => {
    const [pd, w, fo, crs, turn, alt, spd] = s.split(',')
    const leg = { t: pd.slice(0, 2) }
    const rf = pd.match(/^RF(\w+)\/([\d.]+)/)
    if (rf) {
      leg.rc = rf[1]
      leg.rr = Number(rf[2])
    }
    if (w !== '-') leg.w = w
    if (fo === 'Y') leg.fo = 1
    if (crs) leg.c = Number(crs)
    if (turn) leg.d = turn
    if (alt) leg.a = alt
    if (spd) leg.s = spd
    // sanity: the published true course of a TF leg must match the geometry
    if (leg.t === 'TF' && prev && leg.c != null) {
      const b = bearing(wp[prev], wp[leg.w])
      if (angDiff(b, leg.c) > 1.2) {
        warnings++
        console.warn(`  ! ${id}: TF ${prev}->${leg.w} published ${leg.c} vs computed ${b.toFixed(1)}`)
      }
    }
    if (leg.rc) {
      const r1 = distKm(wp[leg.rc], wp[leg.w]) / 1.852
      if (Math.abs(r1 - leg.rr) > 0.03) {
        warnings++
        console.warn(`  ! ${id}: RF radius ${leg.rr} vs computed ${r1.toFixed(3)}`)
      }
    }
    if (leg.w) prev = leg.w
    return leg
  })
  sids.push({ id, name: id.replace(/(\d\w)$/, ' $1'), rwy, ...(night ? { night: 1 } : {}), legs })
}
const used = new Set()
for (const s of sids) for (const l of s.legs) {
  if (l.w) used.add(l.w)
  if (l.rc) used.add(l.rc)
}
const wpOut = {}
for (const k of [...used].sort()) wpOut[k] = wp[k]
writeFileSync(
  join(DATA, 'ehamSids.json'),
  JSON.stringify({ source: 'AIP Netherlands EHAM AD 2.22 — AIRAC AMDT 12/2026 (26 NOV 2026)', wp: wpOut, sids }),
)
console.log(`SIDs: ${sids.length} procedures, ${Object.keys(wpOut).length} waypoints, ${warnings} course warnings`)

// ---------------------------------------------------------------- runways
function parseCsv(text) {
  const rows = []
  let row = []
  let cur = ''
  let q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') q = false
      else cur += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cur); cur = '' }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = '' }
    else if (ch !== '\r') cur += ch
  }
  if (cur || row.length) { row.push(cur); rows.push(row) }
  const head = rows.shift()
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])))
}

const DEST = JSON.parse(readFileSync(join(HERE, 'destinations.json'), 'utf8'))
const airports = JSON.parse(readFileSync(join(ROOT, 'src/data/airports.json'), 'utf8'))
const byIata = new Map(airports.map((r) => [r[0], r]))
const wanted = new Map([['EHAM', 'AMS'], ...DEST.map((d) => [byIata.get(d.iata)[1], d.iata])])

const cacheR = join(HERE, 'cache/runways.csv')
const cacheA = join(HERE, 'cache/airports.csv')
if (existsSync(cacheR) && existsSync(cacheA)) {
  const elev = {}
  for (const a of parseCsv(readFileSync(cacheA, 'utf8'))) {
    if (wanted.has(a.ident)) elev[a.ident] = Number(a.elevation_ft) || 0
  }
  const out = {}
  for (const r of parseCsv(readFileSync(cacheR, 'utf8'))) {
    const iata = wanted.get(r.airport_ident)
    if (!iata || r.closed === '1') continue
    const lenM = Math.round(Number(r.length_ft) * 0.3048)
    if (!(lenM >= 1800)) continue
    if (!/^(ASP|CON|BIT|PEM|ASPH|Asphalt|Concrete|CONC)/i.test(r.surface || 'ASP')) continue
    const le = [Number(r.le_longitude_deg), Number(r.le_latitude_deg)]
    const he = [Number(r.he_longitude_deg), Number(r.he_latitude_deg)]
    if (!le[0] || !he[0]) continue
    const span = distKm(le, he) * 1000
    if (Math.abs(span - lenM) / lenM > 0.2) continue // inconsistent survey
    const end = (id, p, el, disp) => ({
      id,
      lon: Number(p[0].toFixed(6)),
      lat: Number(p[1].toFixed(6)),
      elevFt: el === '' || el == null ? elev[r.airport_ident] : Number(el),
      dispM: Math.round((Number(disp) || 0) * 0.3048),
    })
    const a = end(r.le_ident, le, r.le_elevation_ft, r.le_displaced_threshold_ft)
    const b = end(r.he_ident, he, r.he_elevation_ft, r.he_displaced_threshold_ft)
    out[iata] ??= { icao: r.airport_ident, elevFt: elev[r.airport_ident] ?? 0, runways: [] }
    out[iata].runways.push({ lenM: Math.round(span), widM: Math.round(Number(r.width_ft) * 0.3048) || 45, ends: [a, b] })
  }
  const missing = [...wanted.values()].filter((i) => !out[i])
  writeFileSync(join(DATA, 'euRunways.json'), JSON.stringify(out))
  console.log(
    `Runways: ${Object.keys(out).length} airports, ${Object.values(out).reduce((s, a) => s + a.runways.length, 0)} runways` +
      (missing.length ? ` — MISSING: ${missing.join(' ')}` : ''),
  )
} else {
  console.log('Runways: cache/*.csv not present — keeping existing src/data/euRunways.json')
}

// ---------------------------------------------------------------- routes
const rawPath = join(HERE, 'routes-raw.json')
if (existsSync(rawPath)) {
  const raw = JSON.parse(readFileSync(rawPath, 'utf8'))
  // every fix that any SID passes — the route's first fix must be one of them
  const sidFixes = new Set()
  for (const s of sids) for (const l of s.legs) if (l.w && /^[A-Z]{3,5}$/.test(l.w)) sidFixes.add(l.w)
  const out = {}
  for (const d of DEST) {
    const r = raw[d.iata]
    if (!r) {
      console.warn(`  ! no route for ${d.iata}`)
      continue
    }
    const a = byIata.get(d.iata)
    const exit = r.fixes[0]?.[2]
    if (!sidFixes.has(exit)) console.warn(`  ! ${d.iata}: first fix ${exit} is not on any EHAM SID`)
    // the router sometimes doubles back along an airway to reach a legal
    // connection — no crew flies that; drop fixes that reverse the course
    const fixes = r.fixes.map((f) => [f[0], f[1], f[2], f[3]])
    for (let changed = true; changed; ) {
      changed = false
      for (let i = 1; i < fixes.length - 1; i++) {
        const turn = angDiff(bearing(fixes[i - 1], fixes[i]), bearing(fixes[i], fixes[i + 1]))
        if (turn > 100) {
          console.log(`  - ${d.iata}: dropped ${fixes[i][2]} (${Math.round(turn)}° reversal)`)
          fixes.splice(i, 1)
          fixes[i][3] = 'DCT'
          changed = true
          break
        }
      }
    }
    // sanity: a real route is never much longer than the great circle
    const dep = byIata.get('AMS')
    let km = distKm([dep[6], dep[5]], fixes[0]) + distKm(fixes[fixes.length - 1], [a[6], a[5]])
    for (let i = 1; i < fixes.length; i++) km += distKm(fixes[i - 1], fixes[i])
    const gc = distKm([dep[6], dep[5]], [a[6], a[5]])
    if (km > gc * 1.3 + 40) {
      console.warn(`  ! ${d.iata}: route ${Math.round(km)} km vs great circle ${Math.round(gc)} km — rejected`)
      continue
    }
    out[d.iata] = { icao: a[1], city: d.city, name: d.name, exit, fixes }
  }
  writeFileSync(join(DATA, 'euRoutes.json'), JSON.stringify(out))
  console.log(`Routes: ${Object.keys(out).length}/${DEST.length} destinations`)
}
