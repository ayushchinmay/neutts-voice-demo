// Runs the built engine in Node: opens the models, clones a voice from a recording and speaks with it.
//   node engine/test.mjs MODELS_DIR CLIP.wav "what the clip says" ["text to speak"] [out.wav] [threads]
import fs from 'node:fs';
import path from 'node:path';
import createNeuTTS from '../docs/engine/neutts-web.js';

const [dir, clip, transcript, text = 'Hello! This is my cloned voice, running entirely inside a web browser.',
  out = 'out.wav', threads = '4'] = process.argv.slice(2);

const RATE = 24000, waiting = new Map(), pieces = [], words = [];
let nextId = 1, firstAudio = 0, m;
setInterval(() => {}, 1000);   // Node doesn't wait for the engine's threads by itself

const heap = new WebAssembly.Memory({ initial: 4096, maximum: 16384, shared: true });
m = await createNeuTTS({
  wasmMemory: heap,
  poolSize: Number(threads) + 5,
  onDone(id, status, error, warnings, ms) {
    const message = error ? m.UTF8ToString(error) : '';
    if (error) m._free(error);
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    status ? reject(new Error(`${message} (status ${status})`)) : resolve({ warnings, ms });
  },
  onAudio(id, ptr, n) {
    firstAudio ||= performance.now();
    pieces.push(Float32Array.from(new Float32Array(heap.buffer, ptr, n)));
    m._free(ptr);
  },
  onWord(id, index, word, start, end) { words.push([m.UTF8ToString(word), start, end]); m._free(word); },
});

function call(name, ...args) {
  const id = nextId++, strings = [];
  const raw = args.map((a) => (typeof a === 'string' ? (strings.push(m.stringToNewUTF8(a)), strings.at(-1)) : a));
  const promise = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  m['_nw_' + name](id, ...raw);
  strings.forEach((p) => m._free(p));
  return promise;
}

function readWav(file) {
  const b = fs.readFileSync(file);
  let at = 12, fmt, data;
  while (at + 8 <= b.length) {
    const tag = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4);
    if (tag === 'fmt ') fmt = { channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (tag === 'data') data = b.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size & 1);
  }
  if (fmt.bits !== 16) throw new Error('the test reads 16-bit WAV files');
  const n = Math.floor(data.length / 2 / fmt.channels), pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) for (let c = 0; c < fmt.channels; c++) pcm[i] += data.readInt16LE((i * fmt.channels + c) * 2) / 32768 / fmt.channels;
  return { pcm, rate: fmt.rate };
}

function writeWav(file, pcm) {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(pcm.length * 2, 40);
  pcm.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  fs.writeFileSync(file, b);
}

try {
  const mount = (name) => m.FS.writeFile('/' + name, fs.readFileSync(path.join(dir, name)));
  mount('neutts-backbone-q8_0.gguf'); mount('neutts-decoder-q8_0.gguf');
  console.log('open  ', Math.round((await call('open', '/neutts-backbone-q8_0.gguf', '/neutts-decoder-q8_0.gguf', '/data', Number(threads))).ms), 'ms');
  m.FS.unlink('/neutts-backbone-q8_0.gguf'); m.FS.unlink('/neutts-decoder-q8_0.gguf');

  mount('neutts-voice-encoder-q8_0.gguf');
  const { pcm, rate } = readWav(clip), ptr = m._malloc(pcm.length * 4);
  new Float32Array(heap.buffer, ptr, pcm.length).set(pcm);
  const made = await call('clone', '/neutts-voice-encoder-q8_0.gguf', ptr, pcm.length, rate, transcript, 'en', '/me.mtv');
  console.log('clone ', Math.round(made.ms), 'ms for', (pcm.length / rate).toFixed(1), 's of recording, warnings', made.warnings,
    ', voice file', m.FS.stat('/me.mtv').size, 'bytes');
  await call('voice', '/me.mtv', transcript, 'en');

  const start = performance.now();
  const { ms } = await call('speak', text, 'en', 0);
  const total = pieces.reduce((n, p) => n + p.length, 0), audio = new Float32Array(total);
  pieces.reduce((at, p) => (audio.set(p, at), at + p.length), 0);
  writeWav(out, audio);
  console.log('speak ', Math.round(ms), 'ms for', (total / RATE).toFixed(2), 's of audio, RTF', (ms / 1000 / (total / RATE)).toFixed(2),
    ', first audio', Math.round(firstAudio - start), 'ms, words', words.length);
  console.log('memory', Math.round(heap.buffer.byteLength / 1e6), 'MB');
  process.exit(total > RATE / 2 && words.length ? 0 : 1);
} catch (e) {
  console.error('FAILED:', e.message);
  process.exit(1);
}
