import { useEffect, useState } from 'react'
import { Plane3D } from './Plane3D'
import { STANDARD } from '../data/aircraft'
import { LIVERIES } from '../data/liveries'

// The app's aircraft (KLM 737-800) as a still image, rendered once from the
// same 3D model that flies on the map.
let cached: string | null = null

function renderOnce(): string | null {
  if (cached) return cached
  try {
    const p = new Plane3D(STANDARD, LIVERIES[0])
    cached = p.render(0).toDataURL('image/png')
    p.dispose()
  } catch {
    cached = null // no WebGL: callers fall back to no image
  }
  return cached
}

export default function PlaneSprite({
  className = '',
  style,
}: {
  className?: string
  style?: React.CSSProperties
}) {
  const [src, setSrc] = useState<string | null>(cached)
  useEffect(() => {
    if (!src) setSrc(renderOnce())
  }, [src])
  if (!src) return <span className={className} style={style} />
  return <img src={src} alt="" className={className} style={style} />
}
