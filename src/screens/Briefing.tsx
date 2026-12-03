import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import FlightCanvas from '../components/FlightCanvas'
import { IconBack, IconLayers } from '../components/icons'
import { STANDARD } from '../data/aircraft'
import { LIVERIES } from '../data/liveries'
import { euDestination, planFlight, typicalFlightMinutes } from '../lib/flightplan'
import { buildProfile738 } from '../lib/perf'
import { CALM, fetchWind, windLabel, type Wind } from '../lib/wind'
import { isNightAms, type RunwayOption } from '../lib/runwayChoice'
import { SID_SOURCE } from '../lib/navdata'
import { formatMinutes } from '../lib/flight'

// the names everyone at Schiphol uses for the runways
const AMS_RUNWAY_NAMES: Record<string, string> = {
  '18R': 'Polderbaan', '36L': 'Polderbaan',
  '06': 'Kaagbaan', '24': 'Kaagbaan',
  '09': 'Buitenveldertbaan', '27': 'Buitenveldertbaan',
  '18L': 'Aalsmeerbaan', '36R': 'Aalsmeerbaan',
  '18C': 'Zwanenburgbaan', '36C': 'Zwanenburgbaan',
  '04': 'Oostbaan', '22': 'Oostbaan',
}

type MapView = 'departure' | 'route' | 'arrival'

function windParts(o: RunwayOption): string {
  const head = Math.round(o.headKt)
  const cross = Math.round(o.crossKt)
  if (head === 0 && cross === 0) return 'windstil'
  const a = head >= 0 ? `tegenwind ${head}` : `rugwind ${-head}`
  return cross ? `${a} · zijwind ${cross} kt` : `${a} kt`
}

