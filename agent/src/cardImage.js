// Player card as a collectible, game-style card image (PNG, 750×1050). Display only.
// Every number on it comes from computeCard() (real-market events only); nothing is invented.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const TIER = { Rookie: ["#cd7f32", "#5a3414"], Starter: ["#c9d6e3", "#3d5368"], Veteran: ["#f5c242", "#6b4a00"] };

/** @param card computeCard() result · @param wordmark data: URI of the Virgil wordmark (optional) */
export function cardSvg(card, wordmark = null) {
  const [metal, deep] = TIER[card.level] ?? TIER.Starter;
  const acc = /Call accuracy: (\d+)%/.exec(card.accuracy ?? "")?.[1] ?? "—";
  const stats = [["SAV", card.saves, "Saves"], ["CS", card.cleanSheets, "Clean sheets"], ["VAR", card.varCalls, "VAR calls"],
    ["RED", card.redCards, "Red Cards"], ["ACC", acc === "—" ? "—" : `${acc}%`, "Call accuracy"], ["MAT", card.matches, "Reports"]];
  const since = card.since ? new Date(card.since).toISOString().slice(0, 10) : "—";
  const cell = ([k, v, label], i) => {
    const x = i % 2 === 0 ? 150 : 430, y = 690 + Math.floor(i / 2) * 92;
    return `<text x="${x}" y="${y}" font-size="54" font-weight="800" fill="#ffffff">${esc(v)}</text>
      <text x="${x + 118}" y="${y - 2}" font-size="30" font-weight="700" fill="${metal}" letter-spacing="2">${esc(k)}</text>
      <text x="${x}" y="${y + 26}" font-size="17" fill="#8fa6bb">${esc(label)}</text>`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="750" height="1050" viewBox="0 0 750 1050" font-family="Helvetica Neue, Helvetica, Arial, sans-serif">
  <defs>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${metal}"/><stop offset=".5" stop-color="#ffffff" stop-opacity=".9"/><stop offset="1" stop-color="${metal}"/></linearGradient>
    <radialGradient id="glow" cx="50%" cy="30%" r="65%"><stop offset="0" stop-color="#22c3e6" stop-opacity=".75"/><stop offset=".55" stop-color="#0b2a4a"/><stop offset="1" stop-color="#040b16"/></radialGradient>
    <linearGradient id="shine" x1="0" y1="0" x2="1" y2="1"><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".12"/><stop offset=".65" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <clipPath id="shape"><path d="M75 20 H675 L730 80 V900 Q730 940 700 960 L375 1035 L50 960 Q20 940 20 900 V80 Z"/></clipPath>
  </defs>
  <path d="M75 20 H675 L730 80 V900 Q730 940 700 960 L375 1035 L50 960 Q20 940 20 900 V80 Z" fill="url(#glow)" stroke="url(#rim)" stroke-width="10"/>
  <g clip-path="url(#shape)">
    ${Array.from({ length: 14 }, (_, i) => `<circle cx="375" cy="330" r="${60 + i * 34}" fill="none" stroke="#22c3e6" stroke-opacity="${0.16 - i * 0.01}"/>`).join("")}
    <rect width="750" height="1050" fill="url(#shine)"/>
  </g>
  <text x="90" y="150" font-size="34" font-weight="800" fill="${metal}" letter-spacing="3">${esc(card.level.toUpperCase())}</text>
  <text x="90" y="190" font-size="22" fill="#e8f3fb" letter-spacing="4">DEF</text>
  <g transform="translate(90 220)"><path d="M28 0 L56 12 V38 C56 56 44 68 28 76 C12 68 0 56 0 38 V12 Z" fill="none" stroke="${metal}" stroke-width="5"/><path d="M16 36 L26 46 L42 26" fill="none" stroke="#ffffff" stroke-width="5"/></g>
  ${wordmark ? `<image href="${wordmark}" xlink:href="${wordmark}" x="195" y="190" width="420" height="300" preserveAspectRatio="xMidYMid meet"/>` : `<text x="405" y="360" font-size="120" font-weight="800" fill="#e8f3fb" text-anchor="middle">V</text>`}
  <line x1="90" y1="525" x2="660" y2="525" stroke="url(#rim)" stroke-width="3"/>
  <text x="375" y="590" font-size="64" font-weight="800" fill="#ffffff" text-anchor="middle" letter-spacing="10">VIRGIL</text>
  <text x="375" y="625" font-size="20" fill="#8fe9ff" text-anchor="middle" letter-spacing="3">YOUR LOAN'S LAST LINE OF DEFENCE</text>
  ${stats.map(cell).join("")}
  <line x1="375" y1="650" x2="375" y2="920" stroke="${metal}" stroke-opacity=".5" stroke-width="2"/>
  <text x="375" y="955" font-size="16" fill="#8fa6bb" text-anchor="middle">Real-market events since ${esc(since)} · Hedera testnet</text>
  <text x="375" y="980" font-size="14" fill="#5f7890" text-anchor="middle">Drills and game rounds don't count · from public Match Reports</text>
  <rect x="0" y="0" width="750" height="1050" fill="${deep}" opacity="0"/>
</svg>`;
}

export async function cardPng(card, wordmark = null) {
  const { Resvg } = await import("@resvg/resvg-js");
  return new Resvg(cardSvg(card, wordmark), { font: { loadSystemFonts: true, defaultFontFamily: "Helvetica" } }).render().asPng();
}
