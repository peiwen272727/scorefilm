/**
 * Transcribe mono PCM in the browser. The pitch lattice uses real seconds.
 * Notation uses sixteenths; the two timelines remain separate through export.
 */
const RATE = 22050, FPS = 50, HOP = RATE / FPS;
const LOW = 28, WIDTH = 72, EPS = 1e-9;
const KEYS = 'C C# D Eb E F F# G Ab A Bb B'.split(' ');
const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
const sum = a => a.reduce((s, x) => s + x, 0);

function percentile(values, q) {
  const a = Float64Array.from(values).sort();
  const x = q * (a.length - 1), i = Math.floor(x);
  return a[i] + ((a[i + 1] ?? a[i]) - a[i]) * (x - i);
}

// A half-size complex FFT packs even and odd samples into one transform.
// Reuse its work buffers and Hann window across the entire recording.
function realFFT(n, window) {
  const m = n / 2, rev = new Int32Array(m);
  const re = new Float64Array(m), im = new Float64Array(m);
  const sin = new Float64Array(m), cos = new Float64Array(m);
  const bins = new Float64Array(m + 1);
  const hann = Float64Array.from({ length: window }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (window - 1)));
  for (let i = 0; i < m; ++i) {
    rev[i] = (rev[i >> 1] >> 1) | ((i & 1) * (m >> 1));
    sin[i] = Math.sin(Math.PI * i / m);
    cos[i] = Math.cos(Math.PI * i / m);
  }
  return function spectrum(signal, center) {
    const start = center - window / 2;
    for (let i = 0; i < m; ++i) {
      const j = i * 2, k = rev[i];
      re[k] = j < window ? (signal[start + j] ?? 0) * hann[j] : 0;
      im[k] = j < window ? (signal[start + j + 1] ?? 0) * hann[j + 1] : 0;
    }
    for (let half = 1; half < m; half *= 2) {
      const inc = m / half;
      for (let j = 0; j < m; j += half * 2) {
        for (let a = j, w = 0; a < j + half; ++a, w += inc) {
          const b = a + half;
          const x = re[b] * cos[w] + im[b] * sin[w];
          const y = im[b] * cos[w] - re[b] * sin[w];
          re[b] = re[a] - x; im[b] = im[a] - y;
          re[a] += x; im[a] += y;
        }
      }
    }
    bins[0] = Math.abs(re[0] + im[0]);
    bins[m] = Math.abs(re[0] - im[0]);
    for (let k = 1; k < m; ++k) {
      const j = m - k;
      const x = re[k] - re[j], y = im[k] + im[j];
      const r = re[k] + re[j] + cos[k] * y - sin[k] * x;
      const v = im[k] - im[j] - sin[k] * y - cos[k] * x;
      bins[k] = .5 * Math.sqrt(r * r + v * v);
    }
    return bins;
  };
}

function harmonicEstimator() {
  // Sample each partial with a small vibrato tolerance, then discount likely
  // harmonics of stronger low voices. Silence and broadband noise get little weight.
  const bins = new Int32Array(WIDTH * 15);
  for (let i = 0; i < bins.length; ++i) {
    const midi = LOW + Math.floor(i / 15) + (i % 3 - 1) * .23;
    const harmonic = Math.floor(i / 3) % 5 + 1;
    bins[i] = Math.round(440 * 2 ** ((midi - 69) / 12) * harmonic * 8192 / RATE);
  }
  const amps = new Float64Array(WIDTH * 5);
  const shifts = [12, 19, 24, 28, 31], weights = [.45, .29, .18, .12, .1];
  return function estimate(spec, pitch, offset) {
    let peak = 0, energy = 0;
    for (let i = 0; i < spec.length; ++i) {
      if (i >= 12 && i < 1000) peak = Math.max(peak, spec[i]);
      energy += spec[i] * spec[i];
    }
    const weight = clamp((peak / Math.sqrt(energy + EPS) - .045) * 8, 0, 1);
    for (let i = 0; i < amps.length; ++i) {
      const b = i * 3;
      amps[i] = Math.max(spec[bins[b]] || 0, spec[bins[b + 1]] || 0, spec[bins[b + 2]] || 0);
    }
    for (let p = 0; p < WIDTH; ++p) {
      const i = p * 5, f = amps[i];
      const overtone = .8 * amps[i + 1] + .55 * amps[i + 2] + .35 * amps[i + 3] + .25 * amps[i + 4];
      let value = .65 * f + .35 * Math.sqrt(f * overtone);
      for (let h = 0; h < shifts.length && shifts[h] <= p; ++h) {
        value -= .83 * Math.min(f, amps[i - shifts[h] * 5] * weights[h]);
      }
      pitch[offset + p] = weight * clamp(value / (peak + EPS), 0, 1);
    }
  };
}

