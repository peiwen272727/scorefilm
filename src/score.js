import { beatAt, indexAt, systems } from './notation.js'
import { drawSystem, dark, line, teal, text } from './staff.js'
import { makePDF } from './score-pdf.js'

const W = 1920, H = 1080, SW = 736, SH = 414
const bg = '#0A3437', pale = '#A8D9D1', sun = '#FFD262', paper = '#FCFEFA'
const orange = '#D34217', rest = '#3B7575'

let musicFont
async function ensureBravura() {
  if (!musicFont) {
    const url = new URL('./Bravura.otf', import.meta.url)
    const face = new FontFace('ScoreFilmBravura', 'url("' + url.href + '")')
    musicFont = face.load().then(loaded => document.fonts.add(loaded)).catch(() => {
      musicFont = undefined
      throw new Error('无法载入乐谱字体，请检查网络后重试。')
    })
  }
  await musicFont
}

function clock(t, fraction = false) {
  const tenths = Math.floor(Math.max(0, t) * 10 + 1e-6)
  const pad = n => String(n).padStart(2, '0')
  return pad(Math.floor(tenths / 600)) + ':' + pad(Math.floor(tenths / 10) % 60)
    + (fraction ? '.' + tenths % 10 : '')
}

function roundRect(c, x, y, w, h, r, color) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  c.fillStyle = color
  c.fill()
}

const center = (count, v) => Math.round(772 + (v + .5) * 1110 / count)

function drawBackdrop(c, layout, group) {
  const { score, title, status, duration } = layout
  const parts = score.parts
  const satb = parts.map(p => p.id).join('') === 'SATB'
  c.fillStyle = bg
  c.fillRect(SW, 0, W - SW, SH)
  c.fillStyle = '#fff'
  c.fillRect(0, SH, W, H - SH)
  text(c, 780, 46, title, 46, paper, 'title', 691, 'left')
  text(c, 1872, 46, '现场原声   /   ' + (satb ? '混声四部对谱' : '同步对谱'), 27, pale, 'label', 370, 'right')
  for (const y of [86, 301]) line(c, 778, y, 1876, y, 2, '#426969')
  const col = 1110 / parts.length
  parts.forEach((part, v) => {
    const x = center(parts.length, v)
    text(c, x, 122, part.id + '   ' + part.name, 28, pale, 'label', col - 12)
    if (v) line(c, x - col / 2, 115, x - col / 2, 275, 2, '#406B6A')
  })
  text(c, 1876, 380, clock(duration), 24, pale, 'label', 103, 'right')
  text(c, 1873, 338, status, 24, pale, 'regular', 163, 'right')
  return drawSystem(c, score, group)
}

function highlight(c, count, v, note) {
  const { x, y, top, bottom, half } = note
  const sound = note.p != null
  const color = sound ? orange : rest
  const l = Math.round(Math.max(x - half, note.left + 1))
  const r = Math.round(Math.min(x + half, note.right - 1))
  c.globalCompositeOperation = 'multiply'
  c.fillStyle = sound ? '#FFE19A' : '#DCECEB'
  c.fillRect(l, top - 9, r - l, bottom - top + 9)
  c.globalCompositeOperation = 'source-over'
  c.strokeStyle = color
  c.fillStyle = color
  c.beginPath()
  if (sound) {
    const short = note.numberY - y < 22
    const rx = count === 4 ? (short ? 13 : 14) : 16
    const ry = count === 4 ? (short ? 9 : 13) : 14
    c.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI)
    c.lineWidth = short ? 3 : 4
  } else {
    c.roundRect(x - 13, y - 21, 31, 42, 7)
    c.lineWidth = 3
  }
  c.stroke()
  c.fillRect(l, bottom - 3, r - l, 4)
  c.beginPath()
  c.moveTo(x - 8, top - 11)
  c.lineTo(x + 8, top - 11)
  c.lineTo(x, top - 2)
  c.fill()
  const cx = center(count, v)
  text(c, cx, 192, note.name, note.p ? 58 : 45, sound ? sun : pale, 'label', 1110 / count - 20)
  const lyric = note.lyric || (note.tie ? '延音' : note.p ? '简谱 ' + note.digit : '—')
  text(c, cx, 261, lyric, 39, sound ? paper : pale, 'title', 1110 / count - 22)
  return { x, y, rest: !sound }
}

