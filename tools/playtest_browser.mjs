// One disposable browser context per test run. Never navigate or close a user
// tab, and never fall back to the default context if isolation is unavailable.
// Node >= 22, no package install.
import {writeFileSync, mkdirSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";

export async function openGame({freezeAtStart=false,commandTimeout=45000}={}) {
  const cdp = (process.env.ODIN_CDP || "http://127.0.0.1:9222").replace(/\/+$/, "");
  const origin = (process.env.ODIN_ORIGIN || "http://127.0.0.1:8765").replace(/\/+$/, "");
  const response = await fetch(cdp + "/json/version", {signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error("CDP browser endpoint: HTTP " + response.status);
  const {webSocketDebuggerUrl} = await response.json();
  if (!webSocketDebuggerUrl) throw Error("CDP browser endpoint unavailable");
  const ws = new WebSocket(webSocketDebuggerUrl);
  const pending = new Map(), errors = [];
  let counter = 0, sessionId, browserContextId, closed = false;
  const command = (method, params={}, targetSession) => new Promise((resolve,reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(Error("CDP disconnected: "+method));
    const id = ++counter;
    const timer = setTimeout(() => { pending.delete(id); reject(Error("Timeout " + method)); }, commandTimeout);
    const finish = m => {
      clearTimeout(timer);
      pending.delete(id);
      if (m.error) reject(Error(method+": "+m.error.message)); else resolve(m.result);
    };
    pending.set(id, finish);
    try { ws.send(JSON.stringify({id,method,params,sessionId:targetSession})); }
    catch (error) { finish({error}); }
  });
  ws.onclose = () => {
    for (const finish of pending.values()) finish({error:Error("CDP disconnected")});
  };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.sessionId && m.sessionId === sessionId && m.method === "Runtime.exceptionThrown") {
      const detail = m.params.exceptionDetails;
      errors.push(detail.exception?.description || detail.text);
    }
    pending.get(m.id)?.(m);
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      // disposeOnDetach also handles an interrupted test process.
      if (browserContextId && ws.readyState === WebSocket.OPEN)
        await command("Target.disposeBrowserContext",{browserContextId});
    } finally { ws.close(); }
  };
  const send = (method,params) => command(method,params,sessionId);
  const ev = async expression => {
    const r = await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const wait = async (expr, timeout=30000) => {
    const t = Date.now();
    do {
      if (errors.length) throw Error(errors.join("\n"));
      try { const value = await ev(expr); if (value) return value; }
      catch (e) { if (!/context was destroyed|cannot find context|navigat/i.test(e.message)) throw e; }
      await delay(80);
    } while (Date.now() - t < timeout);
    throw Error("Timeout " + expr + " " + await ev("location.href+' '+document.querySelector('#loading')?.textContent"));
  };
  const resize = async (width,height,touch=false) => {
    await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:touch});
    await send("Emulation.setTouchEmulationEnabled",{enabled:touch,maxTouchPoints:5});
  };
  // Phone landscape emulation for the mobile acceptance. Keeps a coarse
  // pointer and a real device pixel ratio so #touch and the viewport math
  // match the 1080x2400 class of device.
  const resizeMobile = async (width,height,dpr=2.75,isMobile=true) => {
    await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:dpr,mobile:isMobile,
      screenOrientation:{type:"landscapePrimary",angle:90}});
    await send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  };
  const loader = async () => (await send("Page.getFrameTree")).frameTree.frame.loaderId;
  const go = async (query="") => {
    // Headless Edge without a display link (CVDisplayLink -6670) intermittently
    // leaves the title texture load pending: the page reports no exception,
    // no pending request, and no portrait gate, but never sets __ready.
    // Re-navigate a bounded number of times instead of failing the whole run.
    const tries=Number(process.env.ODIN_BOOT_TRIES||1);
    const bootMs=Number(process.env.ODIN_BOOT_TIMEOUT||30000);
    let failure;
    for (let attempt=0; attempt<=tries; attempt++) {
      try {
        try { await send("Page.bringToFront"); } catch {}
        const url=origin+"/src/index.html"+query;
        if (attempt) {
          // Retry in place. A different query string changes the boot semantics
          // (title vs direct room), so reload the exact same URL instead.
          await send("Page.reload",{ignoreCache:true});
        } else {
          await ev("window.__previousPage = true");
          const nav = await send("Page.navigate",{url});
          if (nav.errorText) throw Error("Page.navigate: "+nav.errorText);
        }
        await wait("!window.__previousPage && window.__ready && document.readyState==='complete'",bootMs);
        if (freezeAtStart && !await ev("window.__frozen && __dbg.steps===0"))
          throw Error("Game advanced before the fixed-step test started");
        return;
      } catch (error) {
        failure=error;
        if (attempt<tries) {
          const page=await ev("JSON.stringify({errors:window.__pageErrors||[],loading:document.getElementById('loading')?.textContent,ready:!!window.__ready})").catch(()=>"{}");
          console.warn("boot retry",attempt+1,"/",tries,error.message,page);
        }
      }
    }
    throw failure;
  };
  const shot = async name => {
    const out = process.env.ODIN_OUTPUT || "/tmp/ref/game";
    mkdirSync(out,{recursive:true});
    const p = await send("Page.captureScreenshot",{format:"png"});
    writeFileSync(out+"/"+name+".png", Buffer.from(p.data,"base64"));
  };
  try {
    await new Promise((resolve,reject) => {
      const timer = setTimeout(()=>reject(Error("CDP connection timeout")),10000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(Error("CDP connection failed")); };
    });
    ({browserContextId} = await command("Target.createBrowserContext",{disposeOnDetach:true}));
    if (!browserContextId) throw Error("Cannot isolate browser storage");
    const {targetId} = await command("Target.createTarget",{url:"about:blank",browserContextId});
    const {targetInfo} = await command("Target.getTargetInfo",{targetId});
    if (targetInfo.browserContextId !== browserContextId) throw Error("Wrong browser context");
    ({sessionId} = await command("Target.attachToTarget",{targetId,flatten:true}));
    if (!sessionId) throw Error("CDP target attachment failed");
    await send("Network.enable");
    // Remote-tunnel runs keep the HTTP cache: assets cross the link once.
    if (!process.env.ODIN_KEEP_CACHE) await send("Network.setCacheDisabled",{cacheDisabled:true});
    await send("Page.enable");
    await send("Runtime.enable");
    // Isolated contexts open as background tabs. Without focus emulation
    // requestAnimationFrame stops and the cinematic/drama walkers never
    // advance. Keep the target active even when another tab is frontmost.
    try { await send("Emulation.setFocusEmulationEnabled",{enabled:true}); } catch {}
    try { await send("Page.setWebLifecycleState",{state:"active"}); } catch {}
    // The loading indicator is hidden in the same task that sets __ready.
    // Freeze via the public hook before the first animation frame. Waiting
    // for a CDP round trip can otherwise advance a variable number of ticks.
    await send("Page.addScriptToEvaluateOnNewDocument", {source:`{
      window.__pageErrors = [];
      addEventListener("error", e => window.__pageErrors.push("error: " + (e.message || "?") + " @" + (e.filename||"") + ":" + e.lineno));
      addEventListener("unhandledrejection", e => { window.__pageErrors.push("reject: " + (e.reason?.message || String(e.reason))); });
    }`});
    if (freezeAtStart) await send("Page.addScriptToEvaluateOnNewDocument", {source:`{
      const observer = new MutationObserver(() => {
        if (!window.__ready || !window.__test) return;
        observer.disconnect();
        window.__test.freeze(true);
      });
      observer.observe(document,{subtree:true,attributeFilter:["class"]});
    }`});
    return {send,ev,wait,go,shot,resize,resizeMobile,loader,close,errors};
  } catch (error) {
    await close();
    throw error;
  }
}
