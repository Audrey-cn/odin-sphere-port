import {preferences as prefs} from "./settings.js";
// Optional local ACB export. Stream long tracks, schedule short PCM cues against
// one Web Audio clock. No audio dependency may block entering a room.
const root = "../../data/web/audio/";
const effects = new Set(), buffers = new Map(), turns = new Map(), recent = new Map();
// Decoded short-cue cache is bounded: a full five-book run visits thousands of
// rooms and the old "samples used this session" policy grew without limit.
// Evicting a cache entry does not stop a source that already holds it.
const BUFFER_CACHE_MAX = 64, bufferOrder = [];
const counts = {};
let bank, music, speech, actor, voiceRequest, version = "", context, bus;
let score, ambience, locationHint = {}, mode = "auto", selection = {}, holdMusic = false;
let enabled = true, paused = false, unlocked = false, drama = false;
let generation = 0, loadId = 0, unavailable = false, samples = 0, lastCue;
let strides = new WeakMap();
const voiceCues=new Set(["hurt","ko","wake"]);
try { enabled = localStorage.getItem("odin.audio") !== "off"; } catch {}

let master;
const channels={}, shortMix={};
const inputs=new WeakMap();
export function applyMix() {
  if (master) {
    master.channelCount=prefs.output==="MONO"?1:2;
    for (const group of [channels,shortMix])
      for (const [key,node] of Object.entries(group)) node.gain.value=prefs[key]/100;
  }
  for (const stem of [music,ambience]) if (stem && !stem.input)
    stem.audio.volume=stem.volume*prefs[stem===music?"bgm":"se"]/100;
  if (speech && !inputs.has(speech)) speech.volume=prefs[voiceRequest.source==="event"?"drama":"voice"]/100;
}

// Keep the playback clock moving even at zero gain. Script cues follow it.
export function routeSpeech(track, group="drama") {
  if (inputs.has(track)) return;
  const c=ensure();
  if (c?.createMediaElementSource) {
    try {
      const input=c.createMediaElementSource(track);
      input.connect(channels[group]);
      inputs.set(track,input);
      return;
    } catch {}
  }
  track.volume=prefs[group]/100;
}

function audible() { return enabled && unlocked && !document.hidden; }

function syncStreams() {
  // The event stream is a master mix. Adding the stage score doubles music.
  const active = !paused && audible();
  for (const stem of [music, ambience]) {
    if (!stem) continue;
    if (!active || drama || holdMusic) stem.audio.pause();
    else startStream(stem);
  }
  if (!speech) return;
  if (!active || (drama && voiceRequest?.source !== "event")) speech.pause();
  else if (speech.paused && !speech.ended) speech.play().catch(() => {});
}

function clearEffects() {
  generation++;
  strides = new WeakMap();
  recent.clear();
  for (const source of effects) source.stop();
  effects.clear();
}

export async function configureAudio(character, bgm, V = "") {
  const id = ++loadId;
  actor = character;
  version = V;
  clearEffects();
  buffers.clear();
  bufferOrder.length=0;
  turns.clear();
  releaseMusic();
  holdMusic = false;
  score = undefined;
  selection = {};
  mode = normalizeMode(bgm ?? storedMode());
  stopVoice();
  bank = null;
  try {
    const data = await audioIndex("runtime", V);
    if (!data) return;
    if (id !== loadId) return;
    bank = data;
    // Original actor voice groups plus explicit group members in OTM.
    for (const character of Object.values(bank.actions?.actors||{})) {
      for (const name of [character.hurt,character.ko,character.wake]) voiceCues.add(name);
      for (const [,name] of character.attack) voiceCues.add(name);
    }
    for (const name of bank.actions?.common.aliceIdle||[]) voiceCues.add(name);
    // Scene text and the audio index load concurrently.
    if (voiceRequest) loadVoice();
    const pendingMap = audioIndex("bgm", V);
    warm();
    const map = await pendingMap;
    if (id !== loadId) return;
    score = map?.schema === "os-bgm@1" ? map : null;
    if (!["auto","off"].includes(mode) && !musicTracks().includes(mode)) mode = "auto";
    refreshMusic();
  } catch { /* audio pack is optional */ }
}

async function audioIndex(name, suffix) {
  try {
    const r = await fetch(root + name + ".json" + suffix);
    if (r.ok) return await r.json();
  } catch { /* independently optional */ }
  return null;
}

export function stopVoice() {
  voiceRequest = null;
  speech?.pause();
  inputs.get(speech)?.disconnect();
  speech = null;
}

