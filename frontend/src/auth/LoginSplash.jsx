import React, { useEffect, useState } from 'react'
import logo from '../assets/avensons_logo.png'
import './login-splash.css'

/* Plays once after a real login: the arrow sweeps in, the A settles, then the two
   name lines rise in, a thin progress line runs, and the screen fades into the app. */
export default function LoginSplash({ name, onDone }) {
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onDone()
      return undefined
    }
    const fadeTimer = window.setTimeout(() => setLeaving(true), 2900)
    const doneTimer = window.setTimeout(onDone, 3500)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(doneTimer)
    }
  }, [onDone])

  return (
    <div className={`ls ${leaving ? 'leaving' : ''}`}>
      <div className="ls-logo" aria-hidden="true">
        {/* the same image, three times, each clipped to one part of the logo */}
        <img className="ls-part ls-mark"  src={logo} alt="" />
        <img className="ls-part ls-name1" src={logo} alt="" />
        <img className="ls-part ls-name2" src={logo} alt="" />
      </div>
      <p className="ls-hello" role="status">{name ? `Welcome back, ${name}` : 'Welcome to Avensons Ventures'}</p>
      <div className="ls-line" aria-hidden="true"><b /></div>
      <button type="button" className="ls-skip" onClick={onDone} autoFocus>Skip animation</button>
    </div>
  )
}
