import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import FlightCanvas, { type FlightCanvasHandle, type FollowMode } from '../components/FlightCanvas'
import {
  IconSoundOn, IconSoundOff, IconFollow, IconTrackUp, IconExpand, IconMoon,
  IconPause, IconPlay, IconX, IconLayers, IconSkipEnd, IconWrench,
  IconFullscreen, IconFullscreenExit,
} from '../components/icons'
import { useFullscreen } from '../lib/fullscreen'
import { aircraftById } from '../data/aircraft'
import { liveryById } from '../data/liveries'
import { buildProfile738, type FlightState, type Phase } from '../lib/perf'
import { KT, FT } from '../lib/atmosphere'
import { positionAt, distanceKm, bearing } from '../lib/geo'
import { startAmbience, stopAmbience, playGear, SOUNDSCAPES } from '../lib/audio'

const PHASE_NL: Record<Phase, string> = {
  roll: 'Startrol',
  initial: 'Vertrek',
  climb: 'Klimmen',
  cruise: 'Kruisvlucht',
  descent: 'Daling',
  approach: 'Nadering',
  landing: 'Uitrollen',
  arrived: 'Geland',
}

/** altitude the way a crew reads it: feet low down, flight levels above */
function altLabel(altM: number): string {
  const ft = altM / FT
  if (ft < 5000) return `${(Math.round(Math.max(0, ft) / 10) * 10).toLocaleString('nl-NL')} ft`
  return `FL${String(Math.round(ft / 100)).padStart(3, '0')}`
}

interface Tel {
  gsKt: number
  kmh: number
  altM: number
  vsFpm: number
  mach: number
  heading: number
  dtgKm: number
}

const telOf = (st: FlightState, heading: number, pathM: number): Tel => ({
  gsKt: Math.round(st.gsMs / KT),
  kmh: Math.round(st.gsMs * 3.6),
  altM: st.altM,
  vsFpm: Math.round(st.vsFpm / 50) * 50,
  mach: st.mach,
  heading: Math.round(heading) % 360,
  dtgKm: Math.max(0, (pathM - st.s) / 1000),
})

