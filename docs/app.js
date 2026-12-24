const $ = (id) => document.getElementById(id);
const show = (element, on = true) => { element.hidden = !on; };

// What to read aloud: about 5 to 8 seconds of speech, which suits the model best.
const LANGUAGES = {
  en: { name: 'English', scripts: [
    'The morning train was late again, so I bought a coffee, sat by the window and watched the rain.',
    'My neighbour grows tomatoes on her balcony, and every August she leaves a bag of them at our door.',
    'We took the wrong road out of town, but it led us to the best little bakery I have ever found.'],
    text: "Hello! I recorded one short sentence, and now my phone can read anything in my voice. It cost me $0 and took about 2 minutes." },
  fr: { name: 'Français', scripts: ["Le train du matin était encore en retard, alors j'ai pris un café et j'ai regardé la pluie tomber."],
    text: "Bonjour ! J'ai enregistré une seule phrase, et mon téléphone peut maintenant tout lire avec ma voix." },
  de: { name: 'Deutsch', scripts: ['Der Zug am Morgen kam wieder zu spät, also holte ich mir einen Kaffee und schaute in den Regen.'],
    text: 'Hallo! Ich habe nur einen Satz aufgenommen, und jetzt liest mein Handy alles mit meiner Stimme vor.' },
  es: { name: 'Español', scripts: ['El tren de la mañana llegó tarde otra vez, así que compré un café y me senté a mirar la lluvia.'],
    text: '¡Hola! Grabé una sola frase y ahora mi teléfono puede leer cualquier texto con mi voz.' },
  it: { name: 'Italiano', scripts: ['Il treno del mattino era di nuovo in ritardo, così ho preso un caffè e ho guardato la pioggia.'],
    text: 'Ciao! Ho registrato una sola frase e adesso il mio telefono legge qualsiasi testo con la mia voce.' },
  pt: { name: 'Português', scripts: ['O trem da manhã atrasou de novo, então comprei um café e fiquei olhando a chuva pela janela.'],
    text: 'Olá! Gravei uma única frase e agora meu telefone consegue ler qualquer texto com a minha voz.' },
  ko: { name: '한국어', scripts: ['아침 기차가 또 늦어서 커피를 한 잔 사 들고 창가에 앉아 비가 내리는 모습을 바라보았습니다.'],
    text: '안녕하세요! 문장 하나만 녹음했는데, 이제 제 휴대폰이 제 목소리로 글을 읽어 줍니다.' },
};
const BUILT_IN = {
  amelia: { name: 'Amelia', language: 'en', transcript: 'It is part of the National Underground Railroad Network' },
  oscar: { name: 'Oscar', language: 'en', transcript: 'Bitcoin mining can be done with graphics cards' },
};
const LONGEST = 15, SHORTEST = 3;   // seconds of recording

function problem(message) {
  $('problem').textContent = message;
  show($('problem'), !!message);
  if (message) $('problem').scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// ---- the engine, in its Worker ----

let worker, asked = 0, ready = null;
const replies = new Map(), listeners = {};

function ask(type, args = {}, transfer = []) {
  const id = ++asked;
  worker.postMessage({ type, id, ...args }, transfer);
  return new Promise((resolve, reject) => replies.set(id, { resolve, reject }));
}

function startWorker() {
  worker = new Worker('engine-worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.type !== 'reply') return listeners[data.type]?.(data);
    const { resolve, reject } = replies.get(data.id);
    replies.delete(data.id);
    if (data.error) reject(new Error(data.error)); else resolve(data.result);
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    const error = new Error(`The engine stopped${event.message ? `: ${event.message}` : ''}. Reload the page to try again.`);
    replies.forEach(({ reject }) => reject(error));
    replies.clear();
    problem(error.message);
  };
}

// More threads than fast cores make phones slower, not faster.
const threads = Math.max(1, Math.min(4, Math.ceil((navigator.hardwareConcurrency || 4) / 2)));
const megabytes = (n) => `${Math.round(n / 1e6)} MB`;

listeners.progress = ({ loaded, total }) => {
  $('bar').value = loaded / total;
  $('loaded').textContent = `${megabytes(loaded)} of ${megabytes(total)}`;
};
listeners.starting = () => {
  $('bar').removeAttribute('value');
  $('loaded').textContent = 'Starting the model…';
};

function getModel() {
  return ready ??= (async () => {
    problem('');
    show($('download'), false);
    show($('loading'));
    try {
      if (!worker) startWorker();
      await ask('load', { threads });
      localStorage.setItem('downloaded', '1');
      navigator.storage?.persist?.();
      show($('loading'), false);
      $('get-title').textContent = 'The voice model is ready';
      $('get-note').textContent = 'It is kept on this device for next time.';
      $('say').disabled = false;
    } catch (error) {
      ready = null;
      $('bar').value = 0;
      show($('loading'), false);
      show($('download'));
      problem(error.message);
      throw error;
    }
  })();
}
$('download').onclick = () => getModel().catch(() => {});

// ---- recording ----

let take = null, recording = null, script = 0;
const context = () => {
  const c = context.it ??= new AudioContext();
  if (c.state !== 'running') c.resume();
  return c;
};
// iPhones mute web audio with the ring switch unless the page says it is playing media.
const session = (type) => { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* not there */ } };

