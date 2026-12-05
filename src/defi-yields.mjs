const DEFILLAMA_POOLS_URL = "https://yields.llama.fi/pools";
const CACHE_TTL_MS = 60_000;

let poolsCache = {
  fetchRef: null,
  pools: null,
  expiresAt: 0,
};

export function clearDefiYieldsCache() {
  poolsCache = {
    fetchRef: null,
    pools: null,
    expiresAt: 0,
  };
}

function roundNum(val, decimals = 4) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  return Number(val.toFixed(decimals));
}

function normalizePool(raw) {
  if (!raw || typeof raw !== "object") return null;
  const tvlUsd = Number(raw.tvlUsd);
  const apyTotal = Number(raw.apy);
  if (!Number.isFinite(tvlUsd) || tvlUsd < 0 || !Number.isFinite(apyTotal) || apyTotal < 0) {
    return null;
  }
  const apyBase = raw.apyBase === null || raw.apyBase === undefined ? null : Number(raw.apyBase);
  const apyReward = raw.apyReward === null || raw.apyReward === undefined ? null : Number(raw.apyReward);

  return {
    pool_id: String(raw.pool || ""),
    chain: String(raw.chain || ""),
    project: String(raw.project || ""),
    symbol: String(raw.symbol || ""),
    tvl_usd: Math.round(tvlUsd),
    apy_total: roundNum(apyTotal, 4),
    apy_base: Number.isFinite(apyBase) ? roundNum(apyBase, 4) : null,
    apy_reward: Number.isFinite(apyReward) ? roundNum(apyReward, 4) : null,
    stablecoin: Boolean(raw.stablecoin),
    il_risk: raw.ilRisk ? String(raw.ilRisk) : null,
    exposure: raw.exposure ? String(raw.exposure) : null,
  };
}

async function loadPools(fetchImpl, timeoutMs) {
  const now = Date.now();
  if (
    poolsCache.pools &&
    poolsCache.fetchRef === fetchImpl &&
    now < poolsCache.expiresAt
  ) {
    return { pools: poolsCache.pools, cacheHit: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("DeFiLlama timeout")), timeoutMs);
  let rawJson;
  try {
    const res = await fetchImpl(DEFILLAMA_POOLS_URL, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "x402-data-worker/1.2 (+https://x402-data-worker.onrender.com)",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`DeFiLlama yields API returned HTTP ${res.status}.`);
      err.status = 502;
      err.code = "defillama_upstream_error";
      throw err;
    }
    rawJson = await res.json();
  } catch (err) {
    if (err?.status) throw err;
    const isAbort = err?.name === "AbortError" || /timeout/i.test(String(err?.message || ""));
    const wrapped = new Error(
      isAbort ? `DeFiLlama yields fetch timed out after ${timeoutMs}ms.` : `DeFiLlama fetch failed: ${err?.message || err}`
    );
    wrapped.status = isAbort ? 504 : 502;
    wrapped.code = isAbort ? "upstream_timeout" : "defillama_fetch_failed";
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }

  const rawList = Array.isArray(rawJson?.data) ? rawJson.data : Array.isArray(rawJson) ? rawJson : null;
  if (!rawList) {
    const err = new Error("Unexpected DeFiLlama pools payload structure.");
    err.status = 502;
    err.code = "defillama_invalid_payload";
    throw err;
  }

  const normalized = [];
  for (const item of rawList) {
    const clean = normalizePool(item);
    if (clean && clean.pool_id) normalized.push(clean);
  }

  poolsCache = {
    fetchRef: fetchImpl,
    pools: normalized,
    expiresAt: now + CACHE_TTL_MS,
  };

  return { pools: normalized, cacheHit: false };
}

