import { clefs, flags } from './notation.js'

export const ink = '#101B24', teal = '#006659', dark = '#102F35'
const sans = '"Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
const serif = 'Georgia, "Times New Roman", "Songti SC", "SimSun", serif'
const styles = { label: sans, title: serif, lyric: serif, regular: sans }
const font = (kind, size) => (['lyric', 'regular'].includes(kind) ? '400 ' : '700 ') + size + 'px ' + styles[kind]

export function text(c, x, y, s, size, color = dark, kind = 'label', limit = Infinity, align = 'center') {
  const value = String(s)
  if (!value || limit < 2) return
  c.textAlign = align
  c.textBaseline = 'alphabetic'
  c.fillStyle = color
  c.font = font(kind, size)
  let metrics = c.measureText(value)
  let shown = value
  if (metrics.width > limit) {
    const reduced = Math.max(13, Math.floor(size * Math.max(.62, limit / metrics.width)))
    c.font = font(kind, reduced)
    metrics = c.measureText(shown)
    if (metrics.width > limit) {
      const chars = Array.from(value)
      let low = 0, high = chars.length
      while (high - low > 1) {
        const count = (low + high) >> 1
        if (c.measureText(chars.slice(0, count).join('') + '…').width <= limit) low = count
        else high = count
      }
      shown = chars.slice(0, low).join('') + '…'
      metrics = c.measureText(shown)
    }
  }
  const baseline = y + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
  c.fillText(shown, x, baseline)
}

export function line(c, x, y, a, b, width = 1.5, color = ink) {
  c.lineWidth = width
  c.strokeStyle = color
  c.beginPath()
  c.moveTo(x, y)
  c.lineTo(a, b)
  c.stroke()
}

function dot(c, x, y, radius = 2.1) {
  c.fillStyle = ink
  c.beginPath()
  c.arc(x, y, radius, 0, 2 * Math.PI)
  c.fill()
}

// Bravura's em spans four staff spaces. Anchors use the alphabetic baseline.
function glyph(c, x, y, code, sp) {
  c.font = (4 * sp) + 'px ScoreFilmBravura'
  c.fillStyle = ink
  c.textAlign = 'left'
  c.textBaseline = 'alphabetic'
  c.fillText(String.fromCodePoint(code), x, y)
}

function columns(c, group, start, end, u) {
  // Align all simultaneous attacks, reserving room for the longest syllable.
  let total = 0
  c.font = font('lyric', 26 * u)
  const widths = group.map(bar => {
    const lyrics = new Map()
    for (const row of bar.rows) {
      for (const note of row) {
        if (!note.lyric) continue
        const width = Math.min(180, c.measureText(note.lyric).width)
        lyrics.set(note.k, Math.max(lyrics.get(note.k) || 0, width))
      }
    }
    total += 32
    return bar.ticks.map((k, j) => {
      const length = (bar.ticks[j + 1] ?? bar.n) - k
      const width = Math.max(36 + 11 * Math.min(6, length), (lyrics.get(k) || 0) + 15)
      total += width
      return width
    })
  })
  const ratio = (end - start) / total
  let x = start
  return group.map((bar, i) => {
    const left = x, points = []
    x += 16 * ratio
    bar.ticks.forEach((k, j) => {
      const width = widths[i][j] * ratio
      points[k] = x + width / 2
      x += width
    })
    x += 16 * ratio
    return { bar, left, right: x, points }
  })
}