function loadVoice() {
  const {source, id, frame} = voiceRequest;
  const file = bank?.[source]?.[id];
  if (typeof file !== "string") return;
  const track = speech = new Audio(root + file + version);
  routeSpeech(track,source==="event"?"drama":"voice");
  track.preload = "auto";
  if (frame > 0) track.currentTime = frame / 60;
  syncStreams();
}

export function narrate(id, frame = 0, source = "npc") {
  stopVoice();
  voiceRequest = {id, frame, source: source === "event" ? "event" : "npc"};
  if (bank) loadVoice();
}

export function enterDramaAudio(value, hold = false) {
  if (drama === value) return;
  drama = value;
  holdMusic = !value && hold;
  clearEffects();
  stopVoice();
  syncStreams();
}

export function pauseAudio(value) {
  paused = value;
  if (paused || !enabled) clearEffects();
  syncStreams();
}

export function soundEnabled() { return enabled; }
export function toggleAudio() {
  enabled = !enabled;
  try { localStorage.setItem("odin.audio", enabled ? "on":"off"); } catch {}
  pauseAudio(paused);
  if (enabled) { unlockAudio(); warm(); }
}

export function audioStatus() {
  return {enabled, loaded: !!bank, music: music?.audio.currentTime, voice: speech?.currentTime,
    voiceId: speech ? voiceRequest.id : null, ended: !!speech?.ended,
    duration: Number.isFinite(speech?.duration) ? speech.duration : undefined,
    playing: !!speech && !speech.paused, track: music?.audio.currentSrc?.split("/").pop(),
    musicId: music?.id, musicMode: mode, musicRole: selection.role, holdMusic,
    musicSource: selection.source, musicSlot: selection.slot, loop: music?.loop,
    musicPlaying: !!music && !music.audio.paused, ambience: ambience?.id,
    ambiencePlaying: !!ambience && !ambience.audio.paused,
    eventMix: drama && !!speech && !speech.paused,
    drama, samples, lastCue, effects: effects.size};
}

function ensure() {
  if (context || unavailable) return context;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    context = new AC({latencyHint: "interactive"});
    bus = context.createDynamicsCompressor();
    bus.threshold.value = -10;
    bus.ratio.value = 5;
    bus.attack.value = 0.003;
    bus.release.value = 0.14;
    master=context.createGain();
    master.channelCountMode="explicit";
    master.channelInterpretation="speakers";
    master.connect(context.destination);
    bus.connect(master);
    for (const key of ["se","voice"]) {
      const node=shortMix[key]=context.createGain();
      node.connect(bus);
    }
    for (const key of ["se","voice","bgm","drama"]) {
      const mix=channels[key]=context.createGain();
      mix.connect(master);
    }
    applyMix();
  } catch { unavailable = true; context = null; }
  return context;
}

export function unlockAudio() {
  unlocked = true;
  if (!enabled) return;
  syncStreams();
  const c = ensure();
  if (c && c.state !== "running") c.resume().catch(() => {});
}

export function musicTracks() { return Object.keys(bank?.bgm || {}); }

function storedMode() {
  try { return localStorage.getItem("odin.music"); } catch { return null; }
}

function normalizeMode(id) {
  return id==="off" || /^(?:BGM|AMB)\d\d$/.test(id) ? id : "auto";
}

export function musicMode() { return mode; }

export function selectMusic(bgm) {
  mode = normalizeMode(bgm);
  try { localStorage.setItem("odin.music", mode); } catch {}
  refreshMusic();
}

export function setMusicScene(scene = {}) {
  holdMusic = false;
  locationHint = scene;
  refreshMusic();
}

const regions = ["","Endelphia","Winterhorn","Nebulapolis","Valentine",
  "Titania","Elrit","Ringford","Volkenon"];

