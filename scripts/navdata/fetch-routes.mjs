#!/usr/bin/env node
// One-off fetch of real IFR routes EHAM -> the large European airports the app
// offers, from RouteFinder (rfinder.asalink.net/free, current AIRAC cycle).
// Stores fixes WITH airway names in scripts/navdata/routes-raw.json:
//   { "LHR": { route: "EHAM SID IDRID M40 SABER STAR EGLL",
//              fixes: [[lon, lat, ident, airwayToThisFix], ...] } }
// Resumable (skips destinations already stored), deliberately slow (one query
// every 8 s, a few dozen in total) — run it once, the result is committed.
//
//   node scripts/navdata/fetch-routes.mjs

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '../..')
const OUT = join(HERE, 'routes-raw.json')
const BASE = 'https://rfinder.asalink.net/free/'
const UA = 'private flight-sim hobby project (personal use)'
const DELAY_MS = 8000

const DEST = JSON.parse(readFileSync(join(HERE, 'destinations.json'), 'utf8'))
const airports = JSON.parse(readFileSync(join(ROOT, 'src/data/airports.json'), 'utf8'))
const byIata = new Map(airports.map((r) => [r[0], r]))
const out = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function parseDMS(str) {
  const m = str.match(/([NS])(\d+)[^\d](\d+)'([\d.]+)"\s+([EW])(\d+)[^\d](\d+)'([\d.]+)"/)
  if (!m) return null
  const lat = (Number(m[2]) + Number(m[3]) / 60 + Number(m[4]) / 3600) * (m[1] === 'S' ? -1 : 1)
  const lon = (Number(m[6]) + Number(m[7]) / 60 + Number(m[8]) / 3600) * (m[5] === 'W' ? -1 : 1)
  return [Number(lon.toFixed(5)), Number(lat.toFixed(5))]
}
function distKm(lat1, lon1, lat2, lon2) {
  const toR = (d) => (d * Math.PI) / 180
  const s =
    Math.sin(toR(lat2 - lat1) / 2) ** 2 +
    Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(toR(lon2 - lon1) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(s))
}

let cookie = ''
let formKey = ''
let dbid = ''
async function session() {
  const res = await fetch(BASE, { headers: { 'User-Agent': UA } })
  const sc = res.headers.get('set-cookie')
  if (sc) cookie = sc.split(';')[0]
  const html = await res.text()
  formKey = (html.match(/name=k value=(\d+)/) || [])[1] || ''
  dbid = (html.match(/<option value='(\d+)'/) || [])[1] || ''
  if (!formKey || !dbid) throw new Error('form layout changed')
}

async function fetchRoute(depIcao, arrIcao, dep, arr) {
  const body = new URLSearchParams({
    id1: depIcao, ic1: '', id2: arrIcao, ic2: '',
    minalt: 'FL330', maxalt: 'FL330', lvl: 'B', dbid,
    usesid: 'Y', usestar: 'Y', easet: 'Y', rnav: 'Y', nats: 'R', k: formKey,
  })
  const res = await fetch(BASE + 'autoroute_rtx.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie, 'User-Agent': UA },
    body: body.toString(),
  })
  const html = await res.text()
  const pre = html.match(/<pre>([\s\S]*?)<\/pre>/)
  if (!pre) return null
  const rows = []
  for (const line of pre[1].replace(/&deg;/g, '°').split('\n')) {
    const c = parseDMS(line)
    if (c) rows.push([c[0], c[1], line.trim().split(/\s+/)[0]])
  }
  if (rows.length < 3) return null
  // the service can answer with a stale result for another pair — verify
  const first = rows[0]
  const last = rows[rows.length - 1]
  if (first[2] !== depIcao || last[2] !== arrIcao) return null
  if (distKm(first[1], first[0], dep[5], dep[6]) > 40) return null
  if (distKm(last[1], last[0], arr[5], arr[6]) > 40) return null
  // airway used to reach each fix: "... IDRID (50.3nm) -M40-> NOGRO (62.5nm) ..."
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&gt;/g, '>')
  const via = {}
  for (const m of text.matchAll(/-([A-Z0-9]+)->\s*([A-Z0-9]+)\s*\(/g)) via[m[2]] = m[1]
  const routeStr = (text.match(new RegExp(`${depIcao} SID [A-Z0-9 ]+ STAR ${arrIcao}`)) || [''])[0]
  const fixes = rows.slice(1, -1).map((r) => [r[0], r[1], r[2], via[r[2]] ?? 'DCT'])
  return { route: routeStr, fixes, airac: dbid }
}

const ams = byIata.get('AMS')
const todo = DEST.map((d) => d.iata).filter((i) => !out[i])
console.log(`${todo.length} routes to fetch`)
await session()
for (const iata of todo) {
  const arr = byIata.get(iata)
  try {
    const r = await fetchRoute('EHAM', arr[1], ams, arr)
    if (r) {
      out[iata] = r
      writeFileSync(OUT, JSON.stringify(out, null, 1))
      console.log(`${iata}: ${r.route} (${r.fixes.length} fixes)`)
    } else {
      console.log(`${iata}: no valid route`)
    }
  } catch (e) {
    console.log(`${iata}: error ${e.message}`)
    await sleep(10000)
    await session().catch(() => {})
  }
  await sleep(DELAY_MS)
}
console.log(`done: ${Object.keys(out).length}/${DEST.length} stored`)
