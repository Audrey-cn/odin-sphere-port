#!/usr/bin/env swift
// macOS: start tools/play.py, then swift tools/accept_webkit.swift [--port 8765]
// A detached WKWebView is hidden. Use DOM keyboard events and the game's fixed
// clock, without overriding visibility or claiming a foreground Safari FPS test.
import AppKit
import WebKit

let args = Array(CommandLine.arguments.dropFirst())
let usage = "swift tools/accept_webkit.swift [--port 8765]"
if args == ["--help"] { print(usage); exit(0) }
guard args.isEmpty || (args.count == 2 && args[0] == "--port"),
      let port = UInt16(args.last ?? "8765"), port > 0 else {
    fputs("Usage: \(usage)\n", stderr)
    exit(2)
}
let start = URL(string: "http://127.0.0.1:\(port)/src/")!
let entries = [("gwen", "Area04_09"), ("cornelius", "Area01_c_03"),
               ("mercedes", "Area06_a_12"), ("oswald", "Area53_17"), ("velvet", "Area51_a_10")]

// Restrict both navigation and resource loads. Give the rule compiler a private
// scratch directory so this run never looks up an installed content blocker.
let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: false)
func finish(_ message: String, _ status: Int32) -> Never {
    try? FileManager.default.removeItem(at: scratch)
    print(message)
    exit(status)
}
let origin = "^http://127[.]0[.]0[.]1" + (port == 80 ? "(:80)?" : ":" + String(port))
let rules = """
[
  {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
  {"trigger":{"url-filter":"\(origin)/src/"},"action":{"type":"ignore-previous-rules"}},
  {"trigger":{"url-filter":"\(origin)/data/web/"},"action":{"type":"ignore-previous-rules"}},
  {"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}},
  {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}
]
"""

let setup = """
window.testErrors = [];
addEventListener("error", event => testErrors.push(event.message ||
    "resource: " + (event.target.src || event.target.href || event.target.nodeName)), true);
addEventListener("unhandledrejection", event => testErrors.push(String(event.reason)));
localStorage.setItem("odin.audio", "off");
"""

