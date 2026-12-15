import React, { useEffect, useState } from 'react'

// One floating tooltip for the whole app. Any element with a data-tip attribute shows it on hover
// or keyboard focus. data-tip-title adds a bold first line; data-tip-tone (ok | bad | warn | muted)
// colours the edge. The bubble is fixed-positioned, so it is never cut off by a scrolling table.
const GAP = 10
const EDGE = 170 // keep the bubble this far from the window edges (half its max width)

export function tipProps(title, text, tone) {
  const body = Array.isArray(text) ? text.filter(Boolean).join('\n') : text
  if (!title && !body) return {}
  return { 'data-tip': body || title, ...(body && title ? { 'data-tip-title': title } : {}), ...(tone ? { 'data-tip-tone': tone } : {}) }
}

export default function HoverTip() {
  const [tip, setTip] = useState(null)
  useEffect(() => {
    let current = null
    let timer = null
    const place = el => {
      const r = el.getBoundingClientRect()
      const above = r.top > 150
      setTip({
        text: el.getAttribute('data-tip'),
        title: el.getAttribute('data-tip-title'),
        tone: el.getAttribute('data-tip-tone') || '',
        x: Math.min(Math.max(r.left + r.width / 2, EDGE), window.innerWidth - EDGE),
        y: above ? r.top - GAP : r.bottom + GAP,
        above,
      })
    }
    const enter = e => {
      const el = e.target?.closest?.('[data-tip]')
      if (el === current) return
      current = el
      window.clearTimeout(timer)
      if (!el || !el.getAttribute('data-tip')) { setTip(null); return }
      timer = window.setTimeout(() => place(el), 140) // a short delay: no flicker while the mouse passes over rows
    }
    const hide = () => { current = null; window.clearTimeout(timer); setTip(null) }
    document.addEventListener('mouseover', enter)
    document.addEventListener('focusin', enter)
    document.addEventListener('mousedown', hide)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('blur', hide)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mouseover', enter)
      document.removeEventListener('focusin', enter)
      document.removeEventListener('mousedown', hide)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('blur', hide)
    }
  }, [])
  if (!tip) return null
  return (
    <div className={`hover-tip ${tip.above ? 'above' : 'below'} ${tip.tone}`} style={{ left: tip.x, top: tip.y }} role="tooltip">
      {tip.title && <strong>{tip.title}</strong>}
      {String(tip.text || '').split('\n').filter(Boolean).map((line, i) => <span key={i}>{line}</span>)}
    </div>
  )
}