function chooseMusic() {
  if (mode !== "auto") return {source:"manual",role:mode,ids:mode==="off"?[]:[mode]};
  if (locationHint.boot) return {source:"RE",role:"boot",ids:[]};
  if (locationHint.library && !locationHint.books && ["BGM40","BGM63"].includes(locationHint.titleBgm))
    return {source:"RE",role:"title",ids:[locationHint.titleBgm]};
  if (locationHint.worldMap) return {source:"RE",role:"worldMap",ids:["BGM04"]};
  const {id,chapter,library,books,home,battle,exit,levelRaw,units} = locationHint;
  const n = Number(/^area(\d\d)/i.exec(id)?.[1]);
  const region = chapter?.split("_")[1] || regions[n>=51 && n<=58 ? n-50 :
    n>=10 && n<=17 ? n-9 : n];
  const stage = score?.chapters?.[actor]?.[chapter] || score?.areas?.[region];
  const role = library ? (books ? "books":"title") :
    n===30 ? "books" : n===36 ? "cafe" : n===37 ? "restaurant" :
    locationHint.village && n===40 ? "town" : home ? "home" : n===40 ? "town" : !battle ? (levelRaw===3 ? "rest":"field") :
    exit ? "boss" : levelRaw===1 ? "mid" : "battle";
  const finale=score?.finale?.[locationHint.finalBattle];
  const scripted=chapter==="Ragnarok"?finale?.[locationHint.prophecy?0:finale.length-1]:
    chapter==="Tutorial"?score?.tutorial?.[actor]?.[battle?"battle":"field"]:null;
  if (score?.pairs?.[scripted]) return {role,slot:scripted,ids:score.pairs[scripted],source:score.source};
  const slot = stage?.[role==="field" ? "rest" : role] || score?.special?.[role];
  const ids = score?.pairs?.[slot];
  const grid = score?.re?.[region];
  const last = chapter?.startsWith("7_");
  const column = last && role==="field" ? "lastField" :
    last && role==="battle" ? "lastBattle" : role;
  // OR and RE agree on rest, regular battle, chapter boss and home cues.
  // Use RE field/late variants. Ambience is the comparable OR slot's stem.
  const main = role==="mid" && [42,46,47,52,53,54,56].includes(units?.[0]?.classId)
    ? "BGM59" : grid?.[column];
  if (main && bank.bgm[main]) return {
    role, slot, ids:[main,ids?.[1]], source:"RE/"+column+"+OR/ambient"
  };
  if (ids?.length) return {role, slot, ids, source:score.source};
  // An older audio pack has the same cue names but may omit the SSB index.
  const fallback = {title:"BGM38",books:"BGM03",battle:"BGM12",mid:"BGM11",
    boss:"BGM13",cafe:"BGM23",restaurant:"BGM23",town:"BGM19"};
  return {role,source:"fallback",ids:[fallback[role] || "BGM03"]};
}

function disposeStem(stem) {
  if (!stem) return;
  const audio = stem.audio;
  audio.onended = audio.ontimeupdate = audio.onerror = null;
  audio.pause();
  stem.input?.disconnect();
  stem.gain?.disconnect();
  audio.removeAttribute("src");
  audio.load();
}

function releaseMusic() {
  disposeStem(music);
  disposeStem(ambience);
  music = ambience = null;
}

function startStream(stem) {
  if (!stem.audio.paused || stem.audio.error) return;
  // Keep long MP3s streamed. A gain node also works on browsers where the
  // media element volume is read-only. Do not alter system output levels.
  const c = ensure();
  if (!stem.input && c?.createMediaElementSource) {
    try {
      stem.input = c.createMediaElementSource(stem.audio);
      stem.gain = c.createGain();
      stem.gain.gain.value = stem.volume;
      stem.input.connect(stem.gain);
      stem.gain.connect(channels[stem===music?"bgm":"se"]);
      stem.audio.volume = 1;
    } catch { /* native media volume remains available */ }
  }
  if (!stem.input) stem.audio.volume=stem.volume*prefs[stem===music?"bgm":"se"]/100;
  stem.audio.play().catch(() => {});
}

function nextStem(old, id, volume) {
  if (old && old.id === id && !old.audio.error) return old;
  disposeStem(old);
  const file = bank?.bgm?.[id];
  if (typeof file !== "string") return null;
  const audio = new Audio();
  const loop = bank.loops?.[id];
  const stem = {audio,id,volume,loop};
  audio.volume = volume;
  audio.preload = "metadata";
  // Most end points are the PCM file length. Native loop=true there would
  // repeat the intro. The ended handler covers timeupdate skipping the end.
  audio.loop = !loop;
  if (loop) {
    audio.ontimeupdate = () => {
      if (!audio.paused && !audio.ended && audio.currentTime>=loop[1])
        audio.currentTime = loop[0];
    };
    audio.onended = () => {
      if (stem !== music && stem !== ambience) return;
      audio.currentTime = loop[0];
      if (audible() && !paused && !drama && !holdMusic) startStream(stem);
    };
  }
  audio.src = root + file + version;
  return stem;
}

