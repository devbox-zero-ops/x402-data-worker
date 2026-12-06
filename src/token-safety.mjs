import { isValidEvmAddress } from "./evm-wallet.mjs";
import { isValidSolanaAddress } from "./solana-wallet.mjs";

export const TOKEN_SAFETY_CHAINS = Object.freeze({
  base: Object.freeze({ id: "base", kind: "evm", goplusChainId: "8453", dexScreenerChainId: "base" }),
  ethereum: Object.freeze({ id: "ethereum", kind: "evm", goplusChainId: "1", dexScreenerChainId: "ethereum" }),
  arbitrum: Object.freeze({ id: "arbitrum", kind: "evm", goplusChainId: "42161", dexScreenerChainId: "arbitrum" }),
  optimism: Object.freeze({ id: "optimism", kind: "evm", goplusChainId: "10", dexScreenerChainId: "optimism" }),
  polygon: Object.freeze({ id: "polygon", kind: "evm", goplusChainId: "137", dexScreenerChainId: "polygon" }),
  bsc: Object.freeze({ id: "bsc", kind: "evm", goplusChainId: "56", dexScreenerChainId: "bsc" }),
  solana: Object.freeze({ id: "solana", kind: "solana", goplusChainId: null, dexScreenerChainId: "solana" }),
});

const CHAIN_ALIASES = Object.freeze({
  base: "base",
  ethereum: "ethereum",
  eth: "ethereum",
  mainnet: "ethereum",
  arbitrum: "arbitrum",
  arb: "arbitrum",
  optimism: "optimism",
  op: "optimism",
  polygon: "polygon",
  matic: "polygon",
  pol: "polygon",
  bsc: "bsc",
  bnb: "bsc",
  solana: "solana",
  sol: "solana",
});

export function normalizeTokenSafetyChain(rawChain) {
  if (rawChain === null || rawChain === undefined || String(rawChain).trim() === "") {
    return "base";
  }
  const key = String(rawChain).trim().toLowerCase();
  return CHAIN_ALIASES[key] || null;
}

async function fetchJsonWithTimeout(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Upstream request timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "x402-data-worker/1.5 (+https://x402-data-worker.onrender.com)",
      },
      signal: controller.signal,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function parseGoPlusFlag(val) {
  if (val === undefined || val === null || val === "") return null;
  if (val === true || val === 1 || val === "1") return true;
  if (val === false || val === 0 || val === "0") return false;
  return null;
}

function parseGoPlusTaxPct(val) {
  if (val === undefined || val === null || val === "") return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return null;
  if (num <= 1) {
    return Number((num * 100).toFixed(2));
  }
  return Number(Math.min(100, num).toFixed(2));
}