function drawHead(c, note, g, accidental) {
  const { x, y, pos, alt, p, d } = note
  const { sp, base, staff, key } = g
  if (p) {
    for (let step = -2; step >= pos - base; step -= 2) {
      const yy = staff + (4 - step / 2) * sp
      line(c, x - sp, yy, x + sp, yy)
    }
    for (let step = 10; step <= pos - base; step += 2) {
      const yy = staff + (4 - step / 2) * sp
      line(c, x - sp, yy, x + sp, yy)
    }
    if ((accidental.get(pos) ?? key.alt[((pos % 7) + 7) % 7]) !== alt) {
      glyph(c, x - 1.94 * sp, y, 0xe261 + alt, sp * .89)
    }
    accidental.set(pos, alt)
    glyph(c, x - (d === 16 ? .85 : .59) * sp, y, d === 16 ? 0xe0a2 : d >= 8 ? 0xe0a3 : 0xe0a4, sp)
  } else if (p === 0) {
    for (const sign of [-1, 1]) {
      line(c, x - .55 * sp, y - .43 * sp * sign, x + .55 * sp, y + .43 * sp * sign, .21 * sp)
    }
  } else {
    const rest = d === 16 ? 0xe4e3 : d >= 8 ? 0xe4e4 : d >= 4 ? 0xe4e5 : d >= 2 ? 0xe4e6 : 0xe4e7
    glyph(c, x - .58 * sp, y - (d === 16 ? sp : 0), rest, sp)
  }
  if ([3, 6, 12].includes(d)) {
    dot(c, x + 1.14 * sp, y - (((pos ?? base) - base) % 2 === 0 ? sp / 2 : 0))
  }
}

function drawBeams(c, notes, g) {
  const { staff, sp, top, h, u } = g
  const up = notes.reduce((sum, e) => sum + e.y, 0) / notes.length > staff + 2 * sp + .4
  const sign = up ? -1 : 1
  const stem = notes.map(e => e.x - sign * .55 * sp)
  const last = notes.length - 1
  const delta = Math.max(-.55 * sp, Math.min(.55 * sp, (notes[last].y - notes[0].y) * .46))
  const slope = delta / Math.max(1, stem[last] - stem[0])
  const ends = notes.map((e, j) => e.y - (stem[j] - stem[0]) * slope)
  let anchor = (up ? Math.min(...ends) : Math.max(...ends)) + sign * sp * 3.2
  anchor = Math.max(top - 8 * u - Math.min(0, delta), Math.min(anchor, top + .428 * h - Math.max(0, delta)))
  const at = x => anchor + (x - stem[0]) * slope
  for (let j = 0; j <= last; j++) line(c, stem[j], notes[j].y, stem[j], at(stem[j]), 1.65 * u)
  if (!last) {
    const n = flags(notes[0].d)
    if (n) glyph(c, stem[0] - .7, anchor, 0xe240 + 2 * (n - 1) + Number(!up), sp)
    return
  }
  line(c, stem[0], anchor, stem[last], anchor + delta, 4.8 * u)
  for (let j = 0; j <= last; j++) {
    if (flags(notes[j].d) !== 2) continue
    let stop
    if (j < last && flags(notes[j + 1].d) === 2) stop = stem[j + 1]
    else if (j && flags(notes[j - 1].d) === 2) continue
    else stop = stem[j] + (j === 0 || (notes[j].k % 2 === 0 && j < last) ? 12 : -12) * u
    line(c, stem[j], at(stem[j]) - sign * .83 * sp, stop, at(stop) - sign * .83 * sp, 4.2 * u)
  }
}