function refreshMusic() {
  if (!bank || score === undefined) return;
  selection = chooseMusic();
  const [primary, layer] = selection.ids;
  music = nextStem(music,primary,.31);
  ambience = nextStem(ambience,layer,.15);
  syncStreams();
}

// Bound the decoded-buffer cache. A pending fetch promise is left alone; a
// decoded AudioBuffer is safe to evict once its source has been created.
function trimBuffers() {
  while (bufferOrder.length > BUFFER_CACHE_MAX) {
    const key=bufferOrder.shift();
    const value=buffers.get(key);
    if (value && typeof value.then !== "function") buffers.delete(key);
  }
}

// Requests for a shared wave (e.g. both a voice group and an individual cue)
// decode once; the cache is LRU-bounded by trimBuffers above.
function pcm(file) {
  if (!buffers.has(file)) {
    // v1.5 stores decoded waves as AAC (.m4a). A stale pack that still has
    // the PCM file falls back to .wav instead of going silent.
    const playable = name => fetch(root + name + version).then(r => {
      if (!r.ok) throw Error("unavailable sample");
      return r.arrayBuffer();
    }).then(bytes => context.decodeAudioData(bytes));
    const load = name => playable(name).catch(e =>
      name.endsWith(PCM_EXT) ? playable(name.slice(0, -PCM_EXT.length) + ".wav") : Promise.reject(e));
    const promise = load(file).then(buffer => {
      // Submit decoded footfalls on the exact simulation tick. Awaiting an
      // already-resolved promise still waits for render() and all catch-up ticks.
      if (buffers.get(file) === promise) {
        buffers.set(file,buffer);
        if (!bufferOrder.includes(file)) bufferOrder.push(file);
        trimBuffers();
      }
      return buffer;
    }).catch(() => {
      if (buffers.get(file) === promise) buffers.delete(file);
      return null;
    });
    buffers.set(file, promise);
  }
  return buffers.get(file);
}
const PCM_EXT = ".m4a";
const wavePath = wave => "decoded/all_re/" + String(wave).padStart(4,"0") + PCM_EXT;

function warm() {
  const a = bank?.actions;
  if (!a || !enabled || !ensure()) return;
  const hero = a.actors[actor];
  const keys = [a.common.dash,a.common.step,a.common.run,...Object.values(a.common)].flat().filter(Boolean);
  if (hero) {
    keys.push(hero.hurt,hero.ko,hero.wake);
    for (const [weapon,voice] of hero.attack) keys.push(weapon,voice);
  }
  warmCues(keys);
}

export function warmCues(names) {
  const cues = bank?.actions?.cues;
  if (!cues || !enabled || !ensure()) return;
  const waves = new Set();
  for (const key of new Set(names)) {
    if (!Object.hasOwn(cues,key)) continue;
    for (const notes of cues[key]) for (const [wave] of notes) waves.add(wave);
  }
  for (const wave of waves) pcm(wavePath(wave));
}

function choose(key, choices) {
  const i = turns.get(key) || 0;
  turns.set(key, (i+1) % choices.length);
  return choices[i];
}

function connect(source, volume, isVoice=false) {
  if (effects.size >= 24) {
    const oldest = effects.values().next().value;
    oldest.stop();
    effects.delete(oldest);
  }
  const gain = context.createGain();
  gain.gain.value = volume;
  source.connect(gain);
  gain.connect(isVoice?shortMix.voice:shortMix.se);
  effects.add(source);
  source.onended = () => { effects.delete(source); gain.disconnect(); };
  return gain;
}

// Some ACB tracks repeat an event every N ms instead of looping inside
// the WAV. Include the authored silence between events in the audio loop.
const padded = new WeakMap();
function loopBuffer(buffer,loop) {
  if (!loop || loop[0] || loop[1]<=buffer.duration) return buffer;
  const size=Math.round(loop[1]*buffer.sampleRate);
  let copy=padded.get(buffer);
  if (copy?.length!==size) {
    copy=context.createBuffer(buffer.numberOfChannels,size,buffer.sampleRate);
    for (let i=0;i<buffer.numberOfChannels;i++)
      copy.getChannelData(i).set(buffer.getChannelData(i));
    padded.set(buffer,copy);
  }
  return copy;
}