/** "29 min" / "1 u 43 m" — big-type formatting like the reference app */
function bigTime(totalSec: number): string {
  const min = Math.max(0, Math.ceil(totalSec / 60))
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${h}u ${m}m`
}

export default function ActiveFlight() {
  const active = useStore((s) => s.active)!
  const soundOn = useStore((s) => s.soundOn)
  const setSound = useStore((s) => s.setSound)
  const soundscape = useStore((s) => s.soundscape)
  const setSoundscape = useStore((s) => s.setSoundscape)
  const addSquawk = useStore((s) => s.addSquawk)
  const squawkCount = useStore((s) => s.activeSquawks.length)
  const strictMode = useStore((s) => s.strictMode)
  const finishFlight = useStore((s) => s.finishFlight)
  const abortFlight = useStore((s) => s.abortFlight)
  const mapStyle = useStore((s) => s.mapStyle)
  const setMapStyle = useStore((s) => s.setMapStyle)
  const followPref = useStore((s) => s.followPref)
  const setFollowPref = useStore((s) => s.setFollowPref)
  const persistFlightClock = useStore((s) => s.persistFlightClock)
  const fs = useFullscreen()

  const mapRef = useRef<FlightCanvasHandle>(null)
  const rafRef = useRef<number>(0)
  const startRef = useRef<number>(0)
  const pausedAccum = useRef<number>(0)
  const pauseStart = useRef<number>(0)
  const pausedRef = useRef<boolean>(false)
  const lastRemain = useRef<number>(-1)
  const lastTel = useRef<number>(-1)
  const wakeRef = useRef<WakeLockSentinel | null>(null)
  const doneRef = useRef<boolean>(false)
  const gearUpRef = useRef(false)
  const gearDownRef = useRef(false)
  const soundOnRef = useRef(true)
  // wall-clock fallback for persisting the clock before the first rAF frame
  const initElapsedRef = useRef(0)
  const mountWallRef = useRef(0)

  const aircraft = aircraftById(active.aircraftId)
  const livery = liveryById(active.liveryId)
  const duration = active.durationSec

  // the simulated 737-800 flight along this exact route: its duration IS the
  // session, so speed, altitude and position are the real ones throughout
  const profile = useMemo(() => {
    const fp = active.route.fp
    if (fp) return buildProfile738(fp.perf)
    // a flight persisted by an older version: simulate over its geometry
    let pathKm = 0
    const pts = active.route.points
    for (let i = 1; i < pts.length; i++) pathKm += distanceKm(pts[i - 1], pts[i])
    return buildProfile738({
      pathM: pathKm * 1000,
      depElevM: 0,
      arrElevM: 0,
      trackDeg: bearing(
        [active.route.from.lon, active.route.from.lat],
        [active.route.to.lon, active.route.to.lat],
      ),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.startedAtMs])
  // 1 for every planned flight; only an old persisted flight is re-timed
  const simScale = profile.durationSec / duration
  const pathM = profile.pathM

  const [remaining, setRemaining] = useState(duration)
  const [phase, setPhase] = useState<Phase>('roll')
  const [pct, setPct] = useState(0)
  const [paused, setPaused] = useState(!!active.resume?.paused)
  const [offline, setOffline] = useState(!navigator.onLine)
  const [pure, setPure] = useState(false)
  const [soundPanel, setSoundPanel] = useState(false)
  const [squawkOpen, setSquawkOpen] = useState(false)
  const [squawkText, setSquawkText] = useState('')
  const [followMode, setFollowMode] = useState<FollowMode>(followPref)
  const [distractions, setDistractions] = useState(0)
  const [showBanner, setShowBanner] = useState(false)
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }),
  )
  const [tel, setTel] = useState<Tel>({
    gsKt: 0, kmh: 0, altM: active.route.fp?.perf.depElevM ?? 0, vsFpm: 0, mach: 0, heading: 0, dtgKm: pathM / 1000,
  })

  const fp = active.route.fp
  const depIdent = active.route.runways?.dep?.ident
  const arrIdent = active.route.runways?.arr?.ident
  // what the crew is flying right now: SID, cruise level or the approach
  const clearance =
    phase === 'roll' || phase === 'initial' || phase === 'climb'
      ? [fp?.sidName, depIdent ? `RWY ${depIdent}` : null]
      : phase === 'cruise'
        ? [fp ? `FL${fp.cruiseFL}` : null]
        : [arrIdent ? `ILS RWY ${arrIdent}` : null]

  useEffect(() => {
    // restored after a reload/offline period: pick the clock up where the
    // wall-time anchor says it is (0 for a freshly boarded flight)
    const initialElapsedMs = Math.min(duration * 1000, active.resume?.elapsedMs ?? 0)
    const initialSec = initialElapsedMs / 1000
    initElapsedRef.current = initialElapsedMs
    mountWallRef.current = Date.now()
    startRef.current = 0
    pausedAccum.current = 0
    pauseStart.current = 0
    pausedRef.current = !!active.resume?.paused
    lastRemain.current = -1
    lastTel.current = -1
    doneRef.current = false
    gearUpRef.current = false
    gearDownRef.current = false
    setPaused(pausedRef.current)
    setRemaining(Math.max(0, Math.ceil(duration - initialSec)))
    setPct(Math.min(100, (initialSec / duration) * 100))
    setPhase(profile.at(initialSec * simScale).phase)

    const tick = (now: number) => {
      if (startRef.current === 0) {
        startRef.current = now - initialElapsedMs
        if (pausedRef.current) {
          // restored in paused state: the running branch below won't execute,
          // so place the plane and telemetry at the frozen position once
          pauseStart.current = now
          const tSec = Math.min(duration, initialElapsedMs / 1000)
          const st = profile.at(tSec * simScale)
          mapRef.current?.update(st.distFrac, st.aglM)
          setTel(telOf(st, positionAt(active.route.points, st.distFrac).heading, pathM))
        }
      }
      if (!pausedRef.current) {
        const elapsedMs = now - startRef.current - pausedAccum.current
        const tSec = Math.min(duration, elapsedMs / 1000)
        const st = profile.at(tSec * simScale)
        const distFrac = st.distFrac
        mapRef.current?.update(distFrac, st.aglM)

        // landing gear: up with a positive rate just after lift-off, down
        // passing 2000 ft on the glide path — height above the field, and
        // phase-based so throttled tabs can't miss it
        if (!gearUpRef.current && tSec < duration * 0.3 && st.aglM > 30) {
          gearUpRef.current = true
          if (soundOnRef.current) playGear('up')
        }
        if (!gearDownRef.current && tSec > duration * 0.5 && st.aglM < 610) {
          gearDownRef.current = true
          // only audible while still airborne (skip straight to touchdown = silent)
          if (st.aglM > 5 && soundOnRef.current) playGear('down')
        }

        const remain = Math.max(0, Math.ceil(duration - tSec))
        if (remain !== lastRemain.current) {
          lastRemain.current = remain
          setRemaining(remain)
          setPhase(st.phase)
          setPct((tSec / duration) * 100)
          setClock(new Date().toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }))
        }
        const q = Math.floor(elapsedMs / 250)
        if (q !== lastTel.current) {
          lastTel.current = q
          setTel(telOf(st, positionAt(active.route.points, distFrac).heading, pathM))
        }

        if (tSec >= duration && !doneRef.current) {
          doneRef.current = true
          cancelAnimationFrame(rafRef.current)
          if ('Notification' in window && Notification.permission === 'granted') {
            try {
              new Notification(`Geland in ${active.route.to.city}`, {
                body: `Focussessie voltooid — +${Math.round(active.route.distanceKm)} km`,
              })
            } catch { /* notification optional */ }
          }
          // back-compute the real touchdown wall time: a throttled/hidden tab
          // can detect the landing long after it actually happened
          void finishFlight(duration, 1, Date.now() - Math.max(0, elapsedMs - duration * 1000))
          return
        }
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.startedAtMs])

  useEffect(() => {
    soundOnRef.current = soundOn
  }, [soundOn])

  useEffect(() => {
    const on = () => setOffline(false)
    const off = () => setOffline(true)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])

  useEffect(() => {
    if (soundOn) startAmbience(soundscape, 0.5)
    else stopAmbience()
    return () => stopAmbience()
  }, [soundOn, soundscape])

  // ask notification permission once; notify on touchdown
  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission()
    }
  }, [])

  useEffect(() => {
    const anyNav = navigator as Navigator & {
      wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinel> }
    }
    anyNav.wakeLock?.request('screen').then((s) => (wakeRef.current = s)).catch(() => {})
    return () => {
      void wakeRef.current?.release().catch(() => {})
      wakeRef.current = null
    }
  }, [])

  useEffect(() => {
    const onHide = () => {
      if (document.hidden && !pausedRef.current && !doneRef.current) {
        setDistractions((d) => d + 1)
        if (strictMode) {
          setShowBanner(true)
          window.setTimeout(() => setShowBanner(false), 4000)
        }
      }
    }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [strictMode])

  const togglePause = () => {
    const next = !paused
    setPaused(next)
    pausedRef.current = next
    const now = performance.now()
    if (next) pauseStart.current = now
    else if (pauseStart.current !== 0) pausedAccum.current += now - pauseStart.current
    // anchor the clock in wall time so a reload/offline period resumes right;
    // before the first rAF frame (throttled tab) fall back to the wall clock
    const elapsedMs =
      startRef.current !== 0
        ? Math.max(0, now - startRef.current - pausedAccum.current)
        : next
          ? initElapsedRef.current + (Date.now() - mountWallRef.current)
          : initElapsedRef.current
    persistFlightClock(Math.min(elapsedMs, duration * 1000), !next)
  }

  const submitSquawk = () => {
    addSquawk(squawkText)
    setSquawkText('')
    setSquawkOpen(false)
  }

  const onCancel = () => {
    const elapsed = duration - remaining
    const frac = duration > 0 ? elapsed / duration : 0
    if (window.confirm('Vlucht afbreken? Je omgeleide vlucht telt maar half mee.')) {
      cancelAnimationFrame(rafRef.current)
      void abortFlight(elapsed, frac)
    }
  }

  // jump to the final minute to preview the landing (keeps the session valid)
  const skipToLanding = () => {
    const targetSec = Math.max(0, duration - 60)
    if (pausedRef.current) {
      setPaused(false)
      pausedRef.current = false
      if (pauseStart.current !== 0) pausedAccum.current += performance.now() - pauseStart.current
    }
    startRef.current = performance.now() - targetSec * 1000 - pausedAccum.current
    persistFlightClock(targetSec * 1000, true)
  }

  return (
    <div className="relative h-full w-full select-none">
      <FlightCanvas
        ref={mapRef}
        route={active.route}
        aircraft={aircraft}
        livery={livery}
        followMode={followMode}
        mapStyle={mapStyle}
        onUserInteract={() => setFollowMode('off')}
      />

      {/* readability gradients, no boxes (reference style) */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-gradient-to-b from-black/55 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black/75 via-black/35 to-transparent" />

      {showBanner && (
        <div className="absolute top-5 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-full bg-white text-black font-semibold text-sm shadow-lg animate-fade-in">
          Blijf aan boord — terug naar je focus
        </div>
      )}

      {!pure && (
        <>
          {/* minimal flight info, no box */}
          <div className="absolute top-0 left-0 p-5 pt-[calc(1.25rem+env(safe-area-inset-top))] animate-fade-in pointer-events-none [text-shadow:0_1px_8px_rgba(0,0,0,0.7)]">
            <p className="font-semibold text-[15px]">
              {active.route.from.iata} → {active.route.to.iata}
              <span className="text-white/55 font-normal">
                {'  '}· {active.flightNo}
              </span>
            </p>
            <p className="text-[12px] text-white/60 mt-0.5">
              {[PHASE_NL[phase], ...clearance].filter(Boolean).join(' · ')}
            </p>
            <div className="font-mono text-[11px] text-white/55 mt-1 tabular-nums leading-[1.45]">
              <p>
                GS {tel.gsKt} kt
                <span className="text-white/35"> · {tel.kmh} km/u</span>
              </p>
              <p>
                {altLabel(tel.altM)}
                <span className="text-white/35">
                  {' '}· {Math.max(0, Math.round(tel.altM)).toLocaleString('nl-NL')} m
                </span>
                {Math.abs(tel.vsFpm) >= 100 && (
                  <span>
                    {' '}
                    {tel.vsFpm > 0 ? '↑' : '↓'} {Math.abs(tel.vsFpm).toLocaleString('nl-NL')} ft/min
                  </span>
                )}
              </p>
              <p>
                HDG {String(tel.heading).padStart(3, '0')}°
                {tel.mach >= 0.4 && <span className="text-white/35"> · M {tel.mach.toFixed(2)}</span>}
              </p>
            </div>
            {offline && (
              <p className="text-[11px] font-semibold text-amber-300/90 mt-1">
                Offline — je vlucht loopt gewoon door
              </p>
            )}
          </div>

          {/* iOS map buttons */}
          <div className="absolute top-0 right-0 p-4 pt-[calc(1rem+env(safe-area-inset-top))] flex flex-col gap-2.5 animate-fade-in">
            <button
              className={`ios-btn ${mapStyle === 'sat' ? 'ios-btn--active' : ''}`}
              aria-label="Satellietbeeld"
              onClick={() => setMapStyle(mapStyle === 'sat' ? 'dark' : 'sat')}
            >
              <IconLayers />
            </button>
            <button
              className={`ios-btn ${followMode !== 'off' ? 'ios-btn--active' : ''}`}
              aria-label={followMode === 'track' ? 'Track-up volgen' : 'Volg toestel'}
              onClick={() =>
                setFollowMode((m) => {
                  const next = m === 'off' ? 'north' : m === 'north' ? 'track' : 'off'
                  setFollowPref(next) // remembered as "always" preference
                  return next
                })
              }
            >
              {followMode === 'track' ? <IconTrackUp /> : <IconFollow />}
            </button>
            <button
              className="ios-btn"
              aria-label="Hele route"
              onClick={() => { setFollowMode('off'); mapRef.current?.recenter() }}
            >
              <IconExpand />
            </button>
            {fs.supported && (
              <button
                className={`ios-btn ${fs.active ? 'ios-btn--active' : ''}`}
                aria-label={fs.active ? 'Verlaat volledig scherm' : 'Volledig scherm'}
                onClick={fs.toggle}
              >
                {fs.active ? <IconFullscreenExit /> : <IconFullscreen />}
              </button>
            )}
            <button
              className={`ios-btn ${soundPanel ? 'ios-btn--active' : ''}`}
              aria-label="Geluid"
              onClick={() => setSoundPanel((p) => !p)}
            >
              {soundOn ? <IconSoundOn /> : <IconSoundOff />}
            </button>
            <button
              className={`ios-btn relative ${squawkOpen ? 'ios-btn--active' : ''}`}
              aria-label="Squawk noteren"
              onClick={() => setSquawkOpen((v) => !v)}
            >
              <IconWrench />
              {squawkCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-0.5 rounded-full bg-amber-400 text-black text-[10px] font-bold grid place-items-center">
                  {squawkCount}
                </span>
              )}
            </button>
            <button className="ios-btn" aria-label="Pure modus" onClick={() => setPure(true)}>
              <IconMoon />
            </button>
          </div>

          {squawkOpen && (
            <div
              className="absolute right-[70px] max-w-[calc(100vw-90px)] z-20 w-64 glass rounded-2xl p-3 animate-fade-in"
              style={{ top: `calc(${fs.supported ? 288 : 232}px + env(safe-area-inset-top, 0px))` }}
            >
              <p className="avlabel uppercase tracking-[0.12em] mb-2">Squawk — parkeer je gedachte</p>
              <input
                autoFocus
                value={squawkText}
                onChange={(e) => setSquawkText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submitSquawk()}
                placeholder="bijv. mail Tim terugsturen"
                className="w-full rounded-xl bg-white/[0.08] border border-white/10 px-3 py-2.5 text-[13px] outline-none focus:border-white/30 placeholder:text-white/30"
              />
              <button onClick={submitSquawk} className="btn-primary w-full mt-2 !py-2 text-[13px]">
                Noteer in het technisch logboek
              </button>
            </div>
          )}

          {soundPanel && (
            <div
              className="absolute right-[70px] max-w-[calc(100vw-90px)] z-20 w-60 glass rounded-2xl overflow-hidden animate-fade-in"
              style={{ top: `calc(${fs.supported ? 234 : 178}px + env(safe-area-inset-top, 0px))` }}
            >
              <p className="avlabel uppercase tracking-[0.12em] px-4 pt-3 pb-1.5">Geluid aan boord</p>
              <div className="divide-y divide-white/[0.06]">
                <button
                  onClick={() => { setSound(false); setSoundPanel(false) }}
                  className="w-full flex items-center justify-between px-4 py-2.5 text-left text-[13px] hover:bg-white/[0.06] active:bg-white/[0.1] transition"
                >
                  Uit
                  {!soundOn && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                </button>
                {SOUNDSCAPES.map((sc) => (
                  <button
                    key={sc.id}
                    onClick={() => { setSoundscape(sc.id); setSound(true); setSoundPanel(false) }}
                    className="w-full flex items-center justify-between px-4 py-2.5 text-left text-[13px] hover:bg-white/[0.06] active:bg-white/[0.1] transition"
                  >
                    {sc.name}
                    {soundOn && soundscape === sc.id && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* big-type HUD (reference style) */}
          <div className="absolute bottom-0 inset-x-0 px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-2 animate-fade-in [text-shadow:0_2px_12px_rgba(0,0,0,0.8)]">
            <div className="flex items-end justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[12px] sm:text-[14px] text-white/60 font-medium whitespace-nowrap">
                  Resterende tijd
                </p>
                <p className="text-[24px] sm:text-[30px] leading-[1.05] font-bold tracking-tight tabular-nums whitespace-nowrap">
                  {bigTime(remaining)}
                </p>
              </div>
              <div className="flex flex-col items-center pb-1">
                <p className="text-[22px] font-semibold tabular-nums leading-none">{clock}</p>
                <p className="text-[11px] text-white/50 mb-2 mt-1">
                  Aankomst{' '}
                  {new Date(Date.now() + remaining * 1000).toLocaleTimeString('nl-NL', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
                <div className="flex items-center gap-2.5">
                  <button
                    onClick={togglePause}
                    aria-label={paused ? 'Hervat' : 'Pauze'}
                    className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-white text-black grid place-items-center active:scale-95 transition-transform shadow-lg"
                  >
                    {paused ? <IconPlay size={16} /> : <IconPause size={16} />}
                  </button>
                  <button
                    onClick={onCancel}
                    aria-label="Vlucht afbreken"
                    className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-black/55 border border-white/20 text-white/85 grid place-items-center active:scale-95 transition-transform"
                  >
                    <IconX size={15} />
                  </button>
                  <button
                    onClick={skipToLanding}
                    aria-label="Spoel door naar de landing"
                    title="Naar de laatste minuut"
                    className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-black/55 border border-white/20 text-white/85 grid place-items-center active:scale-95 transition-transform"
                  >
                    <IconSkipEnd size={16} />
                  </button>
                </div>
              </div>
              <div className="text-right min-w-0">
                <p className="text-[12px] sm:text-[14px] text-white/60 font-medium whitespace-nowrap">
                  Afstand te gaan
                </p>
                <p className="text-[24px] sm:text-[30px] leading-[1.05] font-bold tracking-tight tabular-nums whitespace-nowrap">
                  {Math.round(tel.dtgKm).toLocaleString('nl-NL')}
                  <span className="text-[15px] sm:text-[17px] font-semibold text-white/80"> km</span>
                </p>
              </div>
            </div>
            {distractions > 0 && (
              <p className="text-center text-[12px] text-amber-300/90 mt-3">
                {distractions}× afgeleid
              </p>
            )}
            {/* slim progress line */}
            <div className="mt-4 h-[4px] rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-white transition-[width] duration-500"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </>
      )}

      {pure && (
        <button onClick={() => setPure(false)} className="absolute inset-0 z-10 grid place-items-center">
          <div className="text-center [text-shadow:0_2px_12px_rgba(0,0,0,0.8)]">
            <p className="text-7xl font-bold tabular-nums tracking-tight">{bigTime(remaining)}</p>
            <p className="text-white/50 mt-3 text-sm">tik om terug te keren</p>
          </div>
        </button>
      )}
    </div>
  )
}


