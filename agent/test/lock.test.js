import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireLock } from "../src/lock.js";

const tmpLock = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "virgil-lock-")), "virgil.lock");

test("a second live Virgil is refused; release frees the lock", () => {
  const file = tmpLock();
  const release = acquireLock(file, 111, () => true);
  assert.throws(() => acquireLock(file, 222, () => true), /already running \(process 111\)/);
  release();
  assert.equal(fs.existsSync(file), false);
  acquireLock(file, 222, () => true)();
});

test("a lock left by a dead process is taken over", () => {
  const file = tmpLock();
  fs.writeFileSync(file, "999");
  const release = acquireLock(file, 333, () => false);
  assert.equal(fs.readFileSync(file, "utf8"), "333");
  release();
});

test("release never deletes another process's lock", () => {
  const file = tmpLock();
  const release = acquireLock(file, 444, () => true);
  fs.writeFileSync(file, "555");
  release();
  assert.equal(fs.readFileSync(file, "utf8"), "555");
});