// An OTM cue owns ALL of its layers, including pending decodes and notes
// scheduled in the future. Two actors can use the same wave independently.
export function stopCue(handle) {
  if (handle.stopped) return;
  handle.stopped=true;
  if (!handle.sources?.size) return;
  const now=context.currentTime;
  for (const [source,{gain,at}] of handle.sources) {
    if (!effects.has(source)) continue;
    if (at>now) source.stop();
    else {
      gain.setValueAtTime(gain.value,now);
      gain.linearRampToValueAtTime(0,now+.008);
      source.stop(now+.008);
    }
  }
  handle.sources.clear();
}

// Test hooks wait for zero before measuring a new cue. A cold wave stays
// pending while fetch/decode runs, so the previous cue's source connects
// later than its synchronous play() count.
let pendingSamples = 0;
function sample(file, cue, volume, at, footfall = false, stride, handle, loop) {
  const epoch = generation;
  pendingSamples++;
  let settled = false;
  function start(buffer) {
    if (!settled) {settled = true; pendingSamples--;}
    if (!buffer || epoch !== generation || handle?.stopped || !audible()) return;
    if (footfall && context.currentTime-at > .10) return; // stale cold load
    const source = context.createBufferSource();
    source.buffer = loopBuffer(buffer,loop);
    if (loop) {
      source.loop=true;
      [source.loopStart,source.loopEnd]=loop;
    }
    const gain=connect(source,volume,voiceCues.has(cue));
    if (handle) {
      handle.sources.set(source,{gain:gain.gain,at});
      source.addEventListener("ended",()=>handle.sources.delete(source),{once:true});
    }
    // All layers of a stride share its timestamp. Web Audio starts a past
    // timestamp immediately, even if the clock just ticked between layers.
    source.start(stride ? at : Math.max(at, context.currentTime));
    if (stride && at>context.currentTime) stride.pending.set(source,at);
    samples++;
    lastCue = cue;
  }
  const clip = pcm(file);
  if ((footfall || handle) && !clip.then) start(clip);
  else Promise.resolve(clip).then(start); // let same-task mute cancel non-movement cues
}

export function cancelSteps(channel,keepContact=false) {
  const stride = strides.get(channel);
  if (!stride) return;
  strides.delete(channel);
  const now = context.currentTime;
  let last=stride.last;
  for (const [source,at] of stride.pending) {
    if (at>now) source.stop();
    else last=Math.max(at,last);
  }
  // Turning cancels the previous gait's future steps. Keep the last foot
  // already on the ground as the clock origin for the turn's own contact.
  if (keepContact && last+minGap.run>now)
    strides.set(channel,{at:last,last,pending:new Map(),ticket:0});
}

// Consecutive OTM contacts can fall in one display frame (up to 15 ticks).
// Separate the two feet, never the simultaneous sole and equipment notes.
function scheduleStep(channel, name, notes, volume, requested) {
  let stride = strides.get(channel);
  if (!stride) {
    stride = {at:-Infinity,last:-Infinity,pending:new Map(),ticket:0};
    strides.set(channel,stride);
  }
  const ticket = ++stride.ticket;
  const clips = notes.map(([wave])=>pcm(wavePath(wave)));
  function submit() {
    const now = context.currentTime;
    if (strides.get(channel)!==stride || ticket!==stride.ticket || now-requested>.10) return;
    // Bound the backlog to two future contacts. In accelerated playback,
    // keep the most recent surface at the last slot rather than queue a tail.
    const replace = stride.at > now+minGap.run;
    for (const [source,at] of stride.pending) {
      if (at<=now) {
        stride.last=Math.max(at,stride.last);
        stride.pending.delete(source);
      }
      else if (replace && at>=stride.at) {
        source.stop();
        stride.pending.delete(source);
      }
    }
    if (!replace) stride.at = Math.max(now,stride.at+minGap.run);
    if (stride.at<=now) stride.last=stride.at;
    for (const [wave,ms] of notes)
      sample(wavePath(wave),name,volume,stride.at+ms/1000,true,stride);
  }
  // Wait for the complete step on a cold cache. A newer contact, an action
  // change, or a pause invalidates it before either layer can play late.
  if (clips.some(c=>c.then)) Promise.all(clips).then(all=>{ if (all.every(Boolean)) submit(); });
  else submit();
}

function cue(name, volume, at, footfall = false, channel, handle) {
  const tracks = bank?.actions?.cues[name];
  if (!tracks?.length) return;
  const notes = choose(name, tracks);
  if (footfall && channel) return scheduleStep(channel,name,notes,volume,at);
  if (handle) handle.sources=new Map();
  notes.forEach(([wave,ms],i)=>sample(wavePath(wave),name,volume,at+ms/1000,
    footfall,undefined,handle,handle?.loops?.[i]));
}