function transport(c, bar, t, duration) {
  const beat = beatAt(bar, t), [num, den] = bar.meter
  const label = bar.num === '0' ? '弱起' : '第 ' + bar.num + ' 小节'
  text(c, 782, 339, label, 29, paper, 'label', 174, 'left')
  text(c, 1008, 339, num + '/' + den, 26, pale)
  const step = Math.min(89, 430 / num)
  for (let j = 0; j < num; j++) {
    roundRect(c, 1087 + j * step, 332, step * .76, 13, 7, j === beat - 1 ? sun : '#416D6D')
  }
  text(c, 1595, 339, '第 ' + beat + ' 拍', 25, sun)
  text(c, 782, 382, clock(t, true), 24, paper, 'label', 115, 'left')
  roundRect(c, 905, 377, 864, 10, 5, '#426969')
  roundRect(c, 905, 377, Math.max(9, 864 * t / duration), 10, 5, sun)
}

function layer() {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  return canvas.getContext('2d')
}

export async function createScore(score) {
  await ensureBravura()
  const groups = systems(score)
  const duration = groups.at(-1).at(-1).end
  const starts = groups.map(group => group[0].start)
  const title = score.title || '音乐对谱'
  const status = { draft: '自动初稿', arranged: '听写改编', reviewed: '听写校订' }[score.status] || '自动初稿'
  const layout = { score, title, status, duration }
  const bgLayer = layer(), live = layer()
  let current = -1, lanes, clocks, active, markers

  // Hold only one system and one highlighted image in memory. Individual
  // frames reuse them until the next attack, rest, or page change.
  function paint(ctx, time) {
    const t = Math.max(0, Math.min(Number(time) || 0, duration))
    const page = indexAt(starts, t)
    const group = groups[page]
    if (current !== page) {
      lanes = drawBackdrop(bgLayer, layout, group)
      clocks = lanes.map(row => row.map(note => note.t))
      current = page
      active = null
    }
    const selection = clocks.map(times => indexAt(times, t))
    if (!active || selection.some((idx, v) => active[v] !== idx)) {
      live.drawImage(bgLayer.canvas, 0, 0)
      markers = selection.map((idx, v) => highlight(live, lanes.length, v, lanes[v][idx]))
      active = selection
    }
    const bar = group.find(b => t < b.end) || group.at(-1)
    // The transparent window preserves any source already drawn by the caller.
    ctx.save()
    ctx.globalCompositeOperation = 'source-over'
    ctx.drawImage(live.canvas, 0, 0)
    transport(ctx, bar, t, duration)
    ctx.restore()
    return markers
  }

  const perPage = score.parts.length === 1 ? 3 : 2
  const pages = Math.ceil(groups.length / perPage)
  function drawPage(canvas, page, scale) {
    canvas.width = Math.round(1980 * scale)
    canvas.height = Math.round(1399 * scale)
    const c = canvas.getContext('2d')
    c.scale(scale, scale)
    c.fillStyle = 'white'
    c.fillRect(0, 0, 1981, 1400)
    text(c, 30, 34, title, 31, dark, 'title', 1400, 'left')
    text(c, 1950, 34, status + '     ' + (page + 1) + ' / ' + pages, 22, teal, 'label', 480, 'right')
    line(c, 30, 59, 1950, 59, 1.5, teal)
    const block = 1332 / perPage
    const start = page * perPage
    groups.slice(start, start + perPage).forEach((group, i) => {
      c.save()
      c.translate(30, 64 + i * block - SH)
      drawSystem(c, score, group, true)
      c.restore()
    })
    return canvas
  }

  function sheet(index = 0) {
    const page = Math.max(0, Math.min(pages - 1, Math.floor(index)))
    return drawPage(document.createElement('canvas'), page, .75)
  }

  function pdf(progress, signal) {
    return makePDF(pages, drawPage, progress, signal)
  }

  return { paint, pdf, pages, sheet, duration }
}
