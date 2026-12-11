#!/usr/bin/env node
/*
 * bench_runtime.mjs — src/index.html 运行时微基准（Node 标准库，无第三方包）
 *
 * 用途
 *   通过 CDP（默认 http://127.0.0.1:9222）连接已启动的无头 Edge：
 *     1. 新建一个页面并打开 http://127.0.0.1:8765/src/index.html
 *     2. 等待 window.__ready === true，打开焦点模拟
 *     3. 测量 30 次 window.__test.advance(1) 的平均耗时（页面内 performance.now）
 *     4. 测 1 秒内 window.__dbg.frames 的增量，得到 rAF 帧率
 *     5. 打印 {logicMsAvg, rafFps, dpr, canvasSize}
 *
 * 前置
 *   - 本地 HTTP 服务（由调用者自己启动，脚本不会替你起）：
 *       python3 -m http.server 8765          # 必须在仓库根目录，使 /data/web 可达
 *   - 若 9222 未在监听，脚本会按任务给定参数启动无头 Edge：
 *       "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
 *         --headless=new --disable-gpu --enable-unsafe-swiftshader \
 *         --use-gl=angle --use-angle=swiftshader \
 *         --disable-background-timer-throttling --disable-renderer-backgrounding \
 *         --disable-backgrounding-occluded-windows '--remote-allow-origins=*' \
 *         --remote-debugging-port=9222 --window-size=1280,720 about:blank
 *
 * 用法
 *   node tools/bench_runtime.mjs
 *   CDP_PORT=9223 node tools/bench_runtime.mjs
 *
 * 输出
 *   stdout：JSON {logicMsAvg, rafFps, dpr, canvasSize}
 *   stderr：错误、hook missing 说明
 *   退出码：0 正常；1 hook missing / 测量失败；2 环境（服务器、浏览器、CDP）不可用
 */

import { spawn } from "node:child_process";

