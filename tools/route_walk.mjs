#!/usr/bin/env node
/*
 * 路线端到端走查（确定性 + 真实页面重载）
 *
 * 前置与 accept_playable.mjs 相同：仓库根起 python3 -m http.server 8765，
 * 并有一个 --remote-debugging-port=9222 的浏览器。
 * 用法：node tools/route_walk.mjs [步数上限] [角色]   例：node tools/route_walk.mjs 300 gwen
 *
 * 每步把玩家置到右边界触发过关，等 ?route=<角色>&step=N+1 整页加载完成；
 * init 卡住时按当前 URL 重载（最多 3 次）。退出码 0 = 走到路线终点。
 */
const n = parseInt(process.argv[2] || "5");
const route = process.argv[3] || "gwen";
const base = "http://127.0.0.1:9222";
const tab = await (await fetch(base + "/json/new?" + encodeURIComponent(
  "http://127.0.0.1:8765/src/index.html?route=" + route + "&step=0&rw=" + Date.now()), { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method: m, params: p }));
});
await new Promise(r => ws.addEventListener("open", r));
ws.addEventListener("message", e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
});
const ev = async ex => {
  const r = await send("Runtime.evaluate", { expression: ex, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send("Page.enable");
const waitStep = async (want, limit = 200) => {
  for (let i = 0; i < limit; i++) {
    try {
      const r = await ev("window.__ready && window.__test ? window.__test.route() : null");
      if (r && r.step === want && r.scene) return r;
    } catch (e) {}
    await sleep(200);
  }
  return null;
};
let cur = await waitStep(0, 450);
// 首关 init 偶发场景取数失败（scene:null）：重载同 URL 再等
for (let a = 0; a < 2 && !(cur && cur.scene); a++) {
  await send("Page.navigate", { url: "http://127.0.0.1:8765/src/index.html?route=" + route + "&step=0&rw=" + Date.now() });
  await sleep(500);
  cur = await waitStep(0, 300);
}
const seen = [cur && cur.scene];
const t0 = Date.now();
for (let k = 0; k < n && cur; k++) {
  if (cur.step + 1 >= cur.total) break;   // 已到路线终点，无需再触发过关
  let next = null;
  const want = cur.step + 1;
  for (let attempt = 0; attempt < 3 && !next; attempt++) {
    // 上一轮已触发导航但页面 init 卡死：按当前 URL 重载；否则重放边界
    const q = attempt && await ev("location.search").catch(() => "") || "";
    if (attempt && q.includes("step=" + want)) {
      await send("Page.navigate", { url: "http://127.0.0.1:8765/src/index.html" + q + "&rw2=" + Date.now() });
      await sleep(500);
    } else {
      const b = await ev("window.__test.bounds()");
      await ev(`window.__test.place(${b.x2 - 41}, 0)`);
      await ev("window.__test.freeze(false)");
    }
    next = await waitStep(want, 150);
  }
  if (!next) { console.log("STOP at step", cur.step, "scene", cur.scene, "after", Math.round((Date.now()-t0)/1000)+"s"); break; }
  console.log("step", next.step, next.scene, Math.round((Date.now()-t0)/1000)+"s");
  seen.push(next.scene);
  cur = next;
}
const uniq = new Set(seen);
const want = Math.min(n + 1, cur ? cur.total : 0);
console.log(JSON.stringify({ route, steps: seen.length, unique: uniq.size, total: cur ? cur.total : null, ok: seen.length === want }));
await send("Page.close");
process.exit(seen.length === want ? 0 : 1);
