// Telegram linking + bot tests (offline: fake Telegram API, temp folders, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ethers } from "ethers";
import { newCode, challengeMessage, verifyLink, writePending, takePending, hasPending, loadLinks, CODE, LINK_TTL_SEC } from "../src/telegramLink.js";
import { createTelegram } from "../src/telegram.js";
import { takeDecision } from "../src/review.js";

const TOKEN = "123456:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789";
const NOW = 1_800_000_000;
const borrower = ethers.Wallet.createRandom();
const stranger = ethers.Wallet.createRandom();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "virgil-tg-"));

async function signedRequest(wallet = borrower, signer = wallet, now = NOW) {
  const code = newCode(), expiresAt = now + LINK_TTL_SEC;
  const signature = await signer.signMessage(challengeMessage(wallet.address, code, expiresAt));
  return { wallet: wallet.address, code, expiresAt, signature };
}

// ── linking ──────────────────────────────────────────────────────────
test("codes are 8 unambiguous characters", () => {
  for (let i = 0; i < 50; i++) assert.match(newCode(), CODE);
});

test("verifyLink: right wallet passes; wrong signer, expired or edited fields fail", async () => {
  const req = await signedRequest();
  assert.deepEqual(verifyLink(req, NOW), { ok: true, wallet: borrower.address });
  assert.match(verifyLink(await signedRequest(borrower, stranger), NOW).error, /not from this wallet/);
  assert.match(verifyLink(req, req.expiresAt).error, /expired/);
  assert.equal(verifyLink({ ...req, code: newCode() }, NOW).ok, false);           // signature was for another code
  assert.equal(verifyLink({ ...req, wallet: stranger.address }, NOW).ok, false);  // claims someone else's loan
  assert.equal(verifyLink({ ...req, signature: "0x1234" }, NOW).ok, false);
  assert.match(verifyLink({ ...req, expiresAt: NOW + 86_400 }, NOW).error, /bad expiry/);
});

test("pending links are one-use and re-verified when taken", async () => {
  const dir = tmp(), req = await signedRequest();
  writePending(dir, req);
  assert.ok(hasPending(dir, req.code));
  assert.equal(takePending(dir, req.code, NOW).ok, true);
  assert.equal(hasPending(dir, req.code), false);
  assert.match(takePending(dir, req.code, NOW).error, /unknown or used/);
  // A forged file (no valid signature) is refused even though it exists.
  const forged = { ...(await signedRequest()), wallet: stranger.address };
  writePending(dir, forged);
  assert.equal(takePending(dir, forged.code, NOW).ok, false);
  assert.throws(() => writePending(dir, { ...req, code: "../../x" }), /bad code/);
});

// ── bot ──────────────────────────────────────────────────────────────
function setup({ ownerChatId = "999", review } = {}) {
  const dir = tmp(), decisionsDir = tmp(), calls = [];
  let msgId = 0;
  const fetchFn = async (url, init) => {
    const method = url.split("/").pop(), body = JSON.parse(init.body);
    calls.push({ method, body });
    return { ok: true, json: async () => ({ ok: true, result: method === "sendMessage" ? { message_id: ++msgId } : true }) };
  };
  const state = { wallets: { [borrower.address.toLowerCase()]: { review: review ?? null } } };
  const latest = { [borrower.address]: { time: NOW - 30, verdict: { state: "CALM", score: 167n * 10n ** 16n, gapBps: 10n }, loan: { ok: true, benchTinybars: 15_000_000_000n } } };
  const bot = createTelegram({ token: TOKEN, ownerChatId, ownerWallet: borrower.address, watched: [borrower.address], state,
    latest: () => latest, decisionsDir, dir, fetchFn, now: () => NOW });
  const sent = () => calls.filter((c) => c.method === "sendMessage");
  return { bot, calls, sent, dir, decisionsDir, state };
}
const msg = (chatId, text) => ({ message: { chat: { id: Number(chatId), type: "private" }, text } });
const tap = (chatId, data) => ({ callback_query: { id: "q1", data, from: { id: Number(chatId), username: "jay" }, message: { chat: { id: Number(chatId) } } } });
const pendingReview = () => ({ id: "r1800000000", status: "PENDING", expiresAt: NOW + 600 });

test("bad config is refused", () => {
  assert.throws(() => createTelegram({ token: "nope", watched: [], state: { wallets: {} } }), /invalid format/);
  assert.throws(() => createTelegram({ token: TOKEN, ownerChatId: "@me", watched: [], state: { wallets: {} } }), /must be a number/);
});