function drawWave(levels, live) {
  const canvas = $('wave'), ratio = devicePixelRatio || 1, width = canvas.clientWidth, height = 64;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const g = canvas.getContext('2d'), style = getComputedStyle(document.documentElement);
  g.scale(ratio, ratio);
  const bars = Math.floor(width / 5);
  g.fillStyle = style.getPropertyValue('--line');
  g.fillRect(0, height / 2 - 0.5, width, 1);
  if (!levels.length) return;
  const picked = live ? levels.slice(-bars) : Array.from({ length: bars }, (_, i) => {
    const from = Math.floor(i * levels.length / bars), to = Math.max(from + 1, Math.floor((i + 1) * levels.length / bars));
    return Math.max(...levels.slice(from, to));
  });
  g.fillStyle = style.getPropertyValue(live ? '--red' : '--wave');
  picked.forEach((level, i) => {
    const h = Math.max(2, Math.min(1, Math.sqrt(level) * 1.25) * height);
    g.fillRect(i * 5, (height - h) / 2, 3, h);
  });
}

const peak = (pcm) => { let p = 0; for (const v of pcm) p = Math.max(p, Math.abs(v)); return p; };

function wavOf(pieces, rate) {
  const n = pieces.reduce((sum, p) => sum + p.length, 0), view = new DataView(new ArrayBuffer(44 + n * 2));
  const tag = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); tag(8, 'WAVEfmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, n * 2, true);
  let at = 44;
  for (const piece of pieces) for (const v of piece) { view.setInt16(at, Math.max(-1, Math.min(1, v)) * 32767, true); at += 2; }
  return new Blob([view], { type: 'audio/wav' });
}

function setTake(samples, rate) {
  const seconds = samples.length / rate, size = Math.ceil(rate / 50), levels = [];
  for (let i = 0; i < samples.length; i += size) levels.push(peak(samples.subarray(i, i + size)));
  drawWave(levels, false);
  $('clock').textContent = `${seconds.toFixed(1)} s`;
  if (seconds < SHORTEST) return problem('That was too short. Read the whole sentence aloud, then stop the recording.');
  if (peak(samples) < 0.02) return problem('That was almost silent. Check that the right microphone is on, move closer and try again.');
  take = { samples, rate };
  URL.revokeObjectURL($('review').src);
  $('review').src = URL.createObjectURL(wavOf([samples], rate));
  show($('take'));
  show($('trained'), false);
  show($('stages'), false);
}

