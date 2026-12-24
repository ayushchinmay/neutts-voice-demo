// Owns the WebAssembly engine: downloads and keeps the model, and answers the page's requests.
import createNeuTTS from './engine/neutts-web.js';

const CACHE = 'neutts-mini-1-v1';
const PAUSE = 0.25;   // seconds between sentences
const pending = new Map();
let m, heap, nextId = 1, run = null, stopped = -1, manifest;

const send = (type, data = {}, transfer = []) => postMessage({ type, ...data }, transfer);

// ---- the model's files: in parts, so a phone that loses its connection repeats 8 MB and not 50 ----

async function part(url, size, onBytes) {
  const cache = await caches.open(CACHE).catch(() => null);
  const kept = await cache?.match(url);
  if (kept) {
    const bytes = new Uint8Array(await kept.arrayBuffer());
    if (bytes.length === size) { onBytes(size); return bytes; }
    await cache.delete(url);
  }
  for (let attempt = 0; ; attempt++) {
    let got = 0;
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      const bytes = new Uint8Array(size), reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (got + value.length > size) throw new Error('a file is larger than expected');
        bytes.set(value, got);
        got += value.length;
        onBytes(value.length);
      }
      if (got !== size) throw new Error('the connection closed early');
      await cache?.put(url, new Response(bytes)).catch(() => {});   // no room to keep it: use it this once
      return bytes;
    } catch (error) {
      onBytes(-got);
      if (attempt === 3) throw new Error(`The model didn't download: ${error.message}. Check your connection and try again.`);
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
    }
  }
}

async function file(name, onBytes) {
  const { size, parts } = manifest.files[name];
  const whole = new Uint8Array(size);
  let at = 0;
  const jobs = parts.map((p) => ({ url: `models/${p.name}`, size: p.size, at: (at += p.size) - p.size }));
  const next = async () => { for (let j; (j = jobs.shift());) whole.set(await part(j.url, j.size, onBytes), j.at); };
  await Promise.all([next(), next(), next()]);
  return whole;
}

// ---- the engine ----

// Some phones refuse to set aside a gigabyte of address space, so ask for less until one agrees.
function memory() {
  for (const mb of [1024, 768, 512]) {
    try { return new WebAssembly.Memory({ initial: 4096, maximum: mb * 16, shared: true }); } catch { /* next */ }
  }
  throw new Error("This device doesn't have enough free memory. Close other tabs and apps, then try again.");
}

function call(name, ...args) {
  const id = nextId++, strings = [];
  const raw = args.map((a) => {
    if (typeof a !== 'string') return a;
    strings.push(m.stringToNewUTF8(a));
    return strings.at(-1);
  });
  const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  promise.id = id;
  m[`_nw_${name}`](id, ...raw);
  strings.forEach((p) => m._free(p));
  return promise;
}

async function load({ threads }) {
  if (!manifest) {
    const response = await fetch('models/manifest.json', { cache: 'no-cache' }).catch(() => null);
    if (!response?.ok) throw new Error("The model's files can't be reached. Check your connection and try again.");
    manifest = await response.json();
  }
  const names = Object.keys(manifest.files), total = names.reduce((n, f) => n + manifest.files[f].size, 0);
  let loaded = 0, said = 0;
  const onBytes = (n) => {
    loaded += n;
    if (Date.now() - said > 100 || loaded === total) { said = Date.now(); send('progress', { loaded, total }); }
  };
  const [backbone, decoder] = await Promise.all([file('backbone', onBytes), file('decoder', onBytes)]);
  await file('encoder', onBytes);   // only kept for now: it is read when a voice is made

  send('starting');
  heap ??= memory();
  m ??= await createNeuTTS({
    wasmMemory: heap,
    poolSize: threads + 5,
    onDone(id, status, error, warnings, ms) {
      const message = error ? m.UTF8ToString(error) : '';
      if (error) m._free(error);
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      if (status) reject(new Error(message)); else resolve({ warnings, ms });
    },
    onAudio(id, ptr, n) {
      const pcm = new Float32Array(n);
      pcm.set(new Float32Array(heap.buffer, ptr, n));
      m._free(ptr);
      if (run !== null && run > stopped) send('audio', { run, pcm }, [pcm.buffer]);
    },
    onWord(id, index, text, start, end) {
      const word = m.UTF8ToString(text);
      m._free(text);
      if (run !== null && run > stopped) send('word', { run, word, start, end });
    },
  });
  m.FS.writeFile('/backbone.gguf', backbone);
  m.FS.writeFile('/decoder.gguf', decoder);
  const { ms } = await call('open', '/backbone.gguf', '/decoder.gguf', '/data', threads);
  m.FS.unlink('/backbone.gguf');   // the engine has its own copy
  m.FS.unlink('/decoder.gguf');
  return { ms };
}

async function clone({ samples, rate, transcript, language }) {
  m.FS.writeFile('/encoder.gguf', await file('encoder', () => {}));
  try {
    const ptr = m._malloc(samples.length * 4);
    new Float32Array(heap.buffer, ptr, samples.length).set(samples);
    const made = await call('clone', '/encoder.gguf', ptr, samples.length, rate, transcript, language, '/new.mtv');
    return { ...made, voice: m.FS.readFile('/new.mtv') };
  } finally {
    m.FS.unlink('/encoder.gguf');
  }
}

async function voice({ bytes, transcript, language }) {
  m.FS.writeFile('/voice.mtv', bytes);
  return call('voice', '/voice.mtv', transcript, language);
}

async function speak({ run: id, sentences, language }) {
  run = id;
  let ms = 0;
  for (const text of sentences) {
    if (run <= stopped) break;
    send('sentence', { run });
    ms += (await call('speak', text, language, 0)).ms;
    // speech stops right after the last word: leave the pause a reader would
    if (run > stopped && text !== sentences.at(-1)) send('audio', { run, pcm: new Float32Array(24000 * PAUSE) });
  }
  return { ms };
}

const requests = { load, clone, voice, speak };
let queue = Promise.resolve();

onmessage = ({ data: { type, id, ...args } }) => {
  if (type === 'stop') {
    stopped = Math.max(stopped, args.run);
    m?._nw_stop(nextId);
    return;
  }
  queue = queue.then(() => requests[type](args)).then(
    (result) => send('reply', { id, result }),
    (error) => send('reply', { id, error: error?.message || String(error) }));
};
