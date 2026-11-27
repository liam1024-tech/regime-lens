// Runtime configuration, read once from the environment.
// The API key (if any) is kept only in memory and is never logged or written to disk.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {NodeJS.ProcessEnv} env */
export function loadConfig(env = process.env) {
  const apiKey = (env.CMC_API_KEY || '').trim() || null;
  const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT_DIR, 'data'));
  return {
    port: Number(env.PORT || 3000),
    host: env.HOST || '0.0.0.0',
    apiKey,
    keyed: Boolean(apiKey),
    offline: env.CMC_OFFLINE === '1' || env.CMC_OFFLINE === 'true',
    baseUrl: apiKey ? 'https://pro-api.coinmarketcap.com/' : 'https://pro-api.coinmarketcap.com/public-api/',
    dataDir,
    cacheDir: path.join(dataDir, 'cache'),
    snapshotFile: path.join(dataDir, 'snapshots.jsonl'),
    fixturesDir: path.resolve(env.FIXTURES_DIR || path.join(ROOT_DIR, 'fixtures')),
    publicDir: path.join(ROOT_DIR, 'public'),
    // Minimum spacing between upstream calls. Anonymous access is tightly rate limited.
    minSpacingMs: Number(env.CMC_MIN_SPACING_MS || (apiKey ? 1000 : 3000)),
    // Conservative estimate of anonymous calls allowed per rolling minute (observed, not documented).
    budgetPerMinute: Number(env.CMC_BUDGET_PER_MIN || (apiKey ? 25 : 5)),
    refresh: env.CMC_REFRESH !== '0',
    refreshTickMs: Number(env.CMC_REFRESH_TICK_MS || 20_000),
  };
}