function drawRhythm(c, row, bar, g, right) {
  const { u, numberY } = g
  const size = 27 * u
  const groups = []
  const step = bar.meter[1] === 8 && bar.meter[0] % 3 === 0 && bar.meter[0] > 3 ? 6 : 4
  const beat = e => Math.floor(e.k / step)
  for (let j = 0; j < row.length; j++) {
    const e = row[j]
    const { d, digit, x, octave } = e
    const prev = row[j - 1], next = row[j + 1]
    const before = prev && beat(prev) === beat(e)
    const after = next && beat(next) === beat(e)
    text(c, x, numberY, digit.slice(-1), size)
    if (digit.length > 1) glyph(c, x - 21 * u, numberY + 3 * u, digit[0] === '♭' ? 0xe260 : 0xe262, 7.6 * u)
    if (d === 3 || d === 6) dot(c, x + 14 * u, numberY, 2 * u)
    if (d >= 8) {
      const advance = Math.min(26 * u, ((next?.x ?? right) - x) / (d / 4))
      for (let k = 1; k < Math.floor(d / 4); k++) {
        text(c, x + k * advance, numberY, e.p == null ? '0' : '–', 21 * u)
      }
    }
    for (let k = 0; k < flags(d); k++) {
      const a = before && flags(prev.d) > k ? (x + prev.x) / 2 : x - 12 * u
      const b = after && flags(next.d) > k ? (x + next.x) / 2 : x + 12 * u
      const y = numberY + (14 + 4 * k) * u
      line(c, a, y, b, y, 1.6 * u)
    }
    for (let k = 0; k < Math.abs(octave); k++) {
      const off = octave > 0 ? -15 - 5 * k : 14.7 + 4 * flags(d) + 5 * k
      dot(c, x, numberY + off * u, 1.82 * u)
    }
    if (e.p == null || d === 16) continue
    if (before && prev.p != null && flags(prev.d) && flags(d)) groups.at(-1).push(e)
    else groups.push([e])
  }
  for (const notes of groups) drawBeams(c, notes, g)
}

function laneGeometry(part, notes, key, h, u, top, count) {
  // Keep the whole staff legible when the pitch range extends outside it.
  // Printed octave marks do not transpose the absolute pitch in the header.
  let base = clefs[part.clef] ?? clefs.treble
  const high = Math.max(...notes), low = Math.min(...notes)
  let shift = 0
  while (high - base > 10 && low - base >= 3) { base += 7; shift++ }
  while (low - base < -4 && high - base <= 3) { base -= 7; shift-- }
  const extra = Math.max(0, (high - base - 8) / 2)
  const depth = Math.max(0, (base - low) / 2)
  const sp = Math.min(11.3 * u, (.46 * h - 3) / (4 + extra + depth))
  const staff = top + extra * sp + (count < 4 ? h * .07 : 0)
  const numberY = top + (count === 4 ? ({ treble: 89, treble8: 82, bass: 80 }[part.clef] ?? 85) : .565 * h)
  return { key, h, u, top, base, shift, sp, staff, numberY }
}

const signSteps = [[2, .5, 2.5, 1, 3, 1.5, 3.5], [0, 1.5, -.5, 1, 2.5, .5, 2]]