function parseDexScreenerPairs(rawData, chainInfo, address) {
  const allPairs = Array.isArray(rawData?.pairs) ? rawData.pairs : [];
  if (allPairs.length === 0) return null;

  const addrLower = address.toLowerCase();
  const matchesAddr = (token) => {
    if (!token?.address) return false;
    return chainInfo.kind === "solana"
      ? token.address === address
      : token.address.toLowerCase() === addrLower;
  };

  const chainPairs = allPairs.filter(
    (p) => String(p?.chainId || "").toLowerCase() === chainInfo.dexScreenerChainId
  );
  const targetPairs = chainPairs.length > 0 ? chainPairs : [];
  if (targetPairs.length === 0) return null;

  const baseMatched = targetPairs.filter((p) => matchesAddr(p?.baseToken));
  const workingPairs = baseMatched.length > 0 ? baseMatched : targetPairs;

  const sorted = [...workingPairs].sort(
    (a, b) => (Number(b?.liquidity?.usd) || 0) - (Number(a?.liquidity?.usd) || 0)
  );
  const topPair = sorted[0];

  const matchedToken = matchesAddr(topPair?.baseToken)
    ? topPair.baseToken
    : matchesAddr(topPair?.quoteToken)
      ? topPair.quoteToken
      : topPair?.baseToken || null;

  const priceNum = Number(topPair?.priceUsd);
  const priceUsd = Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : null;

  let totalLiquidity = 0;
  let hasLiquidity = false;
  let totalVolume24h = 0;
  let hasVolume = false;
  let earliestCreatedMs = null;

  for (const p of workingPairs) {
    const liq = Number(p?.liquidity?.usd);
    if (Number.isFinite(liq) && liq >= 0) {
      totalLiquidity += liq;
      hasLiquidity = true;
    }
    const vol = Number(p?.volume?.h24);
    if (Number.isFinite(vol) && vol >= 0) {
      totalVolume24h += vol;
      hasVolume = true;
    }
    const created = Number(p?.pairCreatedAt);
    if (Number.isFinite(created) && created > 0) {
      if (earliestCreatedMs === null || created < earliestCreatedMs) {
        earliestCreatedMs = created;
      }
    }
  }

  const fdvRaw = Number(topPair?.fdv ?? topPair?.marketCap);
  const fdvUsd = Number.isFinite(fdvRaw) && fdvRaw >= 0 ? Number(fdvRaw.toFixed(2)) : null;

  return {
    tokenName: matchedToken?.name || null,
    symbol: matchedToken?.symbol || null,
    priceUsd,
    liquidityUsd: hasLiquidity ? Number(totalLiquidity.toFixed(2)) : null,
    volume24hUsd: hasVolume ? Number(totalVolume24h.toFixed(2)) : null,
    fdvUsd,
    pairCount: targetPairs.length,
    topDex: topPair?.dexId || null,
    earliestCreatedMs,
  };
}

function parseGoPlusSecurity(rawData, address) {
  if (!rawData || typeof rawData !== "object") return null;
  if (rawData.code !== undefined && Number(rawData.code) !== 1) return null;
  const result = rawData.result;
  if (!result || typeof result !== "object") return null;

  const lower = address.toLowerCase();
  const entry = result[lower] || result[address] || Object.values(result)[0];
  if (!entry || typeof entry !== "object" || Object.keys(entry).length === 0) return null;

  const holderCountRaw = Number(entry.holder_count);
  return {
    tokenName: entry.token_name || null,
    symbol: entry.token_symbol || null,
    trustList: parseGoPlusFlag(entry.trust_list) === true,
    isInCex: parseGoPlusFlag(entry.is_in_cex?.listed) === true,
    flags: {
      source: "goplus",
      is_honeypot: parseGoPlusFlag(entry.is_honeypot),
      is_mintable: parseGoPlusFlag(entry.is_mintable),
      is_proxy: parseGoPlusFlag(entry.is_proxy),
      is_open_source: parseGoPlusFlag(entry.is_open_source),
      buy_tax_pct: parseGoPlusTaxPct(entry.buy_tax),
      sell_tax_pct: parseGoPlusTaxPct(entry.sell_tax),
      cannot_sell_all: parseGoPlusFlag(entry.cannot_sell_all),
      owner_can_change_balance: parseGoPlusFlag(entry.owner_can_change_balance),
      trust_list: parseGoPlusFlag(entry.trust_list),
      is_in_cex: parseGoPlusFlag(entry.is_in_cex?.listed),
      holder_count: Number.isFinite(holderCountRaw) && holderCountRaw >= 0 ? holderCountRaw : null,
    },
  };
}

function parseRugCheckSecurity(rawData) {
  if (!rawData || typeof rawData !== "object" || rawData.error) return null;
  const hasScore = rawData.score !== undefined || rawData.score_normalised !== undefined;
  const hasRisks = Array.isArray(rawData.risks);
  const hasProgram = typeof rawData.tokenProgram === "string" && rawData.tokenProgram.length > 0;
  if (!hasScore && !hasRisks && !hasProgram) return null;

  const scoreRaw = Number(rawData.score);
  const normRaw = Number(rawData.score_normalised);
  const lpLockedRaw = Number(rawData.lpLockedPct);
  const risks = Array.isArray(rawData.risks)
    ? rawData.risks.slice(0, 15).map((r) => ({
        name: r?.name || "unknown_risk",
        description: r?.description || null,
        level: String(r?.level || "warn").toLowerCase(),
        score: Number.isFinite(Number(r?.score)) ? Number(r.score) : 0,
      }))
    : [];

  return {
    flags: {
      source: "rugcheck",
      rugcheck_score: Number.isFinite(scoreRaw) ? scoreRaw : null,
      rugcheck_score_normalised: Number.isFinite(normRaw) ? normRaw : null,
      lp_locked_pct: Number.isFinite(lpLockedRaw) ? Number(lpLockedRaw.toFixed(2)) : null,
      token_program: rawData.tokenProgram || null,
      risk_count: risks.length,
      risks,
    },
  };
}

