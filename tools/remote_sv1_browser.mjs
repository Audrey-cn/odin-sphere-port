#!/usr/bin/env node
// Remote hard-accelerated browser lane for sv1-win (Windows, Intel Iris Xe).
//
// The Mac serves the game on 127.0.0.1:8765; a single SSH connection carries
//  -R 8765   so the remote Edge can reach the Mac server without copying data,
//  -L 9300.. so CDP comes back to the Mac.
// Edge runs on the remote virtual display with ANGLE/D3D11 (never swiftshader).
// Each launch holds its SSH session for the browser's lifetime; cleanup stops
// only processes whose command line carries this module's unique profile name.
//
// CLI:
//   node tools/remote_sv1_browser.mjs tunnel
//   node tools/remote_sv1_browser.mjs launch --port=9300 --profile=odin-edge-demo
//   node tools/remote_sv1_browser.mjs kill --profile=odin-edge-demo
//   node tools/remote_sv1_browser.mjs stop-all
import {spawn} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";

export const HOST = process.env.ODIN_REMOTE_HOST || "sv1-win";
export const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
export const BASE_PORT = Number(process.env.ODIN_REMOTE_PORT || 9300);
export let tunnel = null;

const encode = script => Buffer.from(script, "utf16le").toString("base64");
const sshArgs = encoded => ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=20",
  HOST, "powershell", "-NoProfile", "-EncodedCommand", encoded];

export function ensureTunnel(ports = [BASE_PORT, BASE_PORT + 1, BASE_PORT + 2, BASE_PORT + 3, BASE_PORT + 4]) {
  if (tunnel && !tunnel.killed) return tunnel;
  const args = ["-N", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes",
    "-o", "ServerAliveInterval=15", "-R", "8765:127.0.0.1:8765"];
  for (const port of ports) args.push("-L", port + ":127.0.0.1:" + port);
  args.push(HOST);
  tunnel = spawn("ssh", args, {stdio: "ignore"});
  tunnel.on("exit", () => { tunnel = null; });
  return tunnel;
}

async function portOpen(port) {
  const net = await import("node:net");
  return new Promise(resolve => {
    const s = net.connect({host: "127.0.0.1", port});
    const done = ok => { try { s.destroy(); } catch {} resolve(ok); };
    s.setTimeout(600, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
}

export async function waitCdp(port, timeout = 40000) {
  const t0 = Date.now();
  do {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`, {signal: AbortSignal.timeout(1000)});
      if (r.ok) return await r.json();
    } catch {}
    await delay(300);
  } while (Date.now() - t0 < timeout);
  throw Error("remote CDP did not start on " + port);
}

// A held SSH session keeps the remote process tree alive; Stop-Process later
// is matched by the unique user-data-dir, never by image name.
export async function launch(port, profile, {url = "about:blank", headless = true} = {}) {
  ensureTunnel();
  const flags = [
    ...(headless ? ["--headless=new"] : []),
    "--enable-gpu", `--use-angle=${process.env.ODIN_REMOTE_ANGLE || "d3d11"}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-component-update",
    "--disable-sync", "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    url,
  ];
  const taskName = "OdinEdge_" + profile.replace(/[^A-Za-z0-9_-]/g, "").slice(-24);
  // An SSH session runs in session 0, where DirectComposition is denied and
  // ANGLE/D3D11 loses its device (GPU process exit_code=34). Registering the
  // browser as an interactive task runs it in the logged-in desktop session,
  // which yields the real Intel Iris Xe D3D11 adapter.
  const ps = `
$edge='${EDGE}'
$profile=Join-Path $env:TEMP '${profile.replace(/'/g, "''")}'
if (Test-Path $profile) { Remove-Item -Recurse -Force $profile -ErrorAction SilentlyContinue }
Get-ScheduledTask -TaskName '${taskName}' -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName '${taskName}' -Confirm:$false -ErrorAction SilentlyContinue
$arg='--user-data-dir="' + $profile + '" ' + '${flags.map(f => f.replace(/'/g, "''")).join(" ")}'
$act=New-ScheduledTaskAction -Execute $edge -Argument $arg
$pr=New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
Register-ScheduledTask -TaskName '${taskName}' -Action $act -Principal $pr -Force | Out-Null
Start-ScheduledTask -TaskName '${taskName}'
'LAUNCHED'
`;
  const child = spawn("ssh", sshArgs(encode(ps)), {stdio: "ignore"});
  const info = await waitCdp(port, 40000);
  return {child, port, profile, taskName, info};
}

export function killProfile(profile) {
  const safe = profile.replace(/'/g, "''");
  const ps = `
Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -like '*${safe}*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
`;
  return new Promise(resolve => {
    const child = spawn("ssh", sshArgs(encode(ps)), {stdio: "ignore"});
    child.on("exit", resolve);
    child.on("error", resolve);
  });
}

export async function stop(handle) {
  if (!handle) return;
  if (handle.taskName) {
    const ps = `
Get-ScheduledTask -TaskName '${handle.taskName}' -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName '${handle.taskName}' -Confirm:$false -ErrorAction SilentlyContinue
`;
    const child = spawn("ssh", sshArgs(encode(ps)), {stdio: "ignore"});
    await new Promise(resolve => child.on("exit", resolve));
  }
  await killProfile(handle.profile);
  try { handle.child?.kill("SIGTERM"); } catch {}
}

export async function stopAll(prefix = "odin-edge-") {
  const ps = `
Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -like '*${prefix}*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-ScheduledTask | Where-Object { $_.TaskName -like 'OdinEdge_*' } | ForEach-Object {
  Stop-ScheduledTask -TaskName $_.TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $_.TaskName -Confirm:$false -ErrorAction SilentlyContinue
}
`;
  const child = spawn("ssh", sshArgs(encode(ps)), {stdio: "ignore"});
  await new Promise(resolve => child.on("exit", resolve));
}

export function closeTunnel() {
  if (tunnel) { try { tunnel.kill("SIGTERM"); } catch {} tunnel = null; }
}

const args = process.argv.slice(2);
const arg = (name, fallback) => args.find(a => a.startsWith(name + "="))?.slice(name.length + 1) ?? fallback;
if (args[0] === "tunnel") {
  ensureTunnel();
  await waitCdp(BASE_PORT, 30000).then(() => console.log("tunnel + CDP ok"))
    .catch(() => console.log("tunnel up (no browser on " + BASE_PORT + ")"));
  process.exit(0);
} else if (args[0] === "launch") {
  const h = await launch(Number(arg("--port", BASE_PORT)), arg("--profile", "odin-edge-cli"));
  console.log("launched", h.profile, "port", h.port, h.info.Browser);
  process.exit(0);
} else if (args[0] === "kill") {
  await killProfile(arg("--profile", "odin-edge-cli"));
  console.log("killed", arg("--profile", "odin-edge-cli"));
} else if (args[0] === "stop-all") {
  await stopAll();
  closeTunnel();
  console.log("stopped all odin-edge profiles and tunnel");
}