// Evaluate after each page load, polling for the actual selected rig instead
// of assuming that its textures are ready after a fixed wall-clock delay.
func checks(_ index: Int, book: Bool) -> String {
    let (hero, scene) = entries[index]
    return #"""
    (() => {
      const hero = "\#(hero)", expected = "\#(scene)";
      const $ = id => document.getElementById(id);
      function check(ok, message) { if (!ok) throw Error(message); }
      check(!testErrors.length, testErrors.join(" / "));
      const loading = $("loading");
      check(loading && !loading.querySelector("button"), loading?.textContent || "missing game UI");
      if (!window.__ready) return {wait: loading.textContent};
      const t = window.__test;
      t.freeze(true);
      check(loading.classList.contains("hide"), "loading overlay");
      check(!t.audio().enabled && !t.audio().playing, "audio must be muted");
      if (\#(book) && hero==="gwen") {
        const stage=document.querySelector(".game-stage");
        check(!location.search && stage && $("book").hidden, "expected the original title");
        const page=stage.dataset.page;
        if (page==="boot") $("skipBoot").click();
        else if (page==="title") $("pressStart").click();
        else if (page==="menu" && !window.entering) {
          window.entering=true;
          $("newGame").click();
        } else if (page==="attic") {
          t.advance(280);
          check(!!$("cat") && !$("book-velvet"),"attic unlock order");
          $("book-gwen").click();
          t.advance(226);
        } else if (page==="carry") {
          check(!!$("readBook"),"picked book");
          // An offscreen WKWebView can defer requestAnimationFrame. Draw
          // and sample in the same task, as in the world test below.
          check(t.advance(0).state==="carry","attic lost state");
          const c=document.createElement("canvas");
          c.width=170; c.height=96;
          const ctx=c.getContext("2d");
          ctx.drawImage(stage.querySelector("canvas"),0,0,170,96);
          const pixels=new Uint32Array(ctx.getImageData(0,0,170,96).data.buffer);
          check(new Set(pixels).size>1000,"empty attic");
          return {preview:pixels.reduce((h,p)=>Math.imul(h^p,16777619),0)>>>0};
        }
        return {wait:page};
      }
      const [scene, layers] = (window.__sceneLoaded || "").split(":");
      check(scene && Number(layers) > 0, "missing stage layers");
      const gl = document.querySelector("body > canvas:not(#story)")?.getContext("webgl2");
      check(gl && !gl.isContextLost(), "WebGL2 unavailable");

      // Read in the same task as render(), before WebGL discards the backbuffer.
      function sample(frames) {
        const {state,x,grounded} = t.advance(frames);
        const c = document.createElement("canvas");
        c.width = 170; c.height = 96;
        const ctx = c.getContext("2d");
        ctx.drawImage(gl.canvas, 0, 0, c.width, c.height);
        const bytes = ctx.getImageData(0,0,c.width,c.height).data;
        const colors = new Set(new Uint32Array(bytes.buffer)).size;
        let hash = 0;
        for (const v of bytes) hash = Math.imul(hash ^ v, 16777619);
        check(colors > 1000 && t.renderInfo().triangles > 0, "empty render");
        check(!gl.isContextLost() && gl.getError() === gl.NO_ERROR, "WebGL error");
        return {state,x,grounded,colors,hash:hash>>>0};
      }
      if (\#(book)) {
        const buttons = $("heroes").querySelectorAll("button");
        check(location.search==="?menu=1" && !$("library").hidden && buttons.length === 5, "book menu");
        check($("continue").hidden && !localStorage.getItem("odin.room.1."+hero), "inherited save");
        const button = buttons[\#(index)];
        if (!window.picked) { window.picked = true; button.click(); }
        check(button.getAttribute("aria-pressed") === "true", "selection");
        check($("chapter").options.length === 7 && $("chapter").value === "1", "chapter menu");
        check($("mode").value === "battle" && !$("start").disabled, "start control");
        if (!__scene.children.some(c => c.userData.hero === hero)) return {wait:$("note").textContent};
        return {preview: sample(2).hash};
      }

      const r = t.route();
      check($("library").hidden && r?.name === hero && r.mode === "campaign", "wrong campaign");
      check((hero==="gwen" ? r.chapter==="Tutorial" && r.stage==="FIRST_STAGE" : r.chapter.startsWith("1_")) && r.scene === expected && scene === expected, "wrong entrance");
      check(!r.switching && !r.paused && !r.complete, "chapter not playable");
      function key(type, code) {
        document.body.dispatchEvent(new KeyboardEvent(type,{code,key:code,bubbles:true,cancelable:true}));
      }
      if (t.story()) { key("keydown","Escape"); key("keyup","Escape"); }
      check(!t.story(), "story still open");
      const first = sample(2);
      key("keydown","ArrowRight");
      const moving = sample(30);
      key("keyup","ArrowRight");
      const last = sample(10);
      check(first.state === "IDLE" && moving.state === "WALK" && moving.x > first.x, "right key");
      check(last.state === "IDLE" && last.x === moving.x && last.grounded, "release");
      check(new Set([first.hash,moving.hash,last.hash]).size === 3, "unchanged pixels");
      check(!testErrors.length, testErrors.join(" / "));
      return {result: [r.chapter,scene,layers+" layers",first.state,moving.state,last.state,
                       "dx="+(moving.x-first.x).toFixed(2),"colors="+moving.colors].join(" ")};
    })()
    """#
}

@MainActor
final class Run: NSObject, WKNavigationDelegate {
    private var index = 0
    private var book = true
    private var previews = Set<UInt32>()
    private var view: WKWebView!
    private let filter: WKContentRuleList
    private var waiting = ""

    init(_ filter: WKContentRuleList) { self.filter = filter }

    func fail(_ reason: String) -> Never {
        finish("FAIL \(entries[index].0) \(book ? "book" : "chapter") \(reason)", 1)
    }

    func next() {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .nonPersistent()
        if #available(macOS 14.0, *) { cfg.preferences.inactiveSchedulingPolicy = .none }
        cfg.mediaTypesRequiringUserActionForPlayback = .all
        cfg.userContentController.add(filter)
        cfg.userContentController.addUserScript(WKUserScript(source: setup,
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        book = true
        waiting = "navigation"
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1366, height: 768), configuration: cfg)
        view.navigationDelegate = self
        let page = index == 0 ? start : URL(string: "?menu=1", relativeTo: start)!.absoluteURL
        view.load(URLRequest(url: page, cachePolicy: .reloadIgnoringLocalCacheData))
        let current = index
        DispatchQueue.main.asyncAfter(deadline: .now()+60) {
            if current == self.index { self.fail("timeout: " + self.waiting) }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, action.targetFrame?.isMainFrame == true,
              url.scheme == start.scheme, url.host == start.host,
              (url.port ?? 80) == start.port, url.path == start.path else {
            decisionHandler(.cancel)
            fail("unexpected navigation")
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) { fail(error.localizedDescription) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!,
                 withError error: Error) { fail(error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail("WebContent terminated") }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { poll() }

    private func poll() {
        view.evaluateJavaScript(checks(index, book: book)) { [self] value, error in
            if let error { fail(String(describing: error)) }
            guard let body = value as? [String: Any] else { fail("missing test result") }
            if let message = body["wait"] as? String {
                waiting = message
                DispatchQueue.main.asyncAfter(deadline: .now()+0.1) { self.poll() }
            } else if book {
                guard let hash = body["preview"] as? NSNumber,
                      previews.insert(hash.uint32Value).inserted else { fail("duplicate preview") }
                book = false
                waiting = "start chapter"
                view.evaluateJavaScript("""
                const skip = setInterval(()=>{
                  const intro=document.querySelector('#theatre[data-id] .leave');
                  if (intro?.textContent==='跳过') { clearInterval(skip); intro.click(); }
                },100);
                if (document.getElementById('readBook')) {
                  document.getElementById('readBook').click();
                  window.__test.advance(310);
                  document.getElementById('answerYes').click();
                } else document.getElementById('start').click();
                """) { _, error in
                    if let error { self.fail(error.localizedDescription) }
                }
            } else {
                guard let result = body["result"] as? String else { fail("missing chapter result") }
                print("PASS \(entries[index].0) \(result)")
                view.navigationDelegate = nil
                index += 1
                if index == entries.count { finish("PASS \(index)/\(index) WKWebView (offscreen, fixed steps)", 0) }
                next()
            }
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
print(ProcessInfo.processInfo.operatingSystemVersionString,
      "WebKit", Bundle(for: WKWebView.self).infoDictionary?["CFBundleVersion"] ?? "?", start)
guard let store = WKContentRuleListStore(url: scratch) else {
    finish("FAIL no private resource filter store", 1)
}
var run: Run?
DispatchQueue.main.asyncAfter(deadline: .now()+15) {
    if run == nil { finish("FAIL resource filter timeout", 1) }
}
store.compileContentRuleList(forIdentifier: "local", encodedContentRuleList: rules) { list, error in
    DispatchQueue.main.async {
        guard let list else { finish("FAIL filter: \(String(describing: error))", 1) }
        run = Run(list)
        run?.next()
    }
}
app.run()
