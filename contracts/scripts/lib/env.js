// Shared helpers for testnet scripts: read required env vars and fail loudly.

/** Return env var `name` or throw a clear error (never fall back to a guess). */
function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env`);
  return value;
}

/** Pyth feed IDs are 32 bytes; accept them with or without the 0x prefix. */
function feedId() {
  const id = requireEnv("PYTH_HBAR_USD_FEED_ID");
  return id.startsWith("0x") ? id : `0x${id}`;
}

/** Refuse to run anywhere except Hedera testnet (SPEC §1). */
function requireTestnet(network) {
  if (network.name !== "hederaTestnet") {
    throw new Error(`Refusing to run on "${network.name}". Use --network hederaTestnet.`);
  }
}

module.exports = { requireEnv, feedId, requireTestnet };