// Resolve an authored name in the optional all_re pack. Return whether the
// cue exists even when muted, so callers can avoid layering a fallback.
export function playCue(key, volume = .25, footfall = false, channel, voice = false, handle) {
  if (voice) voiceCues.add(key);
  if (!Object.hasOwn(bank?.actions?.cues || {},key)) return false;
  counts[key] = (counts[key] || 0)+1;
  if (audible() && !paused && !drama && ensure())
    cue(key,volume,context.currentTime,footfall,channel,handle);
  return true;
}

// The two entry cues each have a pair of simultaneous notes in all_re.
const atticLevels = {catMeow:.32,aliceIdle:.30,atticEnter:.115,atticDoor:.115,
  atticStep:.22,sit:.28,stand:.27,atticRustle:.25,bookPickup:.26,
  pageOpen:.26,pageTurn:.30,pageClose:.26};
const levels = {step:.22,run:.20,dash:.24,jump:.20,land:.21,select:.10,confirm:.20,menu:.10,door:.19,
  cookBell:.32,cookDesk:.22,cookChair:.16,cookPot:.26,eat:.29,
  eatRE:.29,slurp:.26,
  cancel:.14,clear:.26,guard:.33,hit:.31,kill:.37,enemyAttack:.16,open:.30,break:.28};
const menu = new Set(["select","confirm","cancel","menu"]);
const combat = new Set(["enemyAttack","hit","kill"]);
const minGap = {hit:.045,kill:.06,enemyAttack:.09,break:.06,step:.085,run:.075};

// Small fallback when a user deliberately omits data/web/audio. No voice
// synthesis. The old runtime.json still supplies hurt/KO, break and open.
function fallback(name, now) {
  const file = bank?.voice?.[actor]?.[name] || bank?.sfx?.[name];
  if (typeof file === "string") return sample(file,name,.35,now);
  const frequency = {attack:380,hit:190,kill:150,guard:920,hurt:120,ko:80}[name];
  if (!frequency) return;
  const source = context.createOscillator();
  const duration = name === "ko" ? .45 : .09;
  source.frequency.setValueAtTime(frequency,now);
  source.frequency.exponentialRampToValueAtTime(frequency/2,now+duration);
  const gain = connect(source, .05);
  gain.gain.exponentialRampToValueAtTime(.0001, now+duration);
  source.start(now);
  source.stop(now+duration);
}

export function play(name, detail, airborne = false) {
  counts[name] = (counts[name] || 0)+1;
  if (!audible() || ((paused || drama) && !menu.has(name)) || !ensure()) return;
  const now = context.currentTime;
  const a = bank?.actions;
  if (!a) return fallback(name,now);
  if (Object.hasOwn(atticLevels,name)) {
    const key = a.common[name]?.[0];
    if (key) cue(key,atticLevels[name]*((detail || 100)/100),now,name==="atticStep");
    return;
  }
  const hero = a.actors[actor];
  if (name === "attack" && hero) {
    const [weapon, voice, ground, air] = hero.attack[Number(detail)-1] || hero.attack[0];
    const contact = airborne ? air : ground;
    cue(weapon,.34,now+Math.max(0,contact-1)/60);
    cue(voice,.30,now+(actor === "mercedes" ? 3 : Math.max(0,contact-3))/60);
    return;
  }
  if (hero && ["hurt","ko","wake"].includes(name)) {
    cue(hero[name],.37,now);
    return;
  }
  const door = name === "door" && a.common["door_"+String(detail).split("_").pop()];
  const options = door || a.common[name];
  if (!options?.length) return;
  // A single swing may hit several bodies on the same simulation frame.
  if (now-(recent.get(name) ?? -Infinity) < minGap[name]) return;
  // Dash includes a plant (the same waveform as run). A slow frame can
  // encompass both events. Keep those transients apart on the audio clock.
  const at = name === "run" ? Math.max(now,(recent.get("dash") ?? -Infinity)+minGap.run) : now;
  recent.set(name,at);
  cue(choose(name,options),levels[name],at,name==="step" || name==="run" || name==="dash");
  if (combat.has(name)) {
    const foe = String(detail || "").replace(/^boss_/,"");
    cue(a.foes[foe]?.[name],name === "enemyAttack" ? .20 : .23,now+.015);
  }
}

export function sfxStats() { return {...counts,pendingSamples,now:context?.currentTime}; }