function computeSafetyAssessment({ chainKind, dex, goplus, rugcheck, pairAgeHours }) {
  let score = 100;
  const warnings = [];
  const trustList = Boolean(goplus?.trustList);

  if (chainKind === "evm") {
    const f = goplus?.flags || null;
    if (!f) {
      score -= 10;
      warnings.push("GoPlus contract security telemetry unavailable; assessment relies on DEX liquidity data.");
    } else {
      if (f.is_honeypot === true) {
        score -= 70;
        warnings.push("Honeypot detected: token exhibits sell-blocking behavior.");
      }
      if (f.cannot_sell_all === true) {
        score -= 40;
        warnings.push("Contract restricts holders from selling 100% of their token balance.");
      }
      if (f.owner_can_change_balance === true) {
        score -= 35;
        warnings.push("Privileged owner can modify holder token balances.");
      }
      if (f.is_open_source === false) {
        score -= 25;
        warnings.push("Token contract source code is not verified/open-source.");
      }
      if (f.is_mintable === true && !trustList) {
        score -= 15;
        warnings.push("Token supply is mintable by a privileged address.");
      }
      if (f.is_proxy === true && !trustList) {
        score -= 10;
        warnings.push("Upgradeable proxy contract: logic implementation can be changed.");
      }
      if (f.buy_tax_pct !== null && f.buy_tax_pct >= 20) {
        score -= 30;
        warnings.push(`Very high buy tax (${f.buy_tax_pct}%).`);
      } else if (f.buy_tax_pct !== null && f.buy_tax_pct >= 10) {
        score -= 20;
        warnings.push(`Elevated buy tax (${f.buy_tax_pct}%).`);
      } else if (f.buy_tax_pct !== null && f.buy_tax_pct >= 5) {
        score -= 10;
        warnings.push(`Notable buy tax (${f.buy_tax_pct}%).`);
      }
      if (f.sell_tax_pct !== null && f.sell_tax_pct >= 20) {
        score -= 35;
        warnings.push(`Very high sell tax (${f.sell_tax_pct}%).`);
      } else if (f.sell_tax_pct !== null && f.sell_tax_pct >= 10) {
        score -= 25;
        warnings.push(`Elevated sell tax (${f.sell_tax_pct}%).`);
      } else if (f.sell_tax_pct !== null && f.sell_tax_pct >= 5) {
        score -= 12;
        warnings.push(`Notable sell tax (${f.sell_tax_pct}%).`);
      }
    }
  } else {
    const f = rugcheck?.flags || null;
    if (!f) {
      score -= 10;
      warnings.push("RugCheck security summary unavailable; assessment relies on DEX liquidity data.");
    } else {
      const norm = f.rugcheck_score_normalised;
      if (norm !== null) {
        if (norm >= 70) {
          score -= 50;
          warnings.push(`High RugCheck risk score (${norm}/100).`);
        } else if (norm >= 40) {
          score -= 30;
          warnings.push(`Elevated RugCheck risk score (${norm}/100).`);
        } else if (norm >= 20) {
          score -= 15;
          warnings.push(`Moderate RugCheck risk score (${norm}/100).`);
        }
      }

      let dangerPenalty = 0;
      let warnPenalty = 0;
      for (const risk of f.risks) {
        if (risk.level === "danger" || risk.level === "critical" || risk.level === "high") {
          dangerPenalty = Math.min(50, dangerPenalty + 20);
          warnings.push(`RugCheck ${risk.level}: ${risk.name}${risk.description ? ` — ${risk.description}` : ""}`);
        } else {
          warnPenalty = Math.min(24, warnPenalty + 8);
          warnings.push(`RugCheck ${risk.level}: ${risk.name}${risk.description ? ` — ${risk.description}` : ""}`);
        }
      }
      score -= dangerPenalty + warnPenalty;
    }
  }

  // DEX market liquidity & age assessment
  if (!dex || dex.pairCount === 0) {
    if (!trustList) {
      score -= 20;
      warnings.push("No active DEX liquidity pairs found on DexScreener for this chain.");
    }
  } else {
    if (dex.liquidityUsd !== null) {
      if (dex.liquidityUsd < 1000) {
        score -= 30;
        warnings.push(`Extremely low DEX liquidity ($${dex.liquidityUsd}).`);
      } else if (dex.liquidityUsd < 10000) {
        score -= 18;
        warnings.push(`Low DEX liquidity ($${dex.liquidityUsd}).`);
      } else if (dex.liquidityUsd < 50000) {
        score -= 8;
        warnings.push(`Moderate DEX liquidity ($${dex.liquidityUsd}).`);
      }
    }
    if (pairAgeHours !== null && pairAgeHours < 24 && !trustList) {
      score -= 10;
      warnings.push(`Newly launched DEX pair (${pairAgeHours} hours old).`);
    }
  }

  const safetyScore = Math.max(0, Math.min(100, Math.round(score)));
  const evmFlags = goplus?.flags;
  const hasCriticalFlag =
    evmFlags?.is_honeypot === true ||
    evmFlags?.cannot_sell_all === true ||
    (evmFlags?.sell_tax_pct !== null && evmFlags?.sell_tax_pct !== undefined && evmFlags.sell_tax_pct >= 50) ||
    Boolean(rugcheck?.flags?.risks?.some((r) => r.level === "critical" || r.level === "danger"));

  let riskLevel = "low";
  if (safetyScore < 30 || hasCriticalFlag) {
    riskLevel = "critical";
  } else if (
    safetyScore < 55 ||
    evmFlags?.owner_can_change_balance === true ||
    (evmFlags?.sell_tax_pct !== null && evmFlags?.sell_tax_pct !== undefined && evmFlags.sell_tax_pct >= 15)
  ) {
    riskLevel = "high";
  } else if (safetyScore < 80) {
    riskLevel = "medium";
  }

  return { safetyScore, riskLevel, warnings };
}

export async function fetchTokenSafety(
  rawAddress,
  { chain = "base", fetchImpl = fetch, timeoutMs = 8000, nowMs = Date.now() } = {}
) {
  const chainId = normalizeTokenSafetyChain(chain);
  if (!chainId) {
    const err = new Error(
      `Unsupported chain '${chain}'. Supported chains: ${Object.keys(TOKEN_SAFETY_CHAINS).join(", ")}.`
    );
    err.status = 400;
    err.code = "invalid_chain";
    throw err;
  }

  if (typeof rawAddress !== "string" || !rawAddress.trim()) {
    const err = new Error("Missing required 'address' query parameter.");
    err.status = 400;
    err.code = "missing_address";
    throw err;
  }

  const address = rawAddress.trim();
  const chainInfo = TOKEN_SAFETY_CHAINS[chainId];

  if (chainInfo.kind === "evm" && !isValidEvmAddress(address)) {
    const err = new Error(
      `Invalid EVM token address '${address}' for chain '${chainId}'. Expected 0x-prefixed 40-hex contract address.`
    );
    err.status = 400;
    err.code = "invalid_address";
    throw err;
  }
  if (chainInfo.kind === "solana" && !isValidSolanaAddress(address)) {
    const err = new Error(
      `Invalid Solana token mint address '${address}'. Expected Base58 address (32-44 characters).`
    );
    err.status = 400;
    err.code = "invalid_address";
    throw err;
  }

  const started = Date.now();
  const dexUrl = `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(address)}`;
  const securityUrl =
    chainInfo.kind === "evm"
      ? `https://api.gopluslabs.io/api/v1/token_security/${chainInfo.goplusChainId}?contract_addresses=${encodeURIComponent(address.toLowerCase())}`
      : `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(address)}/report/summary`;

  const [dexSettled, secSettled] = await Promise.allSettled([
    fetchJsonWithTimeout(dexUrl, fetchImpl, timeoutMs),
    fetchJsonWithTimeout(securityUrl, fetchImpl, timeoutMs),
  ]);

  const dexRes = dexSettled.status === "fulfilled" ? dexSettled.value : null;
  const secRes = secSettled.status === "fulfilled" ? secSettled.value : null;

  const bothHardFailed =
    (dexSettled.status === "rejected" || (dexRes && dexRes.status >= 500)) &&
    (secSettled.status === "rejected" || (secRes && secRes.status >= 500));

  if (bothHardFailed) {
    const isAbort =
      dexSettled.reason?.name === "AbortError" || secSettled.reason?.name === "AbortError";
    const err = new Error(
      isAbort
        ? `Token safety upstream APIs timed out after ${timeoutMs}ms.`
        : "Both DexScreener and token security APIs failed."
    );
    err.status = isAbort ? 504 : 502;
    err.code = isAbort ? "upstream_timeout" : "token_safety_upstream_failed";
    throw err;
  }

  const dex = dexRes && dexRes.ok ? parseDexScreenerPairs(dexRes.data, chainInfo, address) : null;
  const goplus =
    chainInfo.kind === "evm" && secRes && secRes.ok ? parseGoPlusSecurity(secRes.data, address) : null;
  const rugcheck =
    chainInfo.kind === "solana" && secRes && secRes.ok ? parseRugCheckSecurity(secRes.data) : null;

  if (!dex && !goplus && !rugcheck) {
    const err = new Error(
      `Token '${address}' was not found on DexScreener or ${chainInfo.kind === "evm" ? "GoPlus" : "RugCheck"} for chain '${chainId}'.`
    );
    err.status = 404;
    err.code = "token_not_found";
    throw err;
  }

  const pairAgeHours =
    dex?.earliestCreatedMs !== null && dex?.earliestCreatedMs !== undefined
      ? Math.max(0, Number(((nowMs - dex.earliestCreatedMs) / 3_600_000).toFixed(2)))
      : null;

  const { safetyScore, riskLevel, warnings } = computeSafetyAssessment({
    chainKind: chainInfo.kind,
    dex,
    goplus,
    rugcheck,
    pairAgeHours,
  });

  const securityFlags =
    chainInfo.kind === "evm"
      ? goplus?.flags || {
          source: "goplus",
          is_honeypot: null,
          is_mintable: null,
          is_proxy: null,
          is_open_source: null,
          buy_tax_pct: null,
          sell_tax_pct: null,
          cannot_sell_all: null,
          owner_can_change_balance: null,
          trust_list: null,
          is_in_cex: null,
          holder_count: null,
        }
      : rugcheck?.flags || {
          source: "rugcheck",
          rugcheck_score: null,
          rugcheck_score_normalised: null,
          lp_locked_pct: null,
          token_program: null,
          risk_count: 0,
          risks: [],
        };

  return {
    token_name: dex?.tokenName || goplus?.tokenName || null,
    symbol: dex?.symbol || goplus?.symbol || null,
    chain: chainId,
    address,
    price_usd: dex?.priceUsd ?? null,
    liquidity_usd: dex?.liquidityUsd ?? null,
    volume_24h_usd: dex?.volume24hUsd ?? null,
    fdv_usd: dex?.fdvUsd ?? null,
    pair_count: dex?.pairCount ?? 0,
    top_dex: dex?.topDex ?? null,
    pair_age_hours: pairAgeHours,
    security_flags: securityFlags,
    safety_score: safetyScore,
    risk_level: riskLevel,
    warnings,
    sources: {
      dexscreener: Boolean(dex),
      security_api: goplus ? "goplus" : rugcheck ? "rugcheck" : null,
    },
    timestamp: new Date(nowMs).toISOString(),
    elapsed_ms: Date.now() - started,
  };
}