export async function fetchDefiYields({
  chain = null,
  symbol = null,
  stablecoinOnly = null,
  minTvl = 1000000,
  limit = 20,
  fetchImpl = fetch,
  timeoutMs = 15000,
} = {}) {
  const parsedMinTvl = Number(minTvl);
  if (!Number.isFinite(parsedMinTvl) || parsedMinTvl < 0) {
    const err = new Error("Invalid 'min_tvl' parameter. Expected a non-negative USD number.");
    err.status = 400;
    err.code = "invalid_min_tvl";
    throw err;
  }

  const parsedLimit = Number(limit);
  if (!Number.isFinite(parsedLimit)) {
    const err = new Error("Invalid 'limit' parameter. Expected an integer between 1 and 50.");
    err.status = 400;
    err.code = "invalid_limit";
    throw err;
  }
  const clampedLimit = Math.max(1, Math.min(50, Math.floor(parsedLimit)));

  let normalizedStablecoin = null;
  if (stablecoinOnly !== null && stablecoinOnly !== undefined && stablecoinOnly !== "") {
    const rawBool = String(stablecoinOnly).trim().toLowerCase();
    if (rawBool === "true" || rawBool === "1") {
      normalizedStablecoin = true;
    } else if (rawBool === "false" || rawBool === "0") {
      normalizedStablecoin = false;
    } else {
      const err = new Error("Invalid 'stablecoin_only' parameter. Expected 'true' or 'false'.");
      err.status = 400;
      err.code = "invalid_stablecoin_only";
      throw err;
    }
  }

  const chainFilter = typeof chain === "string" && chain.trim() ? chain.trim() : null;
  const symbolFilter = typeof symbol === "string" && symbol.trim() ? symbol.trim().toUpperCase() : null;
  if (chainFilter && !/^[A-Za-z0-9 _.-]{2,40}$/.test(chainFilter)) {
    const err = new Error("Invalid 'chain' filter format.");
    err.status = 400;
    err.code = "invalid_chain";
    throw err;
  }
  if (symbolFilter && !/^[A-Za-z0-9._/-]{1,32}$/.test(symbolFilter)) {
    const err = new Error("Invalid 'symbol' filter format.");
    err.status = 400;
    err.code = "invalid_symbol";
    throw err;
  }

  const started = Date.now();
  const { pools: allPools, cacheHit } = await loadPools(fetchImpl, timeoutMs);

  const chainLower = chainFilter ? chainFilter.toLowerCase() : null;
  const matched = allPools.filter((p) => {
    if (p.tvl_usd < parsedMinTvl) return false;
    if (chainLower && p.chain.toLowerCase() !== chainLower) return false;
    if (symbolFilter && !p.symbol.toUpperCase().includes(symbolFilter)) return false;
    if (normalizedStablecoin !== null && p.stablecoin !== normalizedStablecoin) return false;
    return true;
  });

  matched.sort((a, b) => {
    if (b.apy_total !== a.apy_total) return b.apy_total - a.apy_total;
    return b.tvl_usd - a.tvl_usd;
  });

  const topPools = matched.slice(0, clampedLimit);
  const apysSorted = matched.map((p) => p.apy_total).sort((a, b) => a - b);
  const totalMatchedTvl = matched.reduce((acc, p) => acc + p.tvl_usd, 0);
  const avgApy =
    matched.length > 0
      ? roundNum(matched.reduce((acc, p) => acc + p.apy_total, 0) / matched.length, 4)
      : null;
  const medianApy =
    apysSorted.length > 0
      ? roundNum(
          apysSorted.length % 2 === 0
            ? (apysSorted[apysSorted.length / 2 - 1] + apysSorted[apysSorted.length / 2]) / 2
            : apysSorted[Math.floor(apysSorted.length / 2)],
          4
        )
      : null;

  const chainsRepresented = [...new Set(topPools.map((p) => p.chain))];

  return {
    source: "defillama_yields",
    timestamp: new Date().toISOString(),
    cache_hit: cacheHit,
    filters: {
      chain: chainFilter,
      symbol: symbolFilter,
      stablecoin_only: normalizedStablecoin,
      min_tvl: parsedMinTvl,
      limit: clampedLimit,
    },
    summary: {
      total_pools_scanned: allPools.length,
      matched_pools: matched.length,
      returned_pools: topPools.length,
      total_matched_tvl_usd: totalMatchedTvl,
      top_apy_pct: topPools.length > 0 ? topPools[0].apy_total : null,
      median_apy_pct: medianApy,
      avg_apy_pct: avgApy,
      chains_represented: chainsRepresented,
    },
    pools: topPools,
    elapsed_ms: Date.now() - started,
  };
}
