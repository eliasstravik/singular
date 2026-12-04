import * as React from "react"

/** Narrower than 768 pixels: the sidebar, when open, takes the page's place. */
export function useIsMobile() {
  const q = "(max-width: 767px)"
  const [m, setM] = React.useState(() => typeof window !== "undefined" && window.matchMedia(q).matches)
  React.useEffect(() => {
    const mql = window.matchMedia(q)
    const on = () => setM(mql.matches)
    mql.addEventListener("change", on)
    on()
    return () => mql.removeEventListener("change", on)
  }, [])
  return m
}
