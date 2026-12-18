import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

// Long tables draw their rows in pages: the first `page` rows, then the next page whenever the
// marker after the last drawn row scrolls into view (or "Show all"). Searching, sorting and
// exporting still work on every row; only the drawing is paged, which keeps typing, date changes
// and animations smooth on large statements. Printing draws every row first.
// mustInclude: index of a row that has to be drawn (the row a table scrolls to).
export function useProgressive(rows, page = 150, mustInclude = -1) {
  const [limit, setLimit] = useState(page)
  useEffect(() => { setLimit(page) }, [rows, page])
  const effLimit = Math.max(limit, mustInclude >= 0 ? mustInclude + 25 : 0)
  const sentinel = useRef(null)

  useEffect(() => {
    const el = sentinel.current
    if (!el || effLimit >= rows.length || !window.IntersectionObserver) return undefined
    const observer = new window.IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLimit(value => value + page)
    }, { rootMargin: '400px 0px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [effLimit, rows.length, page])

  useEffect(() => {
    const all = () => flushSync(() => setLimit(Infinity))
    window.addEventListener('beforeprint', all)
    return () => window.removeEventListener('beforeprint', all)
  }, [])

  return {
    shown: effLimit >= rows.length ? rows : rows.slice(0, effLimit),
    hidden: Math.max(0, rows.length - effLimit),
    sentinel,
    showAll: () => setLimit(Infinity),
  }
}