export default function Briefing() {
  const booking = useStore((s) => s.booking)
  const boarding = useStore((s) => s.boarding)
  const update = useStore((s) => s.updateBooking)
  const setPlanned = useStore((s) => s.setPlanned)
  const setScreen = useStore((s) => s.setScreen)
  const mapStyle = useStore((s) => s.mapStyle)
  const setMapStyle = useStore((s) => s.setMapStyle)

  const dest = booking.destinationIata ? euDestination(booking.destinationIata) : undefined
  const [wind, setWind] = useState<{ dep: Wind; arr: Wind }>({ dep: CALM, arr: CALM })
  const [windState, setWindState] = useState<'loading' | 'ready'>('loading')
  const [view, setView] = useState<MapView>('departure')
  const [now] = useState(() => new Date())

  // live wind: the real Schiphol observation, and the forecast for the
  // destination at the time the flight gets there
  useEffect(() => {
    if (!dest) return
    let alive = true
    setWindState('loading')
    const hours = typicalFlightMinutes(dest.iata) / 60
    void Promise.all([
      fetchWind('AMS', 'EHAM', 52.309, 4.764, { preferMetar: true }),
      fetchWind(dest.iata, dest.icao, dest.airport.lat, dest.airport.lon, { hoursAhead: hours }),
    ]).then(([dep, arr]) => {
      if (!alive) return
      setWind({ dep, arr })
      setWindState('ready')
    })
    return () => {
      alive = false
    }
  }, [dest?.iata]) // eslint-disable-line react-hooks/exhaustive-deps

  const result = useMemo(
    () =>
      dest
        ? planFlight(dest.iata, wind, now, { depRwy: booking.depRwy, arrRwy: booking.arrRwy })
        : null,
    [dest, wind, now, booking.depRwy, booking.arrRwy],
  )

  // the plan on screen is the plan that will be flown
  useEffect(() => {
    setPlanned(result)
  }, [result, setPlanned])

  const profile = useMemo(() => (result ? buildProfile738(result.plan.perf) : null), [result])

  if (!dest || !result || !profile) {
    return (
      <div className="h-full grid place-items-center text-white/50 text-sm">
        <button className="btn-primary" onClick={() => setScreen('booking')}>
          Kies eerst een bestemming
        </button>
      </div>
    )
  }

  const { plan, route, depOptions, arrOptions } = result
  const night = isNightAms(now)
  const sidFixes = route.waypoints.filter((w) => w.segment === 'SID').map((w) => w.id)
  const eta = new Date(Date.now() + plan.durationSec * 1000).toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
  })
  const durMin = Math.round(plan.durationSec / 60)

  return (
    <div className="h-full overflow-y-auto no-scrollbar">
      <div className="max-w-lg mx-auto px-5 py-7 flex flex-col gap-5 animate-fade-in">
        <div className="flex items-center gap-3">
          <button onClick={() => setScreen('booking')} className="ios-btn" aria-label="Terug">
            <IconBack size={19} />
          </button>
          <div className="min-w-0">
            <h1 className="text-[22px] font-bold tracking-tight leading-tight">Vluchtbriefing</h1>
            <p className="text-[12px] text-white/50 truncate">
              AMS → {dest.iata} · {dest.city} {dest.name}
              {boarding ? ` · ${boarding.flightNo}` : ''}
            </p>
          </div>
        </div>

        {/* the planned path: runway → SID → airways → approach */}
        <div className="relative h-[46vh] min-h-[300px] rounded-3xl overflow-hidden border border-white/10 bg-[#151a21]">
          <FlightCanvas
            route={route}
            aircraft={STANDARD}
            livery={LIVERIES[0]}
            followMode="off"
            mapStyle={mapStyle}
            onUserInteract={() => {}}
            preview={view}
          />
          <div className="absolute top-3 left-3 flex gap-1.5">
            {(
              [
                ['departure', 'Vertrek'],
                ['route', 'Route'],
                ['arrival', 'Aankomst'],
              ] as [MapView, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setView(id)}
                className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition ${
                  view === id ? 'bg-white text-black' : 'bg-black/60 text-white/85 border border-white/15'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            className={`ios-btn absolute top-3 right-3 ${mapStyle === 'sat' ? 'ios-btn--active' : ''}`}
            aria-label="Satellietbeeld"
            onClick={() => setMapStyle(mapStyle === 'sat' ? 'dark' : 'sat')}
          >
            <IconLayers />
          </button>
          <div className="absolute bottom-3 left-3 flex items-center gap-3 rounded-full bg-black/60 border border-white/10 px-3 py-1.5 text-[10.5px] font-medium text-white/80">
            <Legend color="#ffc24a" label={plan.sidName} />
            <Legend color="#8db4e8" label="Luchtwegen" />
            <Legend color="#b9a2ff" label={`ILS ${plan.arrRwy}`} />
          </div>
        </div>

        {/* headline numbers */}
        <div className="grid grid-cols-3 gap-2.5">
          <Stat label="Vliegtijd" value={formatMinutes(durMin)} sub={`landing ${eta}`} />
          <Stat
            label="Afstand"
            value={`${Math.round(plan.pathKm).toLocaleString('nl-NL')} km`}
            sub={`${Math.round(plan.pathKm / 1.852).toLocaleString('nl-NL')} NM`}
          />
          <Stat
            label="Kruishoogte"
            value={`FL${plan.cruiseFL}`}
            sub={`${(Math.round((plan.cruiseFL * 100 * 0.3048) / 100) * 100).toLocaleString('nl-NL')} m`}
          />
        </div>

        {/* departure runway */}
        <section>
          <div className="flex items-baseline justify-between mb-2">
            <p className="avlabel uppercase tracking-[0.12em]">Startbaan Schiphol</p>
            <p className="text-[11px] text-white/45 tabular-nums">
              {windState === 'loading' ? 'wind ophalen…' : `wind ${windLabel(wind.dep)}`}
            </p>
          </div>
          <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-5 px-5 pb-1">
            {depOptions.map((o) => (
              <RunwayChip
                key={o.end.id}
                o={o}
                name={AMS_RUNWAY_NAMES[o.end.id]}
                selected={plan.depRwy === o.end.id}
                onPick={() => update({ depRwy: o.auto ? null : o.end.id })}
              />
            ))}
          </div>
          {wind.dep.raw && (
            <p className="font-mono text-[10.5px] text-white/35 mt-2 break-words">{wind.dep.raw}</p>
          )}
          <div className="card p-4 mt-3">
            <div className="flex items-baseline justify-between">
              <p className="text-[17px] font-bold tracking-tight">
                {plan.sidName}
                <span className="text-white/45 font-medium text-[13px]"> · SID baan {plan.depRwy}</span>
              </p>
              {night && <span className="text-[10px] font-semibold text-indigo-200/80">NACHTREGIME</span>}
            </div>
            <p className="font-mono text-[12px] text-white/70 mt-1.5 leading-relaxed break-words">
              {sidFixes.join(' → ')}
            </p>
            <p className="text-[11.5px] text-white/40 mt-1.5 leading-relaxed">
              Lift-off na ± {Math.round(profile.sLiftoff / 10) * 10} m in {Math.round(profile.tLiftoff)} s,
              daarna de gepubliceerde vertrekroute. Max 250 kt onder FL100.
            </p>
          </div>
        </section>

        {/* route string */}
        <section>
          <p className="avlabel uppercase tracking-[0.12em] mb-2">Route</p>
          <div className="card p-4">
            <p className="font-mono text-[12px] text-white/80 leading-relaxed break-words">
              {plan.routeText}
            </p>
          </div>
        </section>

        {/* vertical profile */}
        <section>
          <p className="avlabel uppercase tracking-[0.12em] mb-2">Hoogteprofiel</p>
          <div className="card p-4">
            <ProfileChart
              chart={profile.chart}
              pathKm={profile.pathM / 1000}
              tocKm={profile.sToc / 1000}
              todKm={profile.sTod / 1000}
              fl={plan.cruiseFL}
            />
            <div className="flex justify-between text-[11px] text-white/45 mt-2 tabular-nums">
              <span>klim {Math.round(profile.tToc / 60)} min</span>
              <span>kruis {Math.max(0, Math.round((profile.tTod - profile.tToc) / 60))} min</span>
              <span>daling {Math.round((profile.tTouchdown - profile.tTod) / 60)} min</span>
            </div>
          </div>
        </section>

        {/* arrival runway */}
        <section>
          <div className="flex items-baseline justify-between mb-2">
            <p className="avlabel uppercase tracking-[0.12em]">Landingsbaan {dest.city}</p>
            <p className="text-[11px] text-white/45 tabular-nums">
              {windState === 'loading' ? 'wind ophalen…' : `verwacht ${windLabel(wind.arr)}`}
            </p>
          </div>
          <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-5 px-5 pb-1">
            {arrOptions.map((o) => (
              <RunwayChip
                key={o.end.id}
                o={o}
                name={`${Math.round(o.end.lenM / 10) * 10} m`}
                selected={plan.arrRwy === o.end.id}
                onPick={() => update({ arrRwy: o.auto ? null : o.end.id })}
              />
            ))}
          </div>
          <p className="text-[11.5px] text-white/40 mt-2 leading-relaxed">
            Na {route.waypoints[route.waypoints.length - 1]?.id ?? 'de route'} radarvectoren naar de ILS van
            baan {plan.arrRwy}: onderscheppen op 3.000 ft, 3° glijpad, 50 ft over de drempel.
          </p>
        </section>

        <button className="btn-primary w-full text-[17px]" onClick={() => setScreen('boarding')}>
          Naar de gate
        </button>
        <p className="text-center text-[10.5px] text-white/30 leading-relaxed -mt-2">
          {SID_SOURCE} · niet voor echte navigatie
        </p>
      </div>
    </div>
  )
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <span className="w-3 h-[3px] rounded-full" style={{ background: color }} />
      {label}
    </span>
  )
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="card px-3 py-3">
      <p className="text-[10.5px] text-white/45">{label}</p>
      <p className="text-[19px] font-bold tracking-tight tabular-nums leading-tight mt-0.5 whitespace-nowrap">
        {value}
      </p>
      <p className="text-[10.5px] text-white/40 tabular-nums truncate">{sub}</p>
    </div>
  )
}

