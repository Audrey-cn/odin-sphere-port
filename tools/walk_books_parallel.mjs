#!/usr/bin/env node
// Development regression: run one book per isolated CDP context, concurrently.
// Each child is tools/walk_reading.mjs --hero=<name>, so storage and loader
// state are private. Final acceptance still uses one serial --all-books run.
import {spawn} from "node:child_process";
import {mkdtempSync,createWriteStream,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const heroes=["gwen","cornelius","mercedes","oswald","velvet"];
const args=process.argv.slice(2);
const jobsArg=args.find(a=>a.startsWith("--jobs="))?.slice(7);
const timeoutArg=args.find(a=>a.startsWith("--timeout="))?.slice(10);
const only=args.find(a=>a.startsWith("--heroes="))?.slice(9);
const seed=args.find(a=>a.startsWith("--seed="))?.slice(7);
const jobs=Number(jobsArg||5);
const timeoutMs=Number(timeoutArg||25)*60000;
const selected=only?only.split(",").filter(Boolean):heroes;
for (const h of selected) if (!heroes.includes(h)) throw Error("unknown hero "+h);
if (!seed && selected.some(h=>h!=="gwen"))
  throw Error("non-gwen books need --seed=<complete.json> to unlock the shelf");

mkdirSync("artifacts/logs",{recursive:true});
const stamp=new Date().toISOString().replace(/[-:T]/g,"").slice(0,14);
console.log("parallel regression",stamp,"jobs",jobs,"heroes",selected.join(","));

function runOne(hero) {
  return new Promise(resolve=>{
    const dir=mkdtempSync(join(tmpdir(),`odin-par-${hero}-`));
    const logPath=join("artifacts/logs",`parallel-${stamp}-${hero}.log`);
    const out=createWriteStream(logPath);
    let text="", timedOut=false;
    const argv=["tools/walk_reading.mjs",`--hero=${hero}`];
    if (seed) argv.push(`--seed=${seed}`);
    const child=spawn(process.execPath,argv,{
      cwd:process.cwd(), env:{...process.env,ODIN_OUTPUT:dir}, stdio:["ignore","pipe","pipe"],
    });
    child.stdout.on("data",d=>{text+=d;out.write(d);});
    child.stderr.on("data",d=>{text+=d;out.write(d);});
    const timer=setTimeout(()=>{timedOut=true;child.kill("SIGTERM");},timeoutMs);
    child.on("exit",code=>{
      clearTimeout(timer);
      out.end();
      const pass=code===0 && text.includes(`PASS {"hero":"${hero}"`);
      resolve({hero,code,pass,timedOut,logPath,text});
    });
    child.on("error",err=>{
      clearTimeout(timer);out.end();
      resolve({hero,code:null,pass:false,timedOut,logPath,text,error:String(err)});
    });
  });
}

const queue=selected.slice(), results=[];
async function worker() {
  while (queue.length) {
    const hero=queue.shift();
    results.push(await runOne(hero));
  }
}
await Promise.all(Array.from({length:Math.min(jobs,selected.length)},worker));
results.sort((a,b)=>heroes.indexOf(a.hero)-heroes.indexOf(b.hero));
let failed=0;
for (const r of results) {
  const state=r.pass?"PASS":r.timedOut?"TIMEOUT":"FAIL";
  if (!r.pass) failed++;
  console.log(state,r.hero,"exit",r.code,"log",r.logPath);
  if (!r.pass) console.log((r.text||"").split("\n").slice(-12).join("\n"));
}
console.log(failed?`FAIL ${failed}/${results.length}`:`PASS ${results.length}/${results.length} books`);
process.exit(failed?1:0);