function measure(pcm, count, report) {
  const pitch = new Float32Array(count * WIDTH);
  const db = new Float32Array(count), flux = new Float32Array(count);
  const short = realFFT(1024, 1024), long = realFFT(8192, 4096);
  const history = [new Float32Array(235), new Float32Array(235)];
  const estimate = harmonicEstimator();
  for (let t = -2; t < count; ++t) {
    const center = t * HOP;
    const recent = short(pcm, center), earlier = history[t & 1];
    let rise = 0;
    for (let k = 3; k < 235; ++k) {
      const x = Math.sqrt(recent[k]);
      rise += Math.max(0, x - earlier[k]);
      earlier[k] = x;
    }
    if (t < 0) continue;
    let energy = 0;
    for (let k = Math.max(center - 512, 0); k < Math.min(center + 512, pcm.length); ++k) {
      energy += pcm[k] * pcm[k];
    }
    db[t] = 10 * Math.log10(energy / 1024 + 1e-12);
    flux[t] = rise / 232;
    if (db[t] > -96) estimate(long(pcm, center), pitch, t * WIDTH);
    if (t % 100 === 0) report(.02 + .34 * t / count);
  }
  return { pitch, db, flux };
}

// All three ORT files and Basic Pitch are served from this site's own paths.
// The spectral path above also works when SIMD or model loading is unavailable.
async function loadModel() {
  const folder = new URL('./ort/', import.meta.url);
  const moduleURL = new URL('ort.wasm.min.mjs', folder).href;
  const ort = await import(moduleURL);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = folder.href;
  ort.env.logLevel = 'error';
  const response = await fetch(new URL('./assets/nmp.onnx', import.meta.url));
  if (!response.ok) throw new Error('Cannot load pitch model');
  const session = await ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), {
    executionProviders: ['wasm']
  });
  return { ort, session };
}

async function blendNeural(model, pcm, pitch, attacks, report) {
  const { session, ort } = model;
  const count = pitch.length / WIDTH;
  // Give each Basic Pitch window 30 frames of context at each end.
  // Interpolate the 256-sample network steps back onto exact 20 ms timestamps.
  const window = 43844, stride = 112 * 256;
  const windows = Math.ceil((Math.floor((count - 1) * HOP / 256) + 2) / 112);
  const notes = new Float32Array(pitch.length);
  try {
    for (let first = 0; first < windows; first += 4) {
      const n = Math.min(4, windows - first);
      const data = new Float32Array(window * n);
      for (let w = 0; w < n; ++w) {
        const start = (first + w) * stride - 30 * 256;
        if (start < pcm.length) data.set(pcm.subarray(Math.max(0, start), start + window), w * window + Math.max(0, -start));
      }
      const input = new ort.Tensor('float32', data, [n, window, 1]);
      const outputs = await session.run({ [session.inputNames[0]]: input });
      const onset = outputs['StatefulPartitionedCall:2'].data;
      const note = outputs['StatefulPartitionedCall:1'].data;
      for (let i = 0; i < n * 112; ++i) {
        const frame = first * 112 + i;
        const base = (Math.floor(i / 112) * 172 + 30 + i % 112) * 88 + LOW - 21;
        // Near a boundary a network frame can influence both adjacent samples.
        for (let t = Math.ceil((frame - 1) * 256 / HOP); t < count && t * HOP < (frame + 1) * 256; ++t) {
          const weight = 1 - Math.abs(t * HOP / 256 - frame);
          for (let j = 0; j < WIDTH; ++j) {
            notes[t * WIDTH + j] += weight * note[base + j];
            attacks[t * WIDTH + j] += weight * onset[base + j];
          }
        }
      }
      input.dispose();
      for (const tensor of Object.values(outputs)) tensor.dispose();
      report(.37 + .43 * (first + n) / windows);
    }
    for (let i = 0; i < pitch.length; ++i) {
      pitch[i] = .45 * pitch[i] + .55 * 1.42 * Math.max(0, notes[i] - .1);
    }
  } finally {
    await session.release();
  }
}

