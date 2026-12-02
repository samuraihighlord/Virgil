// Shared helpers for testnet scripts: read required env vars and fail loudly.

/** Return env var `name` or throw a clear error (never fall back to a guess). */
function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env`);
  return value;
}

/** Refuse to run anywhere except Hedera testnet (SPEC §1: all transactions on testnet). */
function requireTestnet(network) {
  if (network.name !== "hederaTestnet") {
    throw new Error(`Refusing to run on "${network.name}". Use --network hederaTestnet.`);
  }
}

module.exports = { requireEnv, requireTestnet };
