#!/usr/bin/env node
// Development regression: run one book per isolated browser process, concurrently.
// Each child is tools/walk_reading.mjs --hero=<name>, so storage and loader
// state are private. A shared headless browser keeps only the frontmost tab
// at 60 Hz requestAnimationFrame; the drama/theatre films in the other tabs
// then freeze and time out (observed as CVDisplayLink -6670 on macOS).
// One browser process per book keeps each tab active. Final acceptance still
// uses one serial --all-books run; --shared-browser restores the old mode.
import {spawn} from "node:child_process";
import {mkdtempSync,createWriteStream,mkdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const heroes=["gwen","cornelius","mercedes","oswald","velvet"];
const args=process.argv.slice(2);
const jobsArg=args.find(a=>a.startsWith("--jobs="))?.slice(7);
const timeoutArg=args.find(a=>a.startsWith("--timeout="))?.slice(10);
const stagger=Number(args.find(a=>a.startsWith("--stagger="))?.slice(10)||0);
const only=args.find(a=>a.startsWith("--heroes="))?.slice(9);
const seed=args.find(a=>a.startsWith("--seed="))?.slice(7);
const isolate=!args.includes("--shared-browser");
const remoteHost=process.env.ODIN_REMOTE_HOST||null;
const remote=remoteHost?await import("./remote_sv1_browser.mjs"):null;
const edge=process.env.ODIN_EDGE||"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const basePort=Number(process.env.ODIN_PORT_BASE||9300);
const retryArg=args.find(a=>a.startsWith("--retries="))?.slice(10);
const bookRetries=Number(retryArg||process.env.ODIN_BOOK_RETRIES||0);
const jobs=Number(jobsArg||5);
const timeoutMs=Number(timeoutArg||25)*60000;
const selected=only?only.split(",").filter(Boolean):heroes;
for (const h of selected) if (!heroes.includes(h)) throw Error("unknown hero "+h);
if (!seed && selected.some(h=>h!=="gwen"))
  throw Error("non-gwen books need --seed=<complete.json> to unlock the shelf");

mkdirSync("artifacts/logs",{recursive:true});
const stamp=new Date().toISOString().replace(/[-:T]/g,"").slice(0,14);
console.log("parallel regression",stamp,"jobs",jobs,"heroes",selected.join(","),
  isolate?(remote?"isolated remote "+remoteHost:"isolated browsers"):"shared browser");
if (remote) remote.ensureTunnel();
let sharedRemote = null;
if (remote && !isolate) {
  sharedRemote = await remote.launch(basePort, `odin-edge-${stamp}-shared`, {url:"about:blank"});
  console.log("shared remote browser", sharedRemote.profile, "port", basePort);
}
const browsers=[];

async function waitCdp(port) {
  for (let i=0;i<120;i++) {
    try {
      const r=await fetch(`http://127.0.0.1:${port}/json/version`,{signal:AbortSignal.timeout(1000)});
      if (r.ok) return true;
    } catch {}
    await new Promise(r=>setTimeout(r,250));
  }
  throw Error("browser CDP did not start on "+port);
}
function launchBrowser(port) {
  const profile=mkdtempSync(join(tmpdir(),"odin-par-browser-"));
  const headless=process.env.ODIN_HEADLESS!=="0";
  const child=spawn(edge,[...(headless?["--headless=new"]:["--window-size=960,540"]),`--user-data-dir=${profile}`,"--no-first-run",
    "--no-default-browser-check","--disable-extensions","--disable-component-update",
    "--disable-sync","--disable-background-networking",`--remote-debugging-port=${port}`,
    "--enable-unsafe-swiftshader","--use-gl=angle","--use-angle=swiftshader",
    "--disable-background-timer-throttling","--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows","about:blank"],{stdio:"ignore"});
  browsers.push({child,profile});
  return {child,profile};
}
function killBrowser(entry) {
  if (!entry) return;
  if (remote) { remote.stop(entry); return; }
  try {entry.child.kill("SIGTERM");} catch {}
  setTimeout(()=>{try{entry.child.kill("SIGKILL");}catch{}},2000);
  setTimeout(()=>{try{rmSync(entry.profile,{recursive:true,force:true});}catch{}},4000);
}

async function runOnce(hero,index,attempt) {
  const dir=mkdtempSync(join(tmpdir(),`odin-par-${hero}-`));
  const logPath=join("artifacts/logs",`parallel-${stamp}-${hero}${attempt?"-r"+attempt:""}.log`);
  const out=createWriteStream(logPath);
  let entry=null, port=null;
  const env={...process.env,ODIN_OUTPUT:dir};
  try {
    if (remote && !isolate) {
      env.ODIN_CDP=`http://127.0.0.1:${basePort}`;
      env.ODIN_KEEP_CACHE="1";
      env.ODIN_BOOT_TRIES=env.ODIN_BOOT_TRIES||"2";
      env.ODIN_BOOT_TIMEOUT=env.ODIN_BOOT_TIMEOUT||"35000";
    } else if (isolate) {
      port=basePort+index;
      if (remote) {
        const profile=`odin-edge-${stamp}-${hero}${attempt?"-r"+attempt:""}`;
        entry=await remote.launch(port,profile,{url:"about:blank"});
        env.ODIN_CDP=`http://127.0.0.1:${port}`;
        env.ODIN_KEEP_CACHE="1";
        env.ODIN_BOOT_TRIES=env.ODIN_BOOT_TRIES||"2";
        env.ODIN_BOOT_TIMEOUT=env.ODIN_BOOT_TIMEOUT||"35000";
      } else {
        entry=launchBrowser(port);
        await waitCdp(port);
        env.ODIN_CDP=`http://127.0.0.1:${port}`;
        env.ODIN_BOOT_TRIES=env.ODIN_BOOT_TRIES||"2";
        env.ODIN_BOOT_TIMEOUT=env.ODIN_BOOT_TIMEOUT||"20000";
      }
    }
  } catch (error) {
    out.end(); killBrowser(entry);
    return {hero,code:null,pass:false,timedOut:false,logPath,text:"",error:String(error)};
  }
  return new Promise(resolve=>{
    let text="", timedOut=false;
    const argv=["tools/walk_reading.mjs",`--hero=${hero}`];
    if (seed) argv.push(`--seed=${seed}`);
    const child=spawn(process.execPath,argv,{cwd:process.cwd(),env,stdio:["ignore","pipe","pipe"]});
    child.stdout.on("data",d=>{text+=d;out.write(d);});
    child.stderr.on("data",d=>{text+=d;out.write(d);});
    const timer=setTimeout(()=>{timedOut=true;child.kill("SIGTERM");},timeoutMs);
    const finish=(code,error)=>{
      clearTimeout(timer);
      out.end();
      killBrowser(entry);
      const pass=code===0 && text.includes(`PASS {"hero":"${hero}"`);
      resolve({hero,code,pass,timedOut,logPath,text,error});
    };
    child.on("exit",code=>finish(code));
    child.on("error",err=>finish(null,String(err)));
  });
}

// A headless browser can wedge before the first room. If a run never reached
// a room or a film, retry it against a brand-new browser process.
async function runOne(hero,index) {
  let last=null;
  for (let attempt=0; attempt<=bookRetries; attempt++) {
    last=await runOnce(hero,index,attempt);
    if (last.pass || /room |film |card /.test(last.text||"")) break;
    if (attempt<bookRetries)
      console.warn("book retry",hero,attempt+1,"/",bookRetries,"boot-only failure");
  }
  return last;
}

// Optional stagger when several books share one browser process.
// Isolated browsers start together.
const queue=selected.map((hero,i)=>({hero,i,delay:isolate&&!remote?0:i*stagger})), results=[];
async function worker() {
  while (queue.length) {
    const job=queue.shift();
    if (job.delay) await new Promise(r=>setTimeout(r, job.delay*1000));
    results.push(await runOne(job.hero,job.i));
  }
}
await Promise.all(Array.from({length:Math.min(jobs,selected.length)},worker));
results.sort((a,b)=>heroes.indexOf(a.hero)-heroes.indexOf(b.hero));
let failed=0;
for (const r of results) {
  const state=r.pass?"PASS":r.timedOut?"TIMEOUT":"FAIL";
  if (!r.pass) failed++;
  console.log(state,r.hero,"exit",r.code,"log",r.logPath);
  if (!r.pass) console.log((r.text||r.error||"").split("\n").slice(-12).join("\n"));
}
console.log(failed?`FAIL ${failed}/${results.length}`:`PASS ${results.length}/${results.length} books`);
for (const entry of browsers) killBrowser(entry);
if (remote) {
  if (sharedRemote) await remote.stop(sharedRemote);
  await remote.stopAll("odin-edge-"+stamp+"-");
  remote.closeTunnel();
}
process.exit(failed?1:0);