function envelope(pitch, attacks, db, flux) {
  const gate = Math.max(-92, percentile(db, .93) - 42);
  const scale = percentile(flux, .96) + EPS;
  const onset = new Float32Array(db.length);
  for (let t = 0; t < db.length; ++t) {
    const gain = clamp((db[t] - gate) / 10, 0, 1);
    let peak = .22;
    for (let i = t * WIDTH; i < (t + 1) * WIDTH; ++i) {
      pitch[i] *= gain;
      peak = Math.max(peak, attacks[i]);
    }
    onset[t] = clamp(.8 * flux[t] / scale + 1.25 * (peak - .22), 0, 2.5);
  }
  return onset;
}

function estimateKey(pitch) {
  const histogram = new Float64Array(12);
  for (let i = 0; i < pitch.length; ++i) histogram[(LOW + i) % 12] += pitch[i] ** 1.5;
  const profile = [1, -.6, .71, -.6, .86, .65, -.6, .97, -.6, .85, -.55, .59];
  const scores = KEYS.map((_, i) => histogram.reduce((s, v, j) => s + v * profile[(12 + j - i) % 12], 0));
  return KEYS[scores.indexOf(Math.max(...scores))];
}

function estimateTempo(onset) {
  const mean = sum(onset) / onset.length;
  const centered = onset.map(x => x - mean);
  const ac = new Float64Array(246);
  for (let lag = 0; lag < ac.length; ++lag) {
    let total = 0;
    for (let i = lag; i < centered.length; ++i) total += centered[i] * centered[i - lag];
    ac[lag] = total;
  }
  let best = .04, tempo = 100;
  for (let i = 300; i < 1220; ++i) {
    const lag = i / 20;
    let value = 0;
    for (let j = 1; j <= 4; ++j) {
      const x = lag * j, a = Math.floor(x);
      value += [1, .58, .44, .31][j - 1] * (ac[a] + (ac[a + 1] - ac[a]) * (x - a));
    }
    const score = value / (ac[0] + EPS) * Math.exp(-1.45 * Math.log(lag / 28) ** 2);
    if (score > best) {
      best = score;
      tempo = Math.round(600 * FPS / lag) / 10;
    }
  }
  return tempo;
}

function beatsOf(onset, duration, bpm) {
  const period = FPS * 60 / bpm;
  const strength = onset.map((x, i) => .6 * x + .2 * ((onset[i - 1] || 0) + (onset[i + 1] || 0)));
  const baseline = percentile(strength, .5);
  const lo = Math.max(2, Math.floor(period * .76)), hi = Math.ceil(period * 1.28);
  const penalty = Float32Array.from({ length: hi + 1 }, (_, lag) => 28 * Math.log(lag / period) ** 2);
  const best = new Float64Array(onset.length);
  const prev = new Int32Array(onset.length).fill(-1);
  for (let i = 0; i < onset.length; ++i) {
    let value = -Infinity, parent = -1;
    for (let lag = lo; lag <= hi && lag <= i; ++lag) {
      const s = best[i - lag] - penalty[lag];
      if (s > value) { value = s; parent = i - lag; }
    }
    if (value > 0 || i >= period) {
      best[i] = value;
      prev[i] = parent;
    }
    best[i] += clamp(strength[i] - baseline, 0, 1.4);
  }
  let end = Math.max(0, best.length - Math.round(period));
  for (let i = end + 1; i < best.length; ++i) if (best[i] > best[end]) end = i;
  const peaks = [];
  for (let i = end; i >= 0; i = prev[i]) peaks.push(i / FPS);
  peaks.reverse();
  const margin = Math.min(.1, .22 * period / FPS);
  if (peaks[0] < margin || duration - peaks[0] < margin) peaks[0] = 0;
  if (peaks.length > 1 && duration - peaks.at(-1) < margin) peaks.pop();
  return peaks;
}

