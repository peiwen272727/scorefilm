// A time on a staff is measured in sixteenths. Each part also keeps its
// actual entry times, which can differ even for rhythmically identical notes.
const fifths = 'Cb Gb Db Ab Eb Bb F C G D A E B F# C#'.split(' ')
const natural = [0, 2, 4, 5, 7, 9, 11]
const digits = ['1', '♯1', '2', '♭3', '3', '4', '♯4', '5', '♭6', '6', '♭7', '7']
const values = [16, 12, 8, 6, 4, 3, 2, 1]
const modulo = (x, n) => ((x % n) + n) % n
export const flags = d => d === 1 ? 2 : d === 2 || d === 3 ? 1 : 0
export const clefs = { treble: 30, treble8: 23, bass: 18 }

export function keyInfo(value) {
  let key = String(value || 'C').replace('♯', '#').replace('♭', 'b')
  key = { 'G#': 'Ab', 'D#': 'Eb', 'A#': 'Bb' }[key] || key
  const count = fifths.includes(key) ? fifths.indexOf(key) - 7 : 0
  const alt = Array(7).fill(0)
  const order = count > 0 ? [3, 0, 4, 1, 5, 2, 6] : [6, 2, 5, 1, 4, 0, 3]
  for (let i = 0; i < Math.abs(count); i++) alt[order[i]] = Math.sign(count)
  return { name: fifths[7 + count], root: modulo(7 * count, 12), count, alt }
}

function pitchInfo(p, key, numberedKey) {
  if (p == null) return { name: '休止', digit: '0', octave: 0 }
  if (!p) return { name: '喊声', digit: '×', octave: 0 }
  const delta = p - 60 - numberedKey.root
  const digit = digits[modulo(delta, 12)]
  const octave = Math.floor(delta / 12)
  // Prefer pitches inside the key signature; show natural signs as needed.
  let best = Infinity, pos, alt
  for (let i = 0; i < 7; i++) {
    const oct = Math.round((p - natural[i]) / 12)
    const a = p - natural[i] - 12 * oct
    if (Math.abs(a) > 1) continue
    const penalty = (a === key.alt[i] ? 0 : 3) + Math.abs(a)
      + Number((key.count < 0 && a > 0) || (key.count >= 0 && a < 0))
    if (penalty < best) {
      best = penalty
      pos = (oct - 1) * 7 + i
      alt = a
    }
  }
  const name = 'CDEFGAB'[modulo(pos, 7)] + ['b', '', '#'][alt + 1] + Math.floor(pos / 7)
  return { name, digit, octave, pos, alt }
}

export function indexAt(times, t) {
  let lo = 0, hi = times.length
  while (lo < hi) {
    const k = (lo + hi) >>> 1
    if (times[k] <= t) lo = k + 1
    else hi = k
  }
  return Math.max(0, lo - 1)
}

function beatGrid(lanes, n, end) {
  const main = lanes.reduce((a, b) => b.length > a.length ? b : a)
  const times = []
  for (let j = 0; j < main.length; j++) {
    const [tick, , onset] = main[j]
    const [stop, , until] = main[j + 1] || [n, null, end]
    for (let k = tick; k < stop; k++) {
      times.push(onset + (until - onset) * (k - tick) / (stop - tick))
    }
  }
  times.push(end)
  return times
}

export function beatAt(bar, t) {
  const [num, den] = bar.meter
  const tick = Math.min(bar.n - 1, indexAt(bar.grid, t))
  return Math.min(num, 1 + Math.floor((tick + (bar.pickup_offset || 0)) * den / 16))
}

function prepareBar(score, b, index) {
  const meter = b.meter || score.meter || [4, 4]
  const n = b.ticks ?? meter[0] * 16 / meter[1]
  const key = keyInfo(b.key || score.key)
  const numberedKey = score.number_key ? keyInfo(score.number_key) : key
  const chords = b.chords || []
  const positions = new Set(chords.map(([k]) => k))
  if (!Number.isInteger(n) || n < 1 || n > 128 || !(b.end > b.start)) {
    throw new Error('小节时值无效，请检查第 ' + (index + 1) + ' 小节。')
  }
  const lanes = score.parts.map((part, v) =>
    b.lanes[v]?.length ? b.lanes[v] : [[0, null, b.start]])
  const rows = lanes.map((lane, v) => {
    const row = []
    for (let i = 0; i < lane.length; i++) {
      const [tick, p, onset, lyric, tied] = lane[i]
      const [stop, , until] = lane[i + 1] || [n, null, b.end]
      if (!Number.isInteger(tick) || tick < 0 || stop <= tick || stop > n ||
          !Number.isFinite(onset) || (p != null && (!Number.isInteger(p) || p < 0 || p > 127))) {
        throw new Error('音符数据无效，请检查第 ' + (index + 1) + ' 小节。')
      }
      const info = pitchInfo(p, key, numberedKey)
      // Split unusual durations into legible tied values while retaining
      // the original attack index and a single lyric.
      for (let k = tick; k < stop;) {
        const d = values.find(length => length <= stop - k)
        if (!d) throw new Error('无法显示此音符的时值。')
        positions.add(k)
        row.push({
          ...info, p, k, d,
          t: onset + (until - onset) * (k - tick) / (stop - tick),
          tie: Boolean(p && (tied || k !== tick)),
          lyric: k === tick ? String(lyric || '') : '',
          origin: [index, v, i],
        })
        k += d
      }
    }
    return row
  })
  return {
    ...b, index, key, numberedKey, meter, n, chords, rows,
    num: String(b.num ?? index + 1),
    ticks: [...positions].sort((a, b) => a - b),
    grid: b.grid || beatGrid(lanes, n, b.end),
  }
}

export function systems(score) {
  if (!score.bars?.length || !score.parts?.length || score.parts.length > 4) {
    throw new Error('乐谱需包含一至四个声部和至少一个小节。')
  }
  const groups = []
  let group, count = 0
  score.bars.forEach((data, index) => {
    const b = prepareBar(score, data, index)
    const maxEvents = [0, 18, 20, 22, 25][score.parts.length]
    if (!group || b.break || group[0].key.name !== b.key.name ||
        group.length >= (group[0].n <= 4 ? 3 : 2) ||
        count + b.ticks.length > maxEvents) {
      group = []
      groups.push(group)
      count = 0
    }
    group.push(b)
    count += b.ticks.length
  })
  return groups
}