function drawLane(c, score, layout, part, voice, top, h, u, start, end) {
  const lead = 156
  const lane = []
  const count = score.parts.length
  const key = layout[0].bar.key
  const pitches = layout.flatMap(({ bar }) => bar.rows[voice].filter(e => e.p).map(e => e.pos))
  const g = laneGeometry(part, pitches, key, h, u, top, count)
  const { base, shift, sp, staff, numberY } = g
  const bass = part.clef === 'bass'
  text(c, 78, top + .17 * h, part.id, 36 * u, teal, 'title', 120)
  text(c, 78, top + .43 * h, part.name, 25 * u, dark, 'label', 133)
  if (shift) text(c, 78, top + .65 * h, Math.abs(shift) === 1 ? (shift > 0 ? '8va' : '8vb') : shift + ' oct', 20, teal)
  if (voice + 1 < count) line(c, 24, top + h - 12, 134, top + h - 12, 1, '#cfdeDC')
  for (let j = 0; j < 5; j++) line(c, lead, staff + j * sp, end, staff + j * sp, 1.25, '#254549')
  line(c, lead, staff, lead, staff + 4 * sp, 2)
  glyph(c, lead + 5, staff + (bass ? 1 : 3) * sp, bass ? 0xe062 : 0xe050, sp)
  if (part.clef === 'treble8') text(c, lead + 1.7 * sp, staff + 6.25 * sp, '8', 14 * u)
  for (let j = 0; j < Math.abs(key.count); j++) {
    const pos = signSteps[Number(key.count > 0)][j] + Number(bass)
    glyph(c, lead + (42 + 13 * j) * u, staff + pos * sp, key.count > 0 ? 0xe262 : 0xe260, sp)
  }
  let meter = layout[0].bar.meter
  meter.forEach((n, j) => text(c, start - 19 * u, staff + sp * (1 + 2 * j), n, sp * 2.46, ink, 'label', 32 * u))
  for (const { bar, left, right, points } of layout) {
    if (String(meter) !== String(bar.meter)) {
      meter = bar.meter
      meter.forEach((n, j) => text(c, left + 12, staff + sp * (1 + 2 * j), n, sp * 2.2, ink, 'label', 21))
    }
    line(c, right, staff, right, staff + sp * 4, 2)
    if (bar.index === score.bars.length - 1) line(c, right - 6, staff, right - 6, staff + 4 * sp, 4)
    const accidental = new Map()
    const row = bar.rows[voice].map(raw => {
      const x = Math.round(points[raw.k])
      const y = Math.round(staff + sp * (raw.p ? 4 - (raw.pos - base) / 2 : 2))
      const e = { ...raw, x, y, top, bottom: Math.round(top + h * .92), numberY, u, sp }
      drawHead(c, e, g, accidental)
      return e
    })
    drawRhythm(c, row, bar, g, right)
    lane.push(...row)
  }
  for (let i = 0; i < lane.length; i++) {
    const e = lane[i], prev = lane[i - 1], next = lane[i + 1]
    e.left = prev ? (e.x + prev.x) / 2 : start
    e.right = next ? (e.x + next.x) / 2 : end
    const pad = Math.min(e.x - e.left, e.right - e.x)
    if (e.tie) {
      const side = e.y < staff + 3 * sp ? 1 : -1
      const x = prev ? prev.x + .7 * sp : e.x - 2.2 * sp
      const stop = e.x - .7 * sp
      const y = e.y + side * .75 * sp
      c.beginPath()
      c.moveTo(x, y)
      c.quadraticCurveTo((x + stop) / 2, y + side * sp, stop, y)
      c.strokeStyle = ink
      c.lineWidth = 2
      c.stroke()
    }
    const lyricY = top + .821 * h
    text(c, e.x, lyricY, e.lyric.replace(/-$/, ''), 26 * u, ink, 'lyric', Math.max(14, 2 * pad - 6))
    if (next && e.lyric.endsWith('-')) text(c, e.right, lyricY, '-', 18 * u, dark, 'lyric')
    c.font = font('lyric', 27 * u)
    e.half = Math.min(88, Math.max(28, c.measureText(e.lyric).width / 2 + 10))
  }
  return lane
}

// Coordinates use the 1920 × 1080 video for both screen and print drawing.
// Positions returned for hit testing are a separate copy from the source,
// so PDF generation can run while the preview is playing.
export function drawSystem(c, score, group, compact = false) {
  const count = score.parts.length
  const h = [0, compact ? 325 : 494, 285, 198, 151][count]
  const u = Math.min(1.55, h / 151)
  const top = compact && count === 1 ? 480 : 480 + Math.floor((604 - h * count) / 2)
  const start = 156 + (78 + 13 * Math.abs(group[0].key.count)) * u
  const end = 1882
  const layout = columns(c, group, start, end, u)
  text(c, 80, 442, '1 = ' + group[0].numberedKey.name, 25, teal)
  for (const { bar, left, right, points } of layout) {
    const label = bar.num === '0' ? '弱起' : '第 ' + bar.num + ' 小节'
    text(c, left + 5, 432, label, 22, '#436866', 'label', right - left - 8, 'left')
    bar.chords.forEach(([k, name], j) => {
      const until = points[bar.chords[j + 1]?.[0]] ?? right
      text(c, points[k] - 9, top - 25, name.replace('m7b5', 'ø7'), 23 * u, teal, 'label', until - points[k] - 2, 'left')
    })
  }
  return score.parts.map((part, i) => drawLane(c, score, layout, part, i, top + i * h, h, u, start, end))
}