function divide(peaks, duration, bpm, beats) {
  const tick = 60 / (bpm * 4);
  const times = [0], lengths = [];
  function split(end, count) {
    const start = times.at(-1);
    for (let k = 1; k < count; ++k) times.push(start + (end - start) * k / count);
    times.push(end);
  }
  if (peaks[0] > 0) {
    const size = clamp(Math.round(peaks[0] / tick), 1, 4 * beats);
    split(peaks[0], size);
    lengths.push(size);
  }
  let measure = 0;
  peaks.forEach((start, i) => {
    const last = i === peaks.length - 1, end = last ? duration : peaks[i + 1];
    const count = last ? clamp(Math.round((end - start) / tick), 1, 4) : 4;
    split(end, count);
    measure += count;
    if ((i + 1) % beats === 0 || last) {
      lengths.push(measure);
      measure = 0;
    }
  });
  return { times, lengths };
}

function slices(times, pitch, attacks, db, onset) {
  const slots = [];
  for (let i = 0; i < times.length - 1; ++i) {
    const t = times[i], dt = times[i + 1] - t;
    const center = Math.min(onset.length - 1, Math.round(t * FPS));
    const lo = Math.max(0, Math.round((t - dt * .42) * FPS));
    const hi = Math.min(onset.length - 1, Math.round((t + dt * .42) * FPS));
    let best = -Infinity, index = center;
    for (let j = lo; j <= hi; ++j) {
      const value = onset[j] - .085 * Math.abs(j - t * FPS);
      if (value > best) { best = value; index = j; }
    }
    const last = Math.min(db.length - 1, index + 5);
    let fading = last - index >= 2 && db[last] < db[index] - 12;
    for (let j = index + 1; fading && j <= last; ++j) fading = db[j] - db[j - 1] < 1.4;
    const pulse = fading ? 0 : onset[index];
    const actual = pulse > Math.max(.18, onset[center] + .03) ? index / FPS : t;
    const a = Math.min(db.length - 1, Math.round((t + dt * .17) * FPS));
    const b = Math.min(db.length, Math.max(a + 1, Math.round((t + dt * .91) * FPS)));
    const dbMid = percentile(db.subarray(a, b), .5);
    const silent = dbMid < -92 || (fading && dbMid < -65);
    const recover = dbMid - Math.min(...db.subarray(Math.max(0, index - 3), index + 1)) > 3.2;
    const strengths = new Float32Array(WIDTH);
    const repeated = new Uint8Array(WIDTH);
    const starts = new Float64Array(WIDTH).fill(actual);
    let max = 0;
    for (let p = 0; p < WIDTH && !silent; ++p) {
      let s = 0, floor = Infinity, attack = 0, at = center;
      for (let j = a; j < b; ++j) s += pitch[j * WIDTH + p];
      s /= b - a;
      for (let j = Math.max(0, index - 3); j <= index; ++j) floor = Math.min(floor, pitch[j * WIDTH + p]);
      for (let j = lo; j <= hi; ++j) {
        if (attacks[j * WIDTH + p] > attack) { attack = attacks[j * WIDTH + p]; at = j; }
      }
      strengths[p] = s;
      max = Math.max(max, s);
      repeated[p] = s > 1.5 * floor + .025 || attack > .38 || recover;
      if (!fading && attack > .38 && Math.abs(at - t * FPS) >= 1.1) starts[p] = at / FPS;
    }
    const options = [];
    const threshold = Math.max(.1, max * .24);
    for (let p = 0; p < WIDTH; ++p) {
      const s = strengths[p];
      if (s >= threshold && s > (strengths[p - 1] || 0) && s >= (strengths[p + 1] || 0)) options.push(p);
    }
    options.sort((x, y) => strengths[y] - strengths[x]);
    options.length = Math.min(6, options.length);
    options.sort((x, y) => y - x);
    slots.push({ pulse, actual, t, strengths, max, options, repeated, starts });
  }
  return slots;
}

