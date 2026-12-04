// Automatic restart (SPEC §16 "Process dies anyway → process manager restarts it") on macOS,
// using launchd (built in; nothing to install). Run from /agent:
//   npm run service -- install      start Virgil LIVE + the dashboard now, at every login, and after any crash
//   npm run service -- stop         stop both cleanly (state saved) and keep them stopped until `start`
//   npm run service -- start        start them again
//   npm run service -- restart      stop + start (e.g. to pick up new code)
//   npm run service -- status       running or not, process ids, last exit code
//   npm run service -- logs         last 40 lines of each log
//   npm run service -- uninstall    stop and remove the services
// Options for install: --dry-run (agent without --execute) · --no-dashboard · --virgil-args "--calm 600"
// A clean stop (Ctrl+C / `stop`) is NOT restarted; a crash or kill is (after 10 s).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = path.resolve(__dirname, "..");
const DASH_DIR = path.resolve(AGENT_DIR, "../dashboard");
const LOG_DIR = path.join(AGENT_DIR, "logs");
const PLIST_DIR = path.join(os.homedir(), "Library/LaunchAgents");
const DOMAIN = `gui/${process.getuid()}`;
const argv = process.argv.slice(2);
const cmd = argv[0] ?? "status";
const has = (f) => argv.includes(`--${f}`);
const opt = (f) => { const i = argv.indexOf(`--${f}`); return i > -1 ? argv[i + 1] : undefined; };

const SERVICES = {
  agent: { label: "com.virgil.agent", dir: AGENT_DIR, log: "virgil.service.log" },
  dashboard: { label: "com.virgil.dashboard", dir: DASH_DIR, log: "dashboard.service.log" },
};
const plistPath = (s) => path.join(PLIST_DIR, `${s.label}.plist`);
const installed = () => Object.values(SERVICES).filter((s) => fs.existsSync(plistPath(s)));

const esc = (x) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function plist(s, args) {
  const arr = (xs) => xs.map((x) => `    <string>${esc(x)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${s.label}</string>
  <key>ProgramArguments</key>
  <array>
${arr([process.execPath, ...args])}
  </array>
  <key>WorkingDirectory</key><string>${esc(s.dir)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${esc(path.dirname(process.execPath))}:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>90</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${esc(path.join(LOG_DIR, s.log))}</string>
  <key>StandardErrorPath</key><string>${esc(path.join(LOG_DIR, s.log))}</string>
</dict>
</plist>
`;
}

const launchctl = (...a) => execFileSync("launchctl", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const tryLaunchctl = (...a) => { try { return launchctl(...a); } catch (e) { return null; } };
const loaded = (s) => tryLaunchctl("print", `${DOMAIN}/${s.label}`);

function start(s) {
  if (!loaded(s)) launchctl("bootstrap", DOMAIN, plistPath(s));
  else launchctl("kickstart", `${DOMAIN}/${s.label}`);
}
function stop(s) {
  if (!loaded(s)) return;
  launchctl("bootout", `${DOMAIN}/${s.label}`); // SIGTERM → Virgil finishes its check, saves state, exits
  const until = Date.now() + 95_000;            // wait for the exit (launchd's ExitTimeOut is 90 s)
  while (loaded(s) && Date.now() < until) execFileSync("sleep", ["1"]);
}

function status() {
  const list = installed();
  if (!list.length) return console.log("Not installed. Install with: npm run service -- install");
  for (const s of list) {
    const out = loaded(s);
    if (!out) { console.log(`${s.label}: stopped`); continue; }
    const pid = out.match(/\bpid = (\d+)/)?.[1];
    const exit = out.match(/last exit code = (.+)/)?.[1];
    const args = out.match(/arguments = \{([\s\S]*?)\}/)?.[1].trim().split(/\s+/).slice(1).join(" ");
    console.log(`${s.label}: ${pid ? `running (process ${pid})` : "waiting to restart"} · ${args}` +
      (exit && exit !== "(never exited)" ? ` · last exit ${exit}` : ""));
  }
  console.log(`Logs: ${LOG_DIR}`);
}

function inUse(pattern) {
  try { return execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" }).trim().split("\n").filter(Boolean); }
  catch { return []; }
}

switch (cmd) {
  case "install": {
    // A copy started by hand would hold the lock / the port: say so instead of a confusing crash loop.
    const manual = { agent: inUse("scripts/virgil.js"), dashboard: inUse("node server.js") };
    const wanted = has("no-dashboard") ? ["agent"] : ["agent", "dashboard"];
    for (const k of wanted) if (!loaded(SERVICES[k]) && manual[k].length) {
      console.error(`The ${k} is already running by hand (process ${manual[k].join(", ")}). ` +
        `Stop it first (Ctrl+C in its Terminal), then run install again.`);
      process.exit(1);
    }
    fs.mkdirSync(PLIST_DIR, { recursive: true });
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const virgilArgs = ["scripts/virgil.js", ...(has("dry-run") ? [] : ["--execute"]),
      ...(opt("virgil-args")?.split(/\s+/).filter(Boolean) ?? [])];
    const defs = { agent: virgilArgs, dashboard: ["server.js", "--drills"] };
    for (const k of wanted) {
      const s = SERVICES[k];
      stop(s);
      fs.writeFileSync(plistPath(s), plist(s, defs[k]));
      start(s);
      console.log(`Installed ${s.label}: node ${defs[k].join(" ")}`);
    }
    console.log("\nRuns now, at every login, and restarts after a crash. Clean stops stay stopped.");
    status();
    break;
  }
  case "start": for (const s of installed()) start(s); status(); break;
  case "stop": for (const s of installed()) stop(s); console.log("Stopped (Virgil saved its state)."); status(); break;
  case "restart": for (const s of installed()) { stop(s); start(s); } status(); break;
  case "uninstall":
    for (const s of installed()) { stop(s); fs.unlinkSync(plistPath(s)); console.log(`Removed ${s.label}`); }
    break;
  case "logs":
    for (const s of installed()) {
      const f = path.join(LOG_DIR, s.log);
      console.log(`── ${s.label} (${f})`);
      if (fs.existsSync(f)) console.log(fs.readFileSync(f, "utf8").trimEnd().split("\n").slice(-40).join("\n"));
    }
    break;
  case "status": status(); break;
  default:
    console.error("Usage: npm run service -- install|start|stop|restart|status|logs|uninstall");
    process.exit(1);
}
