// Prints Virgil's brain fingerprint (SPEC §18.4) — anyone can recompute it from the repo.
import { computeFingerprint, DECISION_FILES } from "../src/fingerprint.js";

const f = computeFingerprint();
console.log(f.fingerprint);
for (const n of DECISION_FILES) console.log(`  ${n.padEnd(14)} ${f.files[n]}…`);
console.log("  + SPEC, RESCUE and RULES numbers in config.js");