// Enumerate descending, non-crossing voice assignments including rests. An
// absent voice is cheaper than fabricating a chord from uncertain harmonics.
function assignments(k, n) {
  const rows = [], row = Array(n);
  function place(v, start) {
    if (v === n) { rows.push(row.slice()); return; }
    row[v] = -1;
    place(v + 1, start);
    for (let i = start; i < k; ++i) {
      row[v] = i;
      place(v + 1, i + 1);
    }
  }
  place(0, 0);
  return rows;
}

function separate(slots, n, report) {
  const means = [[], [62], [67, 50], [69, 60, 49], [71, 63, 55, 47]][n];
  const scales = [[], [100], [23, 23], [18, 14, 18], [15, 11, 11, 15]][n];
  const layouts = new Map();
  let previous = [];
  for (let j = 0; j < slots.length; ++j) {
    const { strengths, max, options, pulse } = slots[j];
    const k = options.length;
    if (!layouts.has(k)) layouts.set(k, assignments(k, n));
    const states = [], gate = Math.max(.11, max * .26);
    const transition = clamp(1.25 - pulse * .55, .45, 1.2);
    for (const layout of layouts.get(k)) {
      const pitches = new Array(n).fill(0);
      let reward = 0, prev = null, best = -Infinity;
      for (let v = 0; v < n; ++v) {
        if (layout[v] === -1) continue;
        const p = options[layout[v]];
        pitches[v] = p + LOW;
        reward += strengths[p] - gate - .16 * ((pitches[v] - means[v]) / scales[v]) ** 2;
      }
      for (const old of previous) {
        let cost = 0;
        for (let v = 0; v < n; ++v) {
          const d = Math.abs(pitches[v] - old.pitches[v]);
          if (d) cost += d >= 28 ? .16 : .11 + .018 * Math.min(d, 12);
        }
        const score = old.score - cost * transition;
        if (score > best) { best = score; prev = old; }
      }
      states.push({ pitches, score: reward + (prev ? best : 0), prev });
    }
    previous = states.sort((a, b) => b.score - a.score).slice(0, 48);
    if (j % 80 === 0) report(.84 + .14 * j / slots.length);
  }
  const path = [];
  for (let state = previous[0]; state; state = state.prev) path.push(state.pitches);
  return path.reverse();
}

function partsOf(path, n) {
  const ids = ['', 'M', 'HL', 'HML', 'SATB'][n];
  const labels = [[], ['旋律'], ['高声部', '低声部'], ['高声部', '中声部', '低声部'], ['女高音', '女低音', '男高音', '男低音']][n];
  return labels.map((name, v) => {
    const notes = path.map(row => row[v]).filter(Boolean);
    const clef = n === 4 ? ['treble', 'treble', 'treble8', 'bass'][v] :
      notes.length && percentile(notes, .5) < 56 ? 'bass' : 'treble';
    return { id: ids[v], name, clef };
  });
}

