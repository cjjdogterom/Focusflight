// Vercel serverless proxy for the latest METAR of one airport, from the free
// aviationweather.gov data API (no key; it sends no CORS headers, hence the
// proxy). Used for the live wind that decides the runway in use.
//
//   GET /api/metar?id=EHAM

export default async function handler(req, res) {
  const id = String(req.query.id || '').toUpperCase()
  if (!/^[A-Z]{4}$/.test(id)) {
    res.status(400).json({ error: 'id must be a 4-letter ICAO code' })
    return
  }
  try {
    const r = await fetch(`https://aviationweather.gov/api/data/metar?ids=${id}&format=json`, {
      headers: { Accept: 'application/json' },
    })
    if (!r.ok) {
      res.status(502).json({ error: `upstream ${r.status}` })
      return
    }
    const data = await r.json()
    // observations are issued every 30 minutes — cache briefly at the edge
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600')
    res.status(200).json(data)
  } catch (e) {
    res.status(502).json({ error: 'metar unavailable' })
  }
}