async function startRecording() {
  problem('');
  stopSpeaking();
  $('review').pause();
  session('play-and-record');
  let stream;
  try {
    // The phone's own clean-up changes how a voice sounds, so ask for the plain microphone.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
  } catch (error) {
    session('playback');
    return problem(error.name === 'NotAllowedError'
      ? 'The microphone is blocked. Allow it for this site in your browser settings, or upload a recording instead.'
      : 'No microphone was found. You can upload a recording instead.');
  }
  const c = context();
  await (startRecording.module ??= c.audioWorklet.addModule('recorder.js'));
  const source = c.createMediaStreamSource(stream), node = new AudioWorkletNode(c, 'recorder', { numberOfOutputs: 0 });
  const pieces = [], levels = [];
  let samples = 0, loudest = 0, since = 0;
  recording = { stop() {
    recording = null;
    source.disconnect();
    node.port.onmessage = null;
    stream.getTracks().forEach((t) => t.stop());
    session('playback');
    $('mic').classList.remove('on');
    $('mic').lastElementChild.textContent = 'Record again';
    const all = new Float32Array(samples);
    pieces.reduce((at, p) => (all.set(p, at), at + p.length), 0);
    setTake(all, c.sampleRate);
  } };
  node.port.onmessage = ({ data }) => {
    pieces.push(data);
    samples += data.length;
    since += data.length;
    loudest = Math.max(loudest, peak(data));
    if (since < c.sampleRate / 25) return;
    levels.push(loudest);
    loudest = since = 0;
    drawWave(levels, true);
    $('clock').textContent = `${(samples / c.sampleRate).toFixed(1)} s`;
    if (samples / c.sampleRate >= LONGEST) recording?.stop();
  };
  source.connect(node);
  take = null;
  show($('take'), false);
  show($('stages'), false);
  show($('trained'), false);
  $('mic').classList.add('on');
  $('mic').lastElementChild.textContent = 'Stop recording';
}
$('mic').onclick = () => (recording ? recording.stop() : startRecording());

const ownWords = () => !$('words').hidden;
function setScript() {
  const { scripts } = LANGUAGES[$('language').value];
  $('script').textContent = scripts[script % scripts.length];
  show($('other'), scripts.length > 1 && !ownWords());
}
function useOwnWords(on, text = '') {
  show($('words'), on);
  show($('script'), !on);
  $('how').textContent = on ? 'Speak for 5 to 8 seconds, and write down exactly what is said:' : 'Somewhere quiet, read this aloud the way you normally talk:';
  $('own').textContent = on ? 'Read a sentence instead' : 'Use my own words';
  if (on) $('transcript').value = text;
  setScript();
}
$('own').onclick = () => useOwnWords(!ownWords());
$('other').onclick = () => { script++; setScript(); };
$('language').onchange = () => { script = 0; setScript(); };
$('pick').onclick = () => $('upload').click();
$('upload').onchange = async () => {
  const [chosen] = $('upload').files;
  $('upload').value = '';
  if (!chosen) return;
  problem('');
  try {
    const audio = await context().decodeAudioData(await chosen.arrayBuffer());
    if (audio.duration > 20) return problem('That recording is longer than 20 seconds. Trim it to the clearest 5 to 8 seconds and upload it again.');
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((v, i) => { mono[i] += v / audio.numberOfChannels; });
    if (!ownWords()) useOwnWords(true);
    setTake(mono, audio.sampleRate);
  } catch { problem("This browser can't read that file. Try a WAV, MP3 or M4A recording."); }
};
$('consent').onchange = () => { $('train').disabled = !$('consent').checked; };

// ---- training: the model encodes the recording once, and the result is the voice ----

const stage = (name) => {
  let state = 'done';
  for (const li of $('stages').children) {
    if (li.dataset.stage === name) state = 'now';
    li.className = state;
    if (state === 'now') state = '';
  }
};
const WARNINGS = [[1, 'There was under 3 seconds of speech, so it may sound less like you.'], [2, 'The recording is long, so speech will start more slowly.'],
  [4, 'There may be a noise right at the start or end.'], [8, 'Some words may not match the text.']];