function notate(path, slots, lengths, times, beats, onset) {
  const threshold = Math.max(.27, percentile(onset, .84));
  const n = path[0].length;
  let offset = 0;
  return lengths.map((length, j) => {
    const start = times[offset], end = times[offset + length];
    const bar = { start, end, lanes: [], grid: times.slice(offset, offset + length + 1) };
    if (length !== 4 * beats) bar.ticks = length;
    if (!j && length < 4 * beats && lengths.length > 1) {
      bar.num = '0';
      bar.pickup_offset = 4 * beats - length;
    } else if (lengths[0] < 4 * beats && lengths.length > 1) bar.num = String(j);
    for (let v = 0; v < n; ++v) {
      const row = [];
      for (let tick = 0; tick < length; ++tick) {
        const i = offset + tick, p = path[i][v], slot = slots[i];
        let tie = false;
        if (i && path[i - 1][v] === p) {
          const struck = p && slot.pulse >= threshold && (slot.repeated[p - LOW] || (n === 1 && slot.pulse > 1.35 * threshold));
          if (tick && !struck) continue;
          tie = !!p && !struck;
        }
        let time = tick && slot.pulse >= threshold * .7 ? (p ? slot.starts[p - LOW] : slot.actual) : slot.t;
        if (tick && (time <= row.at(-1)[2] + .012 || time >= end)) time = slot.t;
        row.push([tick, p || null, time, '', ...(tie ? [true] : [])]);
      }
      bar.lanes.push(row);
    }
    offset += length;
    return bar;
  });
}

export async function transcribe(pcm, duration, options = {}, report = () => {}) {
  if (!(pcm instanceof Float32Array) || !pcm.length || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('没有可供分析的音轨，请选择带声音的视频。');
  }
  const beats = Number(options.beats ?? 4), fixed = Number(options.bpm);
  if (!Number.isInteger(beats) || beats < 1 || beats > 16) throw new Error('每小节拍数应为 1 至 16 的整数。');
  if (fixed && (fixed < 20 || fixed > 300)) throw new Error('速度范围为每分钟 20 至 300 拍。');
  const count = Math.ceil(duration * FPS);
  const pending = options.neural === false ? null : loadModel().catch(() => null);
  const { pitch, flux, db } = measure(pcm, count, report);
  if (!db.some(level => level > -95)) throw new Error('音轨中没有可辨认的声音。');
  const attacks = new Float32Array(pitch.length);
  let backend = 'spectrum';
  report(.37);
  const model = await pending;
  if (model) {
    try {
      await blendNeural(model, pcm, pitch, attacks, report);
      backend = 'spectrum+basic-pitch';
    } catch {
      attacks.fill(0);
    }
  }
  report(.81);
  const onset = envelope(pitch, attacks, db, flux);
  const bpm = fixed || estimateTempo(onset);
  const key = options.tonic && options.tonic !== 'auto' ? options.tonic : estimateKey(pitch);
  const { times, lengths } = divide(beatsOf(onset, duration, bpm), duration, bpm, beats);
  const slots = slices(times, pitch, attacks, db, onset);
  const active = slots.map(s => s.options.length).filter(Boolean);
  if (!active.length) throw new Error('未检测到稳定音高，请换用旋律更清楚的演奏或演唱录音。');
  const n = !options.parts || options.parts === 'auto' ? clamp(Math.floor(percentile(active, .75)), 1, 4) : Number(options.parts);
  if (!Number.isInteger(n) || n < 1 || n > 4) throw new Error('请选择一至四个声部。');
  const path = separate(slots, n, report);
  if (!path.some(row => row.some(Boolean))) throw new Error('无法辨认旋律，请换用更清楚的录音。');
  const score = {
    title: options.title || '音乐练习', key, bpm, meter: [beats, 4], status: 'draft', backend,
    parts: partsOf(path, n), bars: notate(path, slots, lengths, times, beats, onset)
  };
  report(1);
  return score;
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = async ({ data }) => {
    try {
      const score = await transcribe(data.pcm, data.duration, data.options, progress => self.postMessage({ progress }));
      self.postMessage({ score });
    } catch (error) {
      self.postMessage({ error: error.message || '无法分析该音轨。' });
    }
  };
}
