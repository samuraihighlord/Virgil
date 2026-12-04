// Single-instance lock (SPEC §16): two live Virgils watching the same loan could both act on
// it, so a second copy refuses to start. The lock holds the process id; a lock left by a
// process that has died (power loss, kill -9) is taken over automatically.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LOCK_PATH = path.resolve(__dirname, "../data/virgil.lock");

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; }
};

/** Take the lock. Returns a release function; throws if another live Virgil holds it. */
export function acquireLock(file = DEFAULT_LOCK_PATH, pid = process.pid, isAlive = alive) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(pid), { flag: "wx" }); // fails if the file exists
      return () => { try { if (fs.readFileSync(file, "utf8").trim() === String(pid)) fs.unlinkSync(file); } catch {} };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      const other = Number(fs.readFileSync(file, "utf8").trim());
      if (Number.isInteger(other) && other > 0 && other !== pid && isAlive(other)) {
        throw new Error(`Virgil is already running (process ${other}). Stop it first ` +
          `(Ctrl+C in its Terminal, or \`npm run service -- stop\` if it runs as a service).`);
      }
      fs.unlinkSync(file); // stale lock from a dead process → take it over
    }
  }
  throw new Error("couldn't take the Virgil lock");
}