$('train').onclick = async () => {
  const transcript = ownWords() ? $('transcript').value.trim() : $('script').textContent, language = $('language').value;
  if (!transcript) { problem('Write down every word said in the recording: the model needs both.'); return $('transcript').focus(); }
  problem('');
  stopSpeaking();
  $('review').pause();
  $('train').disabled = $('mic').disabled = true;
  show($('trained'), false);
  show($('stages'));
  try {
    stage('wait');
    await getModel();
    stage('listen');
    const samples = take.samples.slice();
    const { voice: bytes, warnings, ms } = await ask('clone', { samples, rate: take.rate, transcript, language }, [samples.buffer]);
    stage('ready');
    mine = { bytes, transcript, language };
    await keepMine();
    inUse = null;
    listVoices('mine');
    $('speech-language').value = language;
    suggest();
    await useVoice();
    stage('');
    const advice = WARNINGS.filter(([bit]) => warnings & bit).map(([, text]) => text);
    $('trained').textContent = [`Your voice is ready. Training took ${(ms / 1000).toFixed(1)} seconds.`, ...advice, ...(advice.length ? ['Recording again may help.'] : [])].join(' ');
    show($('trained'));
    $('speak').scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (error) {
    show($('stages'), false);
    problem(error.message);
  }
  $('mic').disabled = false;
  $('train').disabled = !$('consent').checked;
};

// ---- voices: mine stays on this device ----

let mine = null, inUse = null;
const SHELF = 'my-voice';

async function keepMine() {
  try { await (await caches.open(SHELF)).put('voice', new Response(new Blob([mine.bytes]), { headers: { 'x-voice': encodeURIComponent(JSON.stringify({ transcript: mine.transcript, language: mine.language })) } })); } catch { /* used for this visit only */ }
}
async function findMine() {
  try {
    const kept = await (await caches.open(SHELF)).match('voice');
    if (kept) mine = { bytes: new Uint8Array(await kept.arrayBuffer()), ...JSON.parse(decodeURIComponent(kept.headers.get('x-voice'))) };
  } catch { /* nothing kept */ }
}
function listVoices(chosen) {
  $('voice').replaceChildren(...(mine ? [new Option('My voice', 'mine')] : []), ...Object.entries(BUILT_IN).map(([id, v]) => new Option(v.name, id)));
  $('voice').value = chosen;
  show($('forget'), !!mine);
}
async function useVoice() {
  const id = $('voice').value;
  if (inUse === id) return;
  const voice = id === 'mine' ? mine : BUILT_IN[id];
  voice.bytes ??= new Uint8Array(await (await fetch(`voices/${id}.mtv`)).arrayBuffer());
  await ask('voice', { bytes: voice.bytes, transcript: voice.transcript, language: voice.language });
  inUse = id;
}
$('forget').onclick = async () => {
  stopSpeaking();
  await caches.delete(SHELF);
  mine = null;
  if (inUse === 'mine') inUse = null;
  listVoices('amelia');
  show($('trained'), false);
  $('status').textContent = 'Your voice was deleted from this device.';
};

// ---- speaking ----

const RATE = 24000;
let runs = 0, now = null;

function suggest() {
  const typed = $('text').value.trim();
  if (!typed || Object.values(LANGUAGES).some((l) => l.text === typed)) $('text').value = LANGUAGES[$('speech-language').value].text;
}
$('speech-language').onchange = suggest;

// One request speaks at most 30 s, so go sentence by sentence: that also starts sooner.
function sentencesOf(text, language) {
  const split = (s, by) => [...new Intl.Segmenter(language, { granularity: by }).segment(s)].map((x) => x.segment);
  const out = [];
  for (const paragraph of text.split(/\n+/)) {
    const sentences = 'Segmenter' in Intl ? split(paragraph, 'sentence') : paragraph.match(/[^.!?…]+[.!?…]*\s*/g) || [];
    for (let s of sentences) {
      while (s.length > 260) {
        const cut = Math.max(s.lastIndexOf(', ', 240), s.lastIndexOf('; ', 240)), at = cut > 80 ? cut + 1 : (s.lastIndexOf(' ', 240) + 1 || 240);
        out.push(s.slice(0, at));
        s = s.slice(at);
      }
      // a word or two on their own sound clipped: join them to what came before
      if (out.length && s.trim().length < 12 && out.at(-1).length < 200) out[out.length - 1] += s; else out.push(s);
    }
  }
  return out.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

// Plays pieces as they are made. It waits at the start for as long as this device needs so as not to run dry.
class Player {
  constructor(expected) { this.c = context(); this.expected = expected; this.began = performance.now(); this.pieces = []; this.made = 0; this.map = []; this.waiting = []; this.nodes = new Set(); this.at = 0; }
  push(pcm) {
    this.first ??= performance.now();
    this.pieces.push(pcm);
    this.made += pcm.length / RATE;
    this.waiting.push(pcm);
    const took = (performance.now() - this.began) / 1000, speed = this.made / Math.max(took, 0.05);
    const left = Math.max(0, this.expected - this.made);
    if (this.playing || this.made > 0.35 + left * Math.max(0, 1.1 - speed)) this.flush();
  }
  flush() {
    if (!this.playing) $('status').textContent = '';
    this.playing = true;
    for (const pcm of this.waiting.splice(0)) {
      const buffer = this.c.createBuffer(1, pcm.length, RATE), node = this.c.createBufferSource();
      buffer.copyToChannel(pcm, 0);
      node.buffer = buffer;
      node.connect(this.c.destination);
      const when = Math.max(this.at, this.c.currentTime + (this.at ? 0.02 : 0.08));
      node.start(when);
      this.map.push({ when, offset: this.scheduled || 0, length: buffer.duration });
      this.scheduled = (this.scheduled || 0) + buffer.duration;
      this.at = when + buffer.duration;
      this.nodes.add(node);
      node.onended = () => this.nodes.delete(node);
    }
  }
  position() {   // in seconds of speech
    const t = this.c.currentTime;
    let p = 0;
    for (const { when, offset, length } of this.map) if (t >= when) p = offset + Math.min(length, t - when);
    return p;
  }
  over() { return this.c.currentTime >= this.at; }
  stop() { this.nodes.forEach((n) => { n.onended = null; n.stop(); }); this.nodes.clear(); }
}

listeners.sentence = ({ run }) => { if (now?.run === run) now.base = now.player.made; };
listeners.audio = ({ run, pcm }) => { if (now?.run === run) now.player.push(pcm); };
listeners.word = ({ run, word, start, end }) => {
  if (now?.run !== run) return;
  const span = document.createElement('span');
  span.textContent = word;
  $('spoken').append(span, ' ');
  now.words.push({ span, start: now.base + start, end: now.base + end });
};

function follow(mineNow) {
  if (now !== mineNow) return;
  const p = now.player.playing ? now.player.position() : -1;
  for (const { span, start, end } of now.words) span.className = p < start ? '' : p < end ? 'now' : 'said';
  if (now.finished && now.player.over()) return endSpeaking();
  requestAnimationFrame(() => follow(mineNow));
}

function endSpeaking() {
  now?.words.forEach(({ span }) => { span.className = 'said'; });
  now = null;
  $('say').textContent = 'Read it aloud';
}
function stopSpeaking() {
  if (!now) return;
  worker.postMessage({ type: 'stop', run: now.run });
  now.player.stop();
  endSpeaking();
  $('status').textContent = '';
}

$('say').onclick = async () => {
  if (now) return stopSpeaking();
  const language = $('speech-language').value, sentences = sentencesOf($('text').value, language);
  if (!sentences.length) return $('text').focus();
  problem('');
  $('review').pause();
  session('playback');
  const letters = sentences.join(' ').length, player = new Player(letters * (language === 'ko' ? 0.16 : 0.065));
  const it = now = { run: ++runs, player, words: [], base: 0, finished: false };
  $('say').textContent = 'Stop';
  $('status').textContent = 'Getting ready to speak…';
  $('spoken').replaceChildren();
  show($('spoken'));
  show($('save'), false);
  try {
    await useVoice();
    if (now !== it) return;
    player.began = performance.now();
    follow(it);
    const { ms } = await ask('speak', { run: it.run, sentences, language });
    if (now !== it) return;
    player.flush();
    it.finished = true;
    const speed = player.made / (ms / 1000);
    $('status').textContent = `${player.made.toFixed(1)} seconds of speech, made on this device in ${(ms / 1000).toFixed(1)} seconds (${speed.toFixed(1)} times real time).`;
    URL.revokeObjectURL($('save').href);
    $('save').href = URL.createObjectURL(wavOf(player.pieces, RATE));
    show($('save'));
  } catch (error) {
    if (now === it) { player.stop(); endSpeaking(); }
    $('status').textContent = '';
    problem(error.message);
  }
};

// ---- start ----

for (const id of ['language', 'speech-language']) $(id).append(...Object.entries(LANGUAGES).map(([code, { name }]) => new Option(name, code)));
const theirs = navigator.language?.slice(0, 2);
if (LANGUAGES[theirs]) $('language').value = $('speech-language').value = theirs;
await findMine();
if (mine) $('speech-language').value = mine.language;
listVoices(mine ? 'mine' : 'amelia');
setScript();
suggest();
drawWave([], false);
addEventListener('resize', () => { if (!recording && !take) drawWave([], false); });
$('consent').checked = false;

if (!window.crossOriginIsolated) {
  $('download').disabled = true;
  const cannotRun = () => problem("This browser can't run the voice model. If you opened this link inside another app, open it in Safari or Chrome instead, and not in a private window.");
  if (!('serviceWorker' in navigator) || sessionStorage.getItem('reloaded')) cannotRun();
  else window.noThreads?.then((refused) => refused && cannotRun());
} else if (localStorage.getItem('downloaded')) getModel().catch(() => {});   // it is already on this device
