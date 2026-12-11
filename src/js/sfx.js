// 音效占位：ATRAC9 资产暂不可纯标准库解码，先用 WebAudio 合成短音提供反馈。
// 首次按键/点击时解锁 AudioContext；无音频环境（headless）只计数不发声。

const counts = {};
let ctx = null;
let failed = false;

function ensure() {
  if (ctx || failed) return ctx;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { failed = true; return null; }
    ctx = new AC();
  } catch (e) { failed = true; ctx = null; }
  return ctx;
}

export function unlockAudio() {
  const c = ensure();
  if (c && c.state === "suspended") c.resume().catch(() => {});
}

function envGain(c, dur, gain) {
  const g = c.createGain();
  const t = c.currentTime;
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  g.connect(c.destination);
  return g;
}

function tone(c, freq, endFreq, dur, type, gain) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, c.currentTime);
  if (endFreq !== freq) o.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), c.currentTime + dur);
  o.connect(envGain(c, dur, gain));
  o.start();
  o.stop(c.currentTime + dur);
}

function noise(c, dur, gain) {
  const n = Math.floor(c.sampleRate * dur);
  const buf = c.createBuffer(1, n, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = c.createBufferSource();
  src.buffer = buf;
  src.connect(envGain(c, dur, gain));
  src.start();
}

export function play(name) {
  counts[name] = (counts[name] || 0) + 1;
  const c = ensure();
  if (!c || c.state !== "running") return;
  try {
    if (name === "hit") { noise(c, 0.06, 0.08); tone(c, 190, 90, 0.08, "sawtooth", 0.05); }
    else if (name === "kill") { noise(c, 0.14, 0.12); tone(c, 150, 45, 0.2, "square", 0.06); }
    else if (name === "hurt") { noise(c, 0.08, 0.06); tone(c, 120, 70, 0.12, "sine", 0.07); }
    else if (name === "guard") { tone(c, 920, 780, 0.06, "triangle", 0.05); }
    else if (name === "ko") { tone(c, 300, 55, 0.7, "sine", 0.08); noise(c, 0.3, 0.05); }
  } catch (e) { /* 音频不可用时保持静默 */ }
}

export function sfxStats() { return { ...counts }; }
