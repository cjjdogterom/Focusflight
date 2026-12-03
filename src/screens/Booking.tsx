import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { IconPlane, IconBack, IconCheck } from '../components/icons'
import PlaneSprite from '../components/PlaneSprite'
import { INTENTS, formatMinutes } from '../lib/flight'
import { fetchDepartures, type Departure, type DeparturesResult } from '../lib/departures'
import {
  EU_DESTINATIONS,
  euDestination,
  typicalFlightMinutes,
  type EuDestination,
} from '../lib/flightplan'

export default function Booking() {
  const startBoarding = useStore((s) => s.startBoarding)
  const booking = useStore((s) => s.booking)
  const update = useStore((s) => s.updateBooking)
  const setScreen = useStore((s) => s.setScreen)

  const [pickingDest, setPickingDest] = useState(false)
  const [targetMin, setTargetMin] = useState(45)

  const flights = useStore((s) => s.flights)
  // airports you have already visited (departed or landed, completed flights)
  const visited = useMemo(() => {
    const set = new Set<string>()
    for (const f of flights) {
      if (!f.completed) continue
      set.add(f.toIata)
      set.add(f.fromIata)
    }
    return set
  }, [flights])

  // every destination with its real (simulated) flight time
  const dests = useMemo(
    () => EU_DESTINATIONS.map((d) => ({ d, min: typicalFlightMinutes(d.iata) })),
    [],
  )
  const maxMin = useMemo(() => Math.max(...dests.map((x) => x.min)), [dests])

  // destinations whose flight time is closest to the focus time you want
  const suggestions = useMemo(
    () =>
      [...dests]
        .sort((a, b) => Math.abs(a.min - targetMin) - Math.abs(b.min - targetMin))
        .slice(0, 5)
        .sort((a, b) => a.min - b.min),
    [dests, targetMin],
  )

  const dest = booking.destinationIata ? euDestination(booking.destinationIata) : undefined
  const durationMin = dest ? typicalFlightMinutes(dest.iata) : 0

  if (pickingDest) {
    return (
      <DestinationPicker
        visitedSet={visited}
        onBack={() => setPickingDest(false)}
        onPick={(d) => {
          update({ destinationIata: d.iata })
          setPickingDest(false)
        }}
      />
    )
  }

  return (
    <div className="h-full overflow-y-auto no-scrollbar">
      <div className="max-w-lg mx-auto px-5 py-7 flex flex-col gap-6 animate-fade-in stagger">
        <div className="flex items-center gap-3">
          <button onClick={() => setScreen('home')} className="ios-btn" aria-label="Terug">
            <IconBack size={19} />
          </button>
          <h1 className="text-[22px] font-bold tracking-tight">Nieuwe vlucht</h1>
        </div>

        {/* route: Schiphol → bestemming */}
        <div className="card p-5 flex items-center justify-between">
          <div>
            <Endpoint code="AMS" city="Amsterdam" />
            <span className="block text-[10px] text-white/35 mt-1">Schiphol</span>
          </div>
          <div className="flex-1 flex flex-col items-center px-3 text-white/30">
            <span className="text-[11px] font-medium tabular-nums text-white/40">
              {dest ? `${Math.round(dest.gcKm).toLocaleString('nl-NL')} km` : ''}
            </span>
            <div className="w-full flex items-center">
              <span className="h-px flex-1 bg-white/15" />
              <IconPlane size={15} className="mx-1.5" />
              <span className="h-px flex-1 bg-white/15" />
            </div>
          </div>
          <button
            onClick={() => setPickingDest(true)}
            className="text-right active:scale-[0.97] transition-transform"
            aria-label="Bestemming kiezen"
          >
            {dest ? (
              <>
                <Endpoint code={dest.iata} city={dest.city} align="right" />
                <span className="block text-[10px] text-white/35 mt-1">wijzig bestemming</span>
              </>
            ) : (
              <span className="text-white font-semibold text-[15px]">Kies bestemming</span>
            )}
          </button>
        </div>

        {/* real departures from Schiphol — check in and fly a real flight */}
        <DepartureBoard
          onCheckIn={(d) => {
            update({ destinationIata: d.destIata })
            startBoarding({ flightNo: d.flightNo.replace(' ', ''), gate: d.gate ?? undefined })
          }}
        />

        {/* pick by focus duration: slider + matching destinations */}
        <section>
          <p className="avlabel uppercase tracking-[0.12em] mb-2.5">Kies op focusduur</p>
          <div className="card p-5">
            <div className="flex items-baseline justify-between mb-1.5">
              <p className="text-[26px] font-bold tracking-tight tabular-nums leading-none">
                {formatMinutes(targetMin)}
              </p>
              <p className="text-[12px] text-white/45">schuif en kies een bestemming</p>
            </div>
            <input
              type="range"
              min={25}
              max={Math.ceil(maxMin / 5) * 5}
              step={5}
              value={targetMin}
              onChange={(e) => setTargetMin(Number(e.target.value))}
              className="w-full accent-white"
              aria-label="Focusduur"
            />
            <div className="flex gap-2 mt-3 overflow-x-auto no-scrollbar">
              {suggestions.map(({ d, min }) => {
                const active = booking.destinationIata === d.iata
                const been = visited.has(d.iata)
                return (
                  <button
                    key={d.iata}
                    onClick={() => update({ destinationIata: d.iata })}
                    className={`shrink-0 rounded-xl px-3 py-2 text-left transition active:scale-[0.97] ${
                      active ? 'bg-white text-black' : 'card'
                    }`}
                  >
                    <IataBadge iata={d.iata} visited={been} active={active} />
                    <span className="block text-[13px] font-semibold mt-1 max-w-[7rem] truncate">
                      {d.city}
                    </span>
                    <span className={`block text-[11px] ${active ? 'text-black/55' : 'text-white/45'}`}>
                      {formatMinutes(min)}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </section>

        {/* the aircraft and the session length it gives */}
        <div className="card px-6 pt-5 pb-5 grid place-items-center overflow-hidden">
          <PlaneSprite
            className="w-28 h-28 object-contain drop-shadow-[0_12px_16px_rgba(0,0,0,0.5)]"
            style={{ transform: 'rotate(18deg)' }}
          />
          <p className="text-[11px] text-white/35 mt-1">KLM Boeing 737-800</p>
          {dest ? (
            <div className="text-center mt-4">
              <p className="text-[13px] text-white/50">Focussessie = echte vliegtijd</p>
              <p className="text-[34px] font-bold tracking-tight tabular-nums leading-tight">
                ± {formatMinutes(durationMin)}
              </p>
              <p className="text-[11px] text-white/35">
                exacte tijd volgt uit baan en vertrekroute in de briefing
              </p>
            </div>
          ) : (
            <p className="text-[13px] text-white/45 mt-4 text-center">
              Kies een bestemming — de echte vliegtijd wordt je focussessie.
            </p>
          )}
        </div>

        {/* intent */}
        <section>
          <p className="avlabel uppercase tracking-[0.12em] mb-2.5">Doel van de vlucht</p>
          <div className="grid grid-cols-3 gap-2.5">
            {INTENTS.map((i) => (
              <button
                key={i.id}
                onClick={() => update({ intent: i.id })}
                className={`rounded-2xl px-3 py-3.5 text-center transition-all active:scale-[0.97] ${
                  booking.intent === i.id
                    ? 'bg-white text-black'
                    : 'card text-white hover:bg-white/[0.08]'
                }`}
              >
                <span className="block font-semibold text-[15px]">{i.label}</span>
                <span
                  className={`block text-[11px] mt-0.5 ${
                    booking.intent === i.id ? 'text-black/55' : 'text-white/45'
                  }`}
                >
                  {i.blurb}
                </span>
              </button>
            ))}
          </div>
        </section>

        <button className="btn-primary w-full text-[17px]" disabled={!dest} onClick={() => startBoarding()}>
          {dest ? 'Naar de vluchtbriefing' : 'Kies eerst een bestemming'}
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------

// Schiphol board palette, matched against photos of the real screens:
// yellow header + gate blocks, navy type on a pale lavender body, green
// "Nu instappen" / red "Gate gaat dicht" remarks, blue footer bar.
const SB = {
  yellow: '#f2be19',
  navy: '#151a4d',
  body: '#e9ebf4',
  row: '#e3e6f1',
  green: '#1d8a3f',
  red: '#d61f45',
  blue: '#2b62d9',
}

/** live Schiphol departure board: check in on a real flight about to leave */
function DepartureBoard({ onCheckIn }: { onCheckIn: (d: Departure) => void }) {
  const [result, setResult] = useState<DeparturesResult | null>(null)
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    let alive = true
    const load = () => void fetchDepartures().then((r) => alive && setResult(r))
    load()
    const id = window.setInterval(load, 60_000) // board refreshes every minute
    const clock = window.setInterval(() => setNow(new Date()), 1000)
    return () => {
      alive = false
      window.clearInterval(id)
      window.clearInterval(clock)
    }
  }, [])

  if (result?.kind === 'unavailable') return null

  const clock = now.toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const date = now.toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' })

  return (
    <section>
      {result === null && (
        <div className="card px-5 py-4 text-[13px] text-white/45">Vertrekbord laden…</div>
      )}
      {result?.kind === 'not-configured' && (
        <div className="card px-5 py-4">
          <p className="text-[13px] text-white/70 leading-relaxed">
            Vertrekbord nog niet geactiveerd — hiervoor is een gratis API-sleutel van{' '}
            <span className="font-semibold">developer.schiphol.nl</span> nodig.
          </p>
        </div>
      )}
      {result?.kind === 'ok' && (
        <div className="rounded-lg overflow-hidden shadow-[0_10px_30px_rgba(0,0,0,0.45)]">
          {/* yellow title bar, exactly like the physical screens */}
          <div
            className="flex items-center gap-2 px-3.5 py-2"
            style={{ background: SB.yellow, color: SB.navy }}
          >
            <IconPlane size={14} className="shrink-0" />
            <p className="font-bold text-[13px] min-[420px]:text-[14.5px] tracking-tight whitespace-nowrap">
              Flight departures <span className="font-normal opacity-70">|</span> Vertrekken
            </p>
          </div>

          {/* clock strip + column headers on the pale body */}
          <div style={{ background: SB.body, color: SB.navy }}>
            <div className="flex items-baseline justify-between px-3.5 pt-1.5 pb-0.5">
              <span className="text-[13px] font-semibold tabular-nums">{clock}</span>
              <span className="text-[12.5px] italic">{date}</span>
            </div>
            <div
              className="flex items-center gap-2 px-3.5 pb-1 text-[10px] font-semibold"
              style={{ color: `${SB.navy}b3` }}
            >
              <span className="w-10 shrink-0">Tijd</span>
              <span className="flex-1">Bestemming</span>
              <span className="w-14 shrink-0 hidden min-[420px]:block">Vlucht</span>
              <span className="w-[92px] min-[420px]:w-[104px] shrink-0">Opmerkingen</span>
              <span className="w-9 shrink-0 text-right">Gate</span>
            </div>

            {result.departures.length === 0 && (
              <p className="px-3.5 py-5 text-[13px]" style={{ color: `${SB.navy}99` }}>
                Geen vertrekkende vluchten van de grote maatschappijen in de komende uren.
              </p>
            )}

            {result.departures.slice(0, 7).map((d, i) => (
              <button
                key={d.flightNo}
                onClick={() => onCheckIn(d)}
                className="w-full flex items-center gap-2 px-3.5 py-[7px] text-left transition active:brightness-95"
                style={{ background: i % 2 ? SB.row : SB.body, color: SB.navy }}
                aria-label={`Check in op ${d.flightNo} naar ${d.destCity}`}
              >
                <span className="w-10 shrink-0 text-[13px] font-bold tabular-nums">
                  {d.schedTime}
                </span>
                <span className="flex-1 min-w-0 text-[13px] font-semibold truncate">
                  {d.destCity}
                  {d.demo && <span className="ml-1.5 text-[9px] font-bold opacity-40">DEMO</span>}
                </span>
                <span className="w-14 shrink-0 text-[12.5px] tabular-nums hidden min-[420px]:block">
                  {d.flightNo}
                </span>
                <span
                  className="w-[92px] min-[420px]:w-[104px] shrink-0 text-[11px] min-[420px]:text-[11.5px] truncate"
                  style={{
                    color: d.tone === 'green' ? SB.green : d.tone === 'red' ? SB.red : SB.navy,
                  }}
                >
                  {d.status ?? ''}
                </span>
                <span className="w-9 shrink-0 flex justify-end">
                  {d.gate && (
                    <span
                      className="text-[11px] font-bold px-1 py-[1px] rounded-[2px] tabular-nums"
                      style={{ background: SB.yellow, color: SB.navy }}
                    >
                      {d.gate}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>

          {/* blue footer band with the airport welcome line */}
          <div style={{ background: SB.blue }} className="px-3.5 py-1.5 flex items-center justify-between">
            <span className="text-[10.5px] text-white/85">Welcome to Amsterdam Airport</span>
            <span className="text-[13px] font-bold italic text-white tracking-tight">Schiphol</span>
          </div>
        </div>
      )}
      {result?.kind === 'ok' && (
        <p className="text-[11px] text-white/35 mt-2 px-1">
          Tik op een vlucht om in te checken — jouw focussessie wordt die echte vlucht, met
          hetzelfde vluchtnummer, dezelfde gate en de echte vluchtduur.
        </p>
      )}
    </section>
  )
}

function DestinationPicker({
  visitedSet,
  onPick,
  onBack,
}: {
  visitedSet: Set<string>
  onPick: (d: EuDestination) => void
  onBack: () => void
}) {
  const [q, setQ] = useState('')

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return EU_DESTINATIONS.filter(
      (d) =>
        !needle ||
        d.iata.toLowerCase().startsWith(needle) ||
        d.city.toLowerCase().includes(needle) ||
        d.name.toLowerCase().includes(needle) ||
        d.airport.country.toLowerCase().includes(needle),
    ).map((d) => ({ d, min: typicalFlightMinutes(d.iata) }))
  }, [q])

  return (
    <div className="h-full overflow-y-auto no-scrollbar">
      <div className="max-w-lg mx-auto px-5 py-7 animate-fade-in">
        <div className="flex items-center gap-3 mb-4">
          <button onClick={onBack} className="ios-btn" aria-label="Terug">
            <IconBack size={19} />
          </button>
          <h1 className="text-[22px] font-bold tracking-tight">Waarheen?</h1>
        </div>
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Zoek op stad, land of code…"
          className="w-full rounded-2xl bg-white/[0.07] border border-white/10 px-4 py-3.5 outline-none focus:border-white/30 placeholder:text-white/30 mb-2 text-[15px]"
        />
        <p className="text-[11px] text-white/35 mb-3 px-1">
          Vanaf Schiphol naar {EU_DESTINATIONS.length} grote Europese luchthavens — elk met de
          echte vertrekroute, luchtwegen en baan.
        </p>
        <div className="card overflow-hidden divide-y divide-white/[0.06]">
          {rows.map(({ d, min }) => (
            <button
              key={d.iata}
              onClick={() => onPick(d)}
              className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-white/[0.06] active:bg-white/[0.1] transition"
            >
              <IataBadge iata={d.iata} visited={visitedSet.has(d.iata)} className="min-w-[52px] justify-center" />
              <span className="flex-1 min-w-0">
                <span className="block truncate font-semibold text-[14px]">{d.city}</span>
                <span className="block truncate text-[12px] text-white/45">
                  {d.name} · {d.airport.country} · {Math.round(d.gcKm).toLocaleString('nl-NL')} km
                </span>
              </span>
              <span className="text-[14px] font-semibold tabular-nums text-white/85">
                {formatMinutes(min)}
              </span>
            </button>
          ))}
          {rows.length === 0 && (
            <p className="px-4 py-8 text-center text-white/40 text-sm">Geen luchthaven gevonden.</p>
          )}
        </div>
      </div>
    </div>
  )
}

function Endpoint({ code, city, align = 'left' }: { code: string; city: string; align?: 'left' | 'right' }) {
  return (
    <div className={align === 'right' ? 'text-right' : ''}>
      <p className="text-[26px] font-bold tracking-tight leading-none tabular-nums">{code}</p>
      <p className="text-[12px] text-white/50 truncate max-w-[8rem] mt-1">{city}</p>
    </div>
  )
}


/** yellow IATA badge; orange outline + check once you have been there */
export function IataBadge({
  iata,
  visited,
  active = false,
  className = '',
}: {
  iata: string
  visited: boolean
  active?: boolean
  className?: string
}) {
  if (visited && !active) {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md border-[1.5px] border-orange-400 text-orange-300 font-bold text-[11px] px-1.5 py-0.5 ${className}`}
      >
        <IconCheck size={10} />
        {iata}
      </span>
    )
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md font-bold text-[11px] px-1.5 py-0.5 ${
        active ? 'bg-black text-white' : 'bg-[#ffc800] text-[#0b0d10]'
      } ${className}`}
    >
      <IconPlane size={10} />
      {iata}
    </span>
  )
}