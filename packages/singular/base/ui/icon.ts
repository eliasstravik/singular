// The installed app's icons: a square with the first letter of the business's name (or, for one plugin's own app, of
// the plugin's title, on a colour of its own). Drawn here from strokes, so no font and no image tool is needed: as a
// PNG (what phones ask for) and as SVG (the browser tab's icon).
import { deflateSync, crc32 } from "node:zlib"

type Pt = [number, number]

/** Strokes in a box one unit high (y down, the cap line at 0, the baseline at 1). M moves, L draws a line, A an arc. */
const GLYPHS: Record<string, string> = {
  A: "M0 1 L.35 0 L.7 1 M.13 .64 L.57 .64",
  B: "M0 1 L0 0 L.33 0 A.33 .245 .245 .245 -90 90 L0 .49 M.33 .49 A.36 .745 .255 .255 -90 90 L0 1",
  C: "A.42 .5 .42 .5 -42 -318",
  D: "M0 0 L0 1 L.25 1 A.25 .5 .43 .5 90 -90 L0 0",
  E: "M.58 0 L0 0 L0 1 L.58 1 M0 .5 L.48 .5",
  F: "M.58 0 L0 0 L0 1 M0 .5 L.48 .5",
  G: "A.43 .5 .43 .5 -42 -315 L.8 .56 L.48 .56",
  H: "M0 0 L0 1 M.64 0 L.64 1 M0 .5 L.64 .5",
  I: "M0 0 L0 1",
  J: "M.52 0 L.52 .72 A.27 .72 .25 .28 0 180",
  K: "M0 0 L0 1 M.6 0 L0 .62 M.2 .43 L.62 1",
  L: "M0 0 L0 1 L.55 1",
  M: "M0 1 L0 0 L.42 .72 L.84 0 L.84 1",
  N: "M0 1 L0 0 L.66 1 L.66 0",
  O: "A.46 .5 .46 .5 0 360",
  P: "M0 1 L0 0 L.33 0 A.33 .27 .27 .27 -90 90 L0 .54",
  Q: "A.46 .5 .46 .5 0 360 M.56 .74 L.92 1.04",
  R: "M0 1 L0 0 L.33 0 A.33 .27 .27 .27 -90 90 L0 .54 M.3 .54 L.64 1",
  S: "A.33 .255 .29 .255 -25 -270 A.33 .745 .31 .255 -90 155",
  T: "M0 0 L.7 0 M.35 0 L.35 1",
  U: "M0 0 L0 .64 A.32 .64 .32 .36 180 0 L.64 0",
  V: "M0 0 L.36 1 L.72 0",
  W: "M0 0 L.23 1 L.46 .3 L.69 1 L.92 0",
  X: "M0 0 L.66 1 M.66 0 L0 1",
  Y: "M0 0 L.36 .52 L.72 0 M.36 .52 L.36 1",
  Z: "M0 0 L.64 0 L0 1 L.64 1",
  "0": "A.31 .5 .31 .5 0 360",
  "1": "M.08 .2 L.32 0 L.32 1",
  "2": "A.3 .29 .29 .29 -165 20 L0 1 L.62 1",
  "3": "A.3 .255 .27 .255 -160 90 A.3 .745 .3 .255 -90 160",
  "4": "M.48 1 L.48 0 L0 .7 L.66 .7",
  "5": "M.58 0 L.08 0 L.04 .44 A.3 .66 .3 .32 -115 150",
  "6": "M.52 0 L.06 .62 M.6 .69 A.31 .69 .31 .31 0 360",
  "7": "M0 0 L.62 0 L.18 1",
  "8": "A.3 .25 .25 .25 0 360 M.6 .74 A.3 .74 .3 .26 0 360",
  "9": "M.6 .31 A.31 .31 .31 .31 0 360 M.6 .38 L.16 1",
}

/** The letter for a name: its first letter or digit, without accents (Å is A). None when it has no Latin letter. */
export function letterOf(name: string): string {
  for (const ch of name.normalize("NFD").toUpperCase()) if (GLYPHS[ch]) return ch
  return ""
}

/** A glyph's strokes as lines of points, and its width. */
function strokes(letter: string): { lines: Pt[][]; width: number } {
  const lines: Pt[][] = []
  let cur: Pt[] | undefined
  const toks = (GLYPHS[letter] ?? "").match(/[MLA]|-?[\d.]+/g) ?? []
  for (let i = 0; i < toks.length; ) {
    const op = toks[i++]
    const n = () => Number(toks[i++])
    if (op === "M") lines.push((cur = [[n(), n()]]))
    else if (op === "L") (cur ??= (lines.push([]), lines[lines.length - 1]!)).push([n(), n()])
    else if (op === "A") {
      const [cx, cy, rx, ry, a0, a1] = [n(), n(), n(), n(), n(), n()]
      if (!cur) lines.push((cur = []))
      const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 6))
      for (let s = 0; s <= steps; s++) {
        const a = ((a0 + ((a1 - a0) * s) / steps) * Math.PI) / 180
        cur.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)])
      }
    }
  }
  let min = Infinity
  let max = -Infinity
  for (const l of lines) for (const [x] of l) (min = Math.min(min, x)), (max = Math.max(max, x))
  if (min !== 0 && Number.isFinite(min)) for (const l of lines) for (const p of l) p[0] -= min
  return { lines, width: Number.isFinite(max) ? max - min : 0 }
}

/** A colour of the plugin's own, from its name: the same name always gets the same colour. */
export function colourOf(name: string): [number, number, number] {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return hsl(h % 360, 0.5, 0.36)
}
const hsl = (h: number, s: number, l: number): [number, number, number] => {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return [f(0), f(8), f(4)]
}
/** The business's own colour: the kit's main colour, near black. */
export const MAIN: [number, number, number] = [23, 23, 23]
const hex = (c: [number, number, number]) => `#${c.map((x) => x.toString(16).padStart(2, "0")).join("")}`

export type IconOpts = { letter: string; colour: [number, number, number]; size: number; maskable?: boolean }

/** Where the letter sits in a square of the given size. */
function place(o: IconOpts) {
  const g = strokes(o.letter)
  // A maskable icon is cut to a circle by the phone: everything stays in the middle part.
  const cap = o.size * (o.maskable ? 0.36 : 0.44)
  const x0 = (o.size - g.width * cap) / 2
  const y0 = (o.size - cap) / 2
  return { lines: g.lines.map((l) => l.map(([x, y]) => [x0 + x * cap, y0 + y * cap] as Pt)), half: cap * 0.065 }
}

/** The icon as SVG: a rounded square (full bleed when maskable) with the letter. */
export function iconSvg(o: Omit<IconOpts, "size">): string {
  const size = 64
  const p = place({ ...o, size })
  const r = o.maskable ? 0 : size * 0.22
  const d = p.lines.map((l) => `M${l.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}`).join("")
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${r}" fill="${hex(o.colour)}"/>${d ? `<path d="${d}" fill="none" stroke="#fff" stroke-width="${(p.half * 2).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>` : ""}</svg>`
}

const pngs = new Map<string, Buffer>()

/** The icon as a PNG of size × size. */
export function iconPng(o: IconOpts): Buffer {
  const key = `${o.letter}|${o.colour.join(",")}|${o.size}|${o.maskable ? 1 : 0}`
  const had = pngs.get(key)
  if (had) return had
  const n = o.size
  const p = place(o)
  const segs: [number, number, number, number][] = []
  for (const l of p.lines) for (let i = 0; i < l.length; i++) segs.push(i ? [l[i - 1]![0], l[i - 1]![1], l[i]![0], l[i]![1]] : [l[0]![0], l[0]![1], l[0]![0], l[0]![1]])
  const r = o.maskable ? 0 : n * 0.22
  const px = Buffer.alloc(n * (n * 4 + 1))
  for (let y = 0; y < n; y++) {
    const row = y * (n * 4 + 1)
    px[row] = 0
    for (let x = 0; x < n; x++) {
      const cx = x + 0.5
      const cy = y + 0.5
      // The rounded square's edge, softened by half a pixel.
      let shape = 1
      if (r) {
        const qx = Math.max(r - cx, cx - (n - r), 0)
        const qy = Math.max(r - cy, cy - (n - r), 0)
        shape = Math.min(1, Math.max(0, r - Math.hypot(qx, qy) + 0.5))
      }
      let d = Infinity
      for (const [ax, ay, bx, by] of segs) {
        const vx = bx - ax
        const vy = by - ay
        const len = vx * vx + vy * vy
        const t = len ? Math.max(0, Math.min(1, ((cx - ax) * vx + (cy - ay) * vy) / len)) : 0
        d = Math.min(d, Math.hypot(cx - (ax + t * vx), cy - (ay + t * vy)))
      }
      const ink = Math.min(1, Math.max(0, p.half - d + 0.5))
      const i = row + 1 + x * 4
      px[i] = Math.round(o.colour[0] + (255 - o.colour[0]) * ink)
      px[i + 1] = Math.round(o.colour[1] + (255 - o.colour[1]) * ink)
      px[i + 2] = Math.round(o.colour[2] + (255 - o.colour[2]) * ink)
      px[i + 3] = Math.round(255 * shape)
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, "ascii"), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(n, 0)
  head.writeUInt32BE(n, 4)
  head[8] = 8
  head[9] = 6
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(px)), chunk("IEND", Buffer.alloc(0))])
  pngs.set(key, png)
  return png
}