function RunwayChip({
  o,
  name,
  selected,
  onPick,
}: {
  o: RunwayOption
  name?: string
  selected: boolean
  onPick: () => void
}) {
  return (
    <button
      onClick={onPick}
      disabled={!o.allowed && !o.auto}
      className={`shrink-0 rounded-2xl px-3.5 py-2.5 text-left transition active:scale-[0.97] min-w-[118px] ${
        selected ? 'bg-white text-black' : o.allowed ? 'card' : 'card opacity-45'
      }`}
    >
      <span className="flex items-baseline gap-1.5">
        <span className="text-[20px] font-bold tracking-tight leading-none">{o.end.id}</span>
        {o.auto && (
          <span
            className={`text-[9px] font-bold uppercase tracking-wide ${
              selected ? 'text-emerald-700' : 'text-emerald-300'
            }`}
          >
            in gebruik
          </span>
        )}
      </span>
      <span className={`block text-[11.5px] font-medium mt-1 ${selected ? 'text-black/70' : 'text-white/70'}`}>
        {name ?? ''}
        {o.sid ? ` · ${o.sid.name}` : ''}
      </span>
      <span className={`block text-[10.5px] mt-0.5 ${selected ? 'text-black/50' : 'text-white/40'}`}>
        {o.reason ?? windParts(o)}
      </span>
    </button>
  )
}