test("/start <code> links the chat to the signed wallet; alerts then reach it", async () => {
  const { bot, sent, dir } = setup();
  const req = await signedRequest(); writePending(dir, req);
  await bot.handleUpdate(msg("555", `/start ${req.code}`));
  assert.match(sent().at(-1).body.text, /Connected to loan/);
  assert.deepEqual(loadLinks(dir).map((l) => [l.chatId, l.wallet]), [["555", borrower.address]]);
  assert.deepEqual(bot.chatsFor(borrower.address).sort(), ["555", "999"]);
  // The same code can't be used twice (e.g. by someone who saw the link).
  await bot.handleUpdate(msg("666", `/start ${req.code}`));
  assert.match(sent().at(-1).body.text, /Couldn't link/);
  assert.equal(bot.chatsFor(borrower.address).includes("666"), false);
});

test("a wallet Virgil doesn't protect can't be linked", async () => {
  const { bot, sent, dir } = setup();
  const req = await signedRequest(stranger); writePending(dir, req);
  await bot.handleUpdate(msg("555", `/start ${req.code}`));
  assert.match(sent().at(-1).body.text, /isn't protecting/);
  assert.equal(loadLinks(dir).length, 0);
});

test("review buttons: sent to linked chats, a tap writes the decision once and removes the buttons", async () => {
  const { bot, calls, decisionsDir } = setup({ review: pendingReview() });
  await bot.sendReview(borrower.address, "r1800000000", "VAR Review needed");
  const withButtons = calls.find((c) => c.method === "sendMessage");
  assert.deepEqual(withButtons.body.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["a:r1800000000", "r:r1800000000"]);
  await bot.handleUpdate(tap("999", "a:r1800000000"));
  assert.ok(calls.some((c) => c.method === "editMessageText" && /Approved by @jay/.test(c.body.text)));
  assert.match(calls.at(-1).body.text, /Approved/);
  assert.equal(takeDecision(decisionsDir, "r1800000000"), "approve");
  await bot.handleUpdate(tap("999", "r:r1800000000"));
  assert.match(calls.at(-1).body.text, /Already answered/);
  assert.equal(takeDecision(decisionsDir, "r1800000000"), null); // the second tap wrote nothing
});

test("a chat not linked to the wallet can't decide; closed or unknown reviews can't be decided", async () => {
  const s1 = setup({ review: pendingReview() });
  await s1.bot.handleUpdate(tap("777", "a:r1800000000"));
  assert.match(s1.calls.at(-1).body.text, /isn't linked/);
  assert.equal(takeDecision(s1.decisionsDir, "r1800000000"), null);

  const s2 = setup({ review: { ...pendingReview(), expiresAt: NOW - 1 } });
  await s2.bot.handleUpdate(tap("999", "r:r1800000000"));
  assert.match(s2.calls.at(-1).body.text, /already closed/);

  await s2.bot.handleUpdate(tap("999", "a:r123"));
  assert.match(s2.calls.at(-1).body.text, /no longer exists/);
  await s2.bot.handleUpdate(tap("999", "x:anything"));
  assert.match(s2.calls.at(-1).body.text, /Unknown button/);
});

test("/status, /unlink, help, and group chats are ignored", async () => {
  const { bot, sent, dir } = setup();
  await bot.handleUpdate(msg("999", "/status"));
  assert.match(sent().at(-1).body.text, /Holding the Line[\s\S]*Health 1.67 · price gap 0.10% · Bench 150.00 HBAR/);
  await bot.handleUpdate(msg("555", "/status"));
  assert.match(sent().at(-1).body.text, /No loan is linked/);
  await bot.handleUpdate(msg("555", "hi"));
  assert.match(sent().at(-1).body.text, /Connect Telegram/);

  const req = await signedRequest(); writePending(dir, req);
  await bot.handleUpdate(msg("555", `/start ${req.code}`));
  await bot.handleUpdate(msg("555", "/unlink"));
  assert.match(sent().at(-1).body.text, /Unlinked/);
  assert.deepEqual(bot.chatsFor(borrower.address), ["999"]);
  await bot.handleUpdate(msg("999", "/unlink"));
  assert.match(sent().at(-1).body.text, /owner chat/);

  const before = sent().length;
  await bot.handleUpdate({ message: { chat: { id: -100, type: "group" }, text: "/status" } });
  assert.equal(sent().length, before);
});

test("poll processes updates in order and advances the offset", async () => {
  const handled = [];
  let n = 0;
  const fetchFn = async (url, init) => {
    const method = url.split("/").pop(), body = JSON.parse(init.body);
    if (method === "getUpdates") {
      n++;
      const result = n === 1 ? [{ update_id: 5, message: { chat: { id: 1, type: "private" }, text: "/help" } }] : [];
      handled.push(body.offset);
      return { ok: true, json: async () => ({ ok: true, result }) };
    }
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) };
  };
  const bot = createTelegram({ token: TOKEN, watched: [], state: { wallets: {} }, dir: tmp(), decisionsDir: tmp(), fetchFn });
  await bot.poll(() => n >= 2, async () => {});
  assert.deepEqual(handled, [0, 6]);
});
