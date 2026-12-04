// Match highlight image after a rescue (BUILD-SPEC §19.2): an SVG card rendered to PNG
// (Telegram's sendPhoto can't show SVG). Display only; never on the rescue path.

const COLOR = { CALM: "#22c3e6", REAL_DROP: "#f5a524", SUSPICIOUS: "#a78bfa", FROZEN: "#f43f5e" };
const NAME = { CALM: "Holding the Line", REAL_DROP: "Under Pressure", SUSPICIOUS: "VAR Check", FROZEN: "Red Card" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const f2 = (x) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? "—" : Number(x).toFixed(2));

/**
 * @param h { state, kind: "BENCH"|"DROP_DEEP", before, after, hbar, usd, time (ISO), tx, label?: "DEMO"|"GAME", approval? }
 */
export function highlightSvg(h) {
  const c = COLOR[h.state] ?? COLOR.REAL_DROP;
  const bench = h.kind === "BENCH" || h.kind === "BENCH_ADD_COLLATERAL";
  const amt = h.hbar === null || h.hbar === undefined ? null : f2(h.hbar);
  const move = bench ? (amt ? `${amt} HBAR from the Bench` : "Bench rescue") : (amt ? `Sold ${amt} HBAR, repaid debt` : "Drop Deep: sold collateral, repaid debt");
  const how = h.approval === "APPROVED" ? "you approved it" : h.approval === "AUTO_EMERGENCY" ? "Emergency override" : "automatic";
  const when = h.time ? new Date(h.time).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
  // Ball position: health 1.0 (goal line, left) → 2.0 (right).
  const x = (s) => 120 + Math.max(0, Math.min(1, (Number(s) - 1) / 1)) * 960;
  const label = h.label ? `<rect x="960" y="44" rx="14" width="${h.label.length * 16 + 34}" height="34" fill="${h.label === "GAME" ? "#f5c242" : "#f0abfc"}"/>
    <text x="${977 + h.label.length * 8}" y="68" font-size="18" font-weight="800" fill="#1a0e00" text-anchor="middle">${esc(h.label)}</text>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="Helvetica Neue, Helvetica, Arial, sans-serif">
  <defs>
    <radialGradient id="bg" cx="50%" cy="-10%" r="90%"><stop offset="0" stop-color="${c}" stop-opacity=".45"/><stop offset=".55" stop-color="#0a1a2e"/><stop offset="1" stop-color="#040b16"/></radialGradient>
    <linearGradient id="turf" x1="0" x2="1"><stop offset="0" stop-color="#f43f5e" stop-opacity=".35"/><stop offset=".12" stop-color="#0f2742"/><stop offset="1" stop-color="#0f2742"/></linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <text x="60" y="78" font-size="30" font-weight="800" letter-spacing="6" fill="#e8f3fb">VIRGIL</text>
  <text x="60" y="106" font-size="16" fill="#8fa6bb">MATCH HIGHLIGHT · ${esc(when)}</text>
  ${label}
  <text x="60" y="190" font-size="54" font-weight="800" fill="${c}">${esc(NAME[h.state] ?? h.state)} — SAVED</text>
  <text x="60" y="240" font-size="28" fill="#e8f3fb">${esc(move)} · $${f2(h.usd)} · ${esc(how)}</text>
  <rect x="120" y="300" width="960" height="190" rx="18" fill="url(#turf)" stroke="#a0d7ff44"/>
  ${[1.1, 1.3, 1.5].map((s) => `<line x1="${x(s)}" y1="300" x2="${x(s)}" y2="490" stroke="#a0d7ff44" stroke-dasharray="6 8"/><text x="${x(s)}" y="515" font-size="15" fill="#5f7890" text-anchor="middle">${s}</text>`).join("")}
  <text x="120" y="290" font-size="15" fill="#f43f5e">◂ 1.0 liquidation line</text>
  <line x1="${x(h.before)}" y1="395" x2="${x(h.after)}" y2="395" stroke="${c}" stroke-width="5" stroke-dasharray="2 12" stroke-linecap="round"/>
  <circle cx="${x(h.before)}" cy="395" r="16" fill="#f5c242" opacity=".45"/>
  <circle cx="${x(h.after)}" cy="395" r="22" fill="#f5c242" stroke="#fff" stroke-width="3"/>
  <text x="${x(h.before)}" y="360" font-size="22" fill="#8fa6bb" text-anchor="middle">${f2(h.before)}</text>
  <text x="${x(h.after)}" y="355" font-size="34" font-weight="800" fill="#e8f3fb" text-anchor="middle">${f2(h.after)}</text>
  <text x="60" y="580" font-size="22" fill="#e8f3fb">Health ${f2(h.before)} → ${f2(h.after)}</text>
  <text x="1140" y="580" font-size="17" fill="#8fa6bb" text-anchor="end">${h.tx ? `tx ${esc(String(h.tx).slice(0, 18))}… · hashscan.io` : ""}</text>
</svg>`;
}

/** PNG bytes (Buffer). Throws if the renderer is missing — callers fall back to text. */
export async function highlightPng(h) {
  const { Resvg } = await import("@resvg/resvg-js");
  return new Resvg(highlightSvg(h), { font: { loadSystemFonts: true, defaultFontFamily: "Helvetica" }, fitTo: { mode: "width", value: 1200 } }).render().asPng();
}