const PORT = Number(process.env.CDP_PORT || 9222);
const CDP = `http://127.0.0.1:${PORT}`;
const TARGET = "http://127.0.0.1:8765/src/index.html";
const PAGE_CHECK = TARGET;
const EDGE_BIN = process.env.EDGE_BIN ||
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const EDGE_ARGS = [
  "--headless=new",
  "--disable-gpu",
  "--enable-unsafe-swiftshader",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--remote-allow-origins=*",
  `--remote-debugging-port=${PORT}`,
  "--window-size=1280,720",
  "about:blank",
];
const LOGIC_ITERS = 30;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(url, timeoutMs = 1500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureBrowser() {
  if (await probe(`${CDP}/json/version`)) return;
  console.error(`[bench] CDP ${PORT} not listening; starting headless Edge...`);
  let spawnError = null;
  const child = spawn(EDGE_BIN, EDGE_ARGS, { detached: true, stdio: "ignore" });
  child.on("error", (e) => { spawnError = e; });
  child.unref();

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (spawnError) throw new Error(`cannot start Edge: ${spawnError.message}`);
    if (await probe(`${CDP}/json/version`)) {
      console.error("[bench] Edge CDP is up");
      return;
    }
    await sleep(250);
  }
  throw new Error(`CDP ${PORT} did not come up (Edge failed to start?)`);
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id == null) return;                    // 事件通知，忽略
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
    });
    ws.addEventListener("close", () => {
      for (const p of this.pending.values())
        p.reject(new Error(`${p.method}: CDP socket closed`));
      this.pending.clear();
    });
  }

  static async connect(url, timeoutMs = 8000) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP websocket open timeout")),
                               timeoutMs);
      ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("CDP websocket error"));
      }, { once: true });
    });
    return new Cdp(ws);
  }

  send(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: CDP response timeout`));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function evaluate(cdp, expression, { awaitPromise = false } = {}) {
  const res = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    const msg = d.exception?.description || d.text || "evaluation failed";
    throw new Error(msg);
  }
  return res.result?.value;
}

async function createTarget() {
  const url = `${CDP}/json/new?${encodeURIComponent(TARGET)}`;
  const res = await fetch(url, { method: "PUT", signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`create target failed: HTTP ${res.status}`);
  return await res.json();
}

async function waitReady(cdp, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(cdp, "window.__ready === true")) return;
    } catch (e) {
      lastErr = e;                                  // 页面/执行上下文尚未就绪
    }
    await sleep(100);
  }
  throw new Error(`window.__ready not true within ${timeoutMs}ms`
    + (lastErr ? ` (last error: ${lastErr.message})` : ""));
}

async function main() {
  if (!(await probe(PAGE_CHECK, 2500))) {
    console.error(
      `[bench] cannot reach ${PAGE_CHECK}\n` +
      "       start the local HTTP server first (from repo root):\n" +
      "         python3 -m http.server 8765\n" +
      "       (the script does not start the web server itself)");
    return 2;
  }

  await ensureBrowser();

  const target = await createTarget();
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);

  const result = { logicMsAvg: null, rafFps: null, dpr: null, canvasSize: null };
  const missing = [];

  try {
    await cdp.send("Page.enable");
    await cdp.send("Page.bringToFront");
    try {
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    } catch (e) {
      console.error(`[bench] warning: setFocusEmulationEnabled failed: ${e.message}`);
    }

    if (target.url !== TARGET) {
      const nav = await cdp.send("Page.navigate", { url: TARGET });
      if (nav.errorText) throw new Error(`navigate: ${nav.errorText}`);
    }
    await waitReady(cdp);

    const hooks = await evaluate(cdp, `({
      advance: typeof (window.__test && window.__test.advance),
      frames: typeof (window.__dbg && window.__dbg.frames)
    })`);
    const hasAdvance = hooks.advance === "function";
    const hasFrames = hooks.frames === "number";
    if (!hasAdvance) missing.push("window.__test.advance");
    if (!hasFrames) missing.push("window.__dbg.frames");

    // 先采集静态信息，避免后续测量期间目标页被外部导航影响。
    try {
      const info = await evaluate(cdp, `(() => {
        const c = document.querySelector("canvas");
        return {
          dpr: window.devicePixelRatio,
          canvasSize: c ? [c.width, c.height] : null
        };
      })()`);
      result.dpr = info?.dpr ?? null;
      result.canvasSize = info?.canvasSize ?? null;
      if (!info?.canvasSize) missing.push("canvas");
    } catch (e) {
      console.error(`[bench] hook error: canvas info: ${e.message}`);
      missing.push("canvas (query failed)");
    }

    if (hasAdvance) {
      try {
        const logic = await evaluate(cdp, `(() => {
          const t = window.__test;
          if (typeof t.freeze === "function") t.freeze(true);
          const n = ${LOGIC_ITERS};
          let out;
          try {
            const t0 = performance.now();
            for (let i = 0; i < n; i++) t.advance(1);
            const t1 = performance.now();
            out = { count: n, totalMs: t1 - t0, avgMs: (t1 - t0) / n };
          } finally {
            if (typeof t.freeze === "function") t.freeze(false);
          }
          return out;
        })()`);
        if (logic && Number.isFinite(logic.avgMs)) {
          result.logicMsAvg = Math.round(logic.avgMs * 1000) / 1000;
        } else {
          missing.push("window.__test.advance result");
        }
      } catch (e) {
        console.error(`[bench] hook error: __test.advance: ${e.message}`);
        missing.push("window.__test.advance (threw)");
      }
    }

    if (hasFrames) {
      try {
        // 让 rAF 循环恢复，并确保页面在前台/获得焦点后再测 1 秒。
        await evaluate(cdp, "typeof window.__test?.freeze === 'function' ? (window.__test.freeze(false), true) : true");
        await evaluate(cdp, "new Promise(r => requestAnimationFrame(() => r(true)))", { awaitPromise: true });
        const raf = await evaluate(cdp, `new Promise(resolve => {
          const f0 = window.__dbg.frames;
          const t0 = performance.now();
          setTimeout(() => {
            resolve({
              frames: window.__dbg.frames - f0,
              dt: (performance.now() - t0) / 1000
            });
          }, 1000);
        })`, { awaitPromise: true });
        if (raf && raf.dt > 0) {
          result.rafFps = Math.round((raf.frames / raf.dt) * 1000) / 1000;
        } else {
          missing.push("window.__dbg.frames sample");
        }
      } catch (e) {
        console.error(`[bench] hook error: __dbg.frames: ${e.message}`);
        missing.push("window.__dbg.frames (sample failed)");
      }
    }

  } finally {
    console.log(JSON.stringify(result, null, 2));
    if (missing.length) {
      console.error(`[bench] hook missing: ${missing.join(", ")}`);
    }
    cdp.close();
    // 关闭本次专用页面；浏览器本身保留，便于连续跑基准。
    try {
      await fetch(`${CDP}/json/close/${target.id}`,
                  { signal: AbortSignal.timeout(2000) });
    } catch { /* ignore */ }
  }

  return missing.length ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((e) => {
  console.error(`[bench] ERROR: ${e.message}`);
  process.exit(2);
});
