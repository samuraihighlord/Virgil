// Player card (BUILD-SPEC §19.2): Virgil's stats from its public Match Reports (HCS) + the
// referee track record. Counts REAL-market events only: drills (demoMode) and anything inside a
// game round (agent/data/game.json) are excluded. Read-only; never on the rescue path.

const RESCUED = 1.55; // a rescue counts as a save once the next report shows ≥ 1.55 (SPEC §5)
const DAY = 86_400;

const tsec = (iso) => Math.floor(Date.parse(iso) / 1000);
const inRounds = (t, rounds) => rounds.some((r) => t >= (r.startedAt ?? 0) - 5 && t <= (r.endedAt ?? Infinity) + 90);

/**
 * @param messages  Match Report bodies (v4), any order
 * @param rounds    game rounds [{ startedAt, endedAt }] (excluded windows)
 * @param level     Earned Power level name ("Starter" until §18.5 is built)
 * @param accuracy  referee accuracy() result or null
 */
export function computeCard(messages, { rounds = [], level = "Starter", accuracy = null, now = Math.floor(Date.now() / 1000) } = {}) {
  const ms = messages.filter((m) => m && m.v >= 4 && m.time).map((m) => ({ ...m, t: tsec(m.time) })).sort((a, b) => a.t - b.t);
  const real = ms.filter((m) => !m.demoMode && !inRounds(m.t, rounds));
  const byWallet = new Map();
  for (const m of ms) { if (!byWallet.has(m.wallet)) byWallet.set(m.wallet, []); byWallet.get(m.wallet).push(m); }

  let saves = 0, pending = 0;
  const highlights = [];
  for (const m of real) {
    if (!m.action || m.action === "NONE") continue;
    const list = byWallet.get(m.wallet), i = list.indexOf(m);
    const next = list.slice(i + 1).find((x) => x.score !== null);
    if (!next) { pending++; continue; }
    if (next.score >= RESCUED) {
      saves++;
      highlights.push({ time: m.time, wallet: m.wallet, kind: m.action, before: m.score, after: next.score,
        amountUsd: m.amountUsd, approval: m.approval, tx: m.tx, state: m.state });
    }
  }
  // VAR calls: reviews Virgil opened (a report that asks); Red Cards: entries into FROZEN.
  const varCalls = real.filter((m) => m.approval === "PENDING_REVIEW").length;
  let redCards = 0;
  for (const list of byWallet.values()) {
    let prev = null;
    for (const m of list) {
      if (m.state === "FROZEN" && prev !== "FROZEN" && !m.demoMode && !inRounds(m.t, rounds)) redCards++;
      prev = m.state;
    }
  }
  // Clean sheets: whole UTC days since the first report with no real report below 1.0.
  let cleanSheets = 0;
  if (ms.length) {
    const first = Math.floor(ms[0].t / DAY), today = Math.floor(now / DAY);
    for (let d = first; d < today; d++) {
      if (!real.some((m) => Math.floor(m.t / DAY) === d && m.score !== null && m.score < 1)) cleanSheets++;
    }
  }
  return {
    name: "Virgil", position: "Defender", level, saves, pendingSaves: pending, cleanSheets, varCalls, redCards,
    accuracy: accuracy?.text ?? "not enough data yet (n = 0)",
    matches: real.length, since: ms[0]?.time ?? null,
    highlights: highlights.reverse().slice(0, 10),
  };
}

/** Every Match Report body on `topicId` from the mirror node (paged; newest last). */
export async function fetchMatchReports(mirrorUrl, topicId, { fetchFn = fetch, max = 2_000 } = {}) {
  const out = [];
  let url = `${mirrorUrl}/api/v1/topics/${topicId}/messages?order=asc&limit=100`;
  while (url && out.length < max) {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`mirror HTTP ${res.status}`);
    const j = await res.json();
    for (const m of j.messages ?? []) {
      try { out.push(JSON.parse(Buffer.from(m.message, "base64").toString("utf8"))); } catch { /* not ours */ }
    }
    url = j.links?.next ? `${mirrorUrl}${j.links.next}` : null;
  }
  return out;
}

/** Telegram /card text. */
export function cardText(c) {
  return [`🃏 Virgil · ${c.position} · ${c.level}`,
    `Saves ${c.saves}${c.pendingSaves ? ` (+${c.pendingSaves} confirming)` : ""} · Clean sheets ${c.cleanSheets}`,
    `VAR calls ${c.varCalls} · Red Cards ${c.redCards}`,
    `Referee: ${c.accuracy}`,
    "Real-market events only — drills and game rounds don't count."].join("\n");
}