function ProfileChart({
  chart,
  pathKm,
  tocKm,
  todKm,
  fl,
}: {
  chart: [number, number][]
  pathKm: number
  tocKm: number
  todKm: number
  fl: number
}) {
  const W = 320
  const H = 96
  const top = fl * 100 * 1.12
  const x = (km: number) => (km / pathKm) * W
  const y = (ft: number) => H - (Math.max(0, ft) / top) * (H - 6) - 2
  const line = chart.map(([km, ft]) => `${x(km).toFixed(1)},${y(ft).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label="Hoogteprofiel van de vlucht">
      <defs>
        <linearGradient id="pf" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8db4e8" stopOpacity="0.38" />
          <stop offset="1" stopColor="#8db4e8" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1="0" x2={W} y1={y(10000)} y2={y(10000)} stroke="rgba(255,255,255,0.12)" strokeDasharray="3 4" />
      <text x={W - 2} y={y(10000) - 3} textAnchor="end" fontSize="8" fill="rgba(255,255,255,0.35)">FL100</text>
      <polygon points={`0,${H} ${line} ${W},${H}`} fill="url(#pf)" />
      <polyline points={line} fill="none" stroke="#cfe0f7" strokeWidth="1.6" strokeLinejoin="round" />
      <circle cx={x(tocKm)} cy={y(fl * 100)} r="2.6" fill="#fff" />
      <circle cx={x(todKm)} cy={y(fl * 100)} r="2.6" fill="#fff" />
      <text x={x((tocKm + todKm) / 2)} y={y(fl * 100) - 5} textAnchor="middle" fontSize="9" fontWeight="700" fill="#fff">
        FL{fl}
      </text>
      <text x={x(tocKm)} y={H - 3} textAnchor="middle" fontSize="8" fill="rgba(255,255,255,0.45)">
        T/C {Math.round(tocKm)} km
      </text>
      <text x={x(todKm)} y={H - 3} textAnchor="middle" fontSize="8" fill="rgba(255,255,255,0.45)">
        T/D −{Math.round(pathKm - todKm)} km
      </text>
    </svg>
  )
}
