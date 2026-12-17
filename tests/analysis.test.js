import test from 'node:test';
import assert from 'node:assert/strict';
import { transcribe } from '../src/analysis-worker.js';

function synth(beats, seconds) {
  const rate = 22050, length = Math.round(seconds * rate);
  const pcm = new Float32Array(length * beats.length);
  beats.forEach((notes, i) => {
    for (let k = 0; k < length; ++k) {
      const t = k / rate;
      const amp = Math.min(1, t * 500) * Math.min(1, Math.max((seconds - .008 - t) * 40, 0));
      for (const note of notes) {
        const a = 2 * Math.PI * 440 * 2 ** ((note - 69) / 12) * t;
        pcm[i * length + k] += .12 * amp * (Math.sin(a) + .45 * Math.sin(2 * a) + .28 * Math.sin(3 * a));
      }
    }
  });
  return pcm;
}

test('detects a scale, repeated pitch, interior silence and final release', async () => {
  const notes = [60,60,62,64,65,67,69,71,72,null,71,69,67,65,64,62,60,null];
  const pcm = synth(notes.map(p => p ? [p] : []), .5);
  const score = await transcribe(pcm, 9, { neural: false });
  assert.equal(score.key, 'C');
  assert.equal(score.bpm, 120);
  assert.equal(score.parts.length, 1);
  const row = score.bars.flatMap(b => b.lanes[0]);
  assert.deepEqual(row.map(e => e[1]), notes);
  row.forEach((e, i) => assert.ok(Math.abs(e[2] - i * .5) < .065));
  assert.equal(score.bars.at(-1).end, 9);
});

test('separates four voices across bar changes without merging repeated chords', async () => {
  const chords = Array(4).fill([[72,64,55,48],[72,64,55,48],[74,65,59,50],[76,67,60,48]]).flat();
  const score = await transcribe(synth(chords, .6), 9.6, { neural: false });
  assert.equal(score.bpm, 100);
  assert.deepEqual(score.parts.map(p => p.id), ['S','A','T','B']);
  for (let v = 0; v < 4; ++v) {
    const events = score.bars.flatMap(b => b.lanes[v]);
    assert.deepEqual(events.map(e => e[1]), chords.map(c => c[v]));
  }
});

test('rejects silence without inventing notes', async () => {
  await assert.rejects(transcribe(new Float32Array(22050), 1, { neural: false }), /声音/);
});
