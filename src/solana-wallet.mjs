import { formatBigIntUnits } from "./evm-wallet.mjs";

const SOLANA_BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const SOLANA_RPCS = Object.freeze([
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
]);

export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOLANA_USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

const KNOWN_SOLANA_MINTS = Object.freeze({
  [SOLANA_USDC_MINT]: "USDC",
  [SOLANA_USDT_MINT]: "USDT",
  So11111111111111111111111111111111111111112: "wSOL",
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: "JUP",
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: "BONK",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "mSOL",
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: "JitoSOL",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "WETH",
});

export function isValidSolanaAddress(address) {
  return typeof address === "string" && SOLANA_BASE58_RE.test(address.trim());
}

async function solanaRpcCall(rpcUrl, method, params, id, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Solana RPC timeout")), timeoutMs);
  try {
    const res = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": "x402-data-worker/1.3 (+https://x402-data-worker.onrender.com)",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const payload = await res.json();
    if (payload?.error) {
      const msg = payload.error.message || JSON.stringify(payload.error);
      const err = new Error(`Solana RPC error (${payload.error.code ?? "unknown"}): ${msg}`);
      err.rpcCode = payload.error.code;
      throw err;
    }
    if (!Object.prototype.hasOwnProperty.call(payload || {}, "result")) {
      throw new Error("Missing Solana JSON-RPC result field");
    }
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

function estimateBase64Bytes(b64) {
  if (typeof b64 !== "string" || !b64) return 0;
  const trimmed = b64.trim();
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

async function querySolanaRpc(rpcUrl, address, fetchImpl, timeoutMs) {
  const [balanceRes, accountRes, tokenAccountsSettled] = await Promise.all([
    solanaRpcCall(rpcUrl, "getBalance", [address, { commitment: "confirmed" }], 1, fetchImpl, timeoutMs),
    solanaRpcCall(
      rpcUrl,
      "getAccountInfo",
      [address, { encoding: "base64", commitment: "confirmed" }],
      2,
      fetchImpl,
      timeoutMs
    ),
    solanaRpcCall(
      rpcUrl,
      "getTokenAccountsByOwner",
      [
        address,
        { programId: SPL_TOKEN_PROGRAM_ID },
        { encoding: "jsonParsed", commitment: "confirmed" },
      ],
      3,
      fetchImpl,
      timeoutMs
    )
      .then((value) => ({ ok: true, value }))
      .catch((error) => ({ ok: false, error })),
  ]);

  const lamportsNum = Number(balanceRes?.value ?? 0);
  if (!Number.isFinite(lamportsNum) || lamportsNum < 0) {
    throw new Error("Invalid Solana getBalance response");
  }
  const lamportsBig = BigInt(Math.trunc(lamportsNum));
  const solBalanceFormatted = formatBigIntUnits(lamportsBig, 9, 9);
  const solBalance = Number(solBalanceFormatted);

  const acctVal = accountRes?.value || null;
  let dataBytes = 0;
  if (acctVal?.data) {
    if (Array.isArray(acctVal.data) && typeof acctVal.data[0] === "string") {
      dataBytes = estimateBase64Bytes(acctVal.data[0]);
    } else if (typeof acctVal.space === "number") {
      dataBytes = acctVal.space;
    }
  }

  const tokenAccountsRes = tokenAccountsSettled.ok ? tokenAccountsSettled.value : null;
  const rawAccounts = Array.isArray(tokenAccountsRes?.value) ? tokenAccountsRes.value : [];
  const mintMap = new Map();

  for (const item of rawAccounts) {
    const info = item?.account?.data?.parsed?.info;
    const tokenAmount = info?.tokenAmount;
    const mint = typeof info?.mint === "string" ? info.mint : null;
    if (!mint || !tokenAmount) continue;

    const decimals = Number.isInteger(tokenAmount.decimals) ? tokenAmount.decimals : Number(tokenAmount.decimals || 0);
    let rawAmt = 0n;
    try {
      rawAmt = BigInt(String(tokenAmount.amount ?? "0"));
    } catch {
      rawAmt = 0n;
    }
    if (rawAmt <= 0n) continue;

    const existing = mintMap.get(mint);
    if (existing) {
      existing.rawAmount += rawAmt;
      existing.accountCount += 1;
    } else {
      mintMap.set(mint, {
        mint,
        symbol: KNOWN_SOLANA_MINTS[mint] || null,
        decimals,
        rawAmount: rawAmt,
        tokenAccount: item?.pubkey || null,
        accountCount: 1,
      });
    }
  }

  const usdcEntry = mintMap.get(SOLANA_USDC_MINT);
  const usdtEntry = mintMap.get(SOLANA_USDT_MINT);
  const usdcRaw = usdcEntry ? usdcEntry.rawAmount : 0n;
  const usdtRaw = usdtEntry ? usdtEntry.rawAmount : 0n;
  const usdcBalance = Number(formatBigIntUnits(usdcRaw, usdcEntry?.decimals ?? 6, 6));
  const usdtBalance = Number(formatBigIntUnits(usdtRaw, usdtEntry?.decimals ?? 6, 6));

  let stablecoinTotalUsd;
  if ((usdcEntry?.decimals ?? 6) === 6 && (usdtEntry?.decimals ?? 6) === 6) {
    stablecoinTotalUsd = Number(formatBigIntUnits(usdcRaw + usdtRaw, 6, 6));
  } else {
    stablecoinTotalUsd = Number((usdcBalance + usdtBalance).toFixed(6));
  }

  const nonZeroTokens = [...mintMap.values()]
    .map((entry) => {
      const formatted = formatBigIntUnits(entry.rawAmount, entry.decimals, Math.min(entry.decimals, 9));
      const uiAmount = Number(formatted);
      return {
        mint: entry.mint,
        symbol: entry.symbol,
        balance: Number.isFinite(uiAmount) ? uiAmount : formatted,
        balance_formatted: formatted,
        decimals: entry.decimals,
        raw_amount: entry.rawAmount.toString(),
        token_account: entry.tokenAccount,
      };
    })
    .sort((a, b) => {
      // Prioritize canonical stablecoins first, then descending numeric balance
      const rank = (m) => (m === SOLANA_USDC_MINT ? 2 : m === SOLANA_USDT_MINT ? 1 : 0);
      const rDiff = rank(b.mint) - rank(a.mint);
      if (rDiff !== 0) return rDiff;
      const aNum = typeof a.balance === "number" ? a.balance : 0;
      const bNum = typeof b.balance === "number" ? b.balance : 0;
      return bNum - aNum;
    });

  return {
    sol_balance: solBalance,
    sol_balance_formatted: solBalanceFormatted,
    lamports: Number(acctVal?.lamports ?? lamportsNum),
    executable: Boolean(acctVal?.executable),
    owner: acctVal?.owner || null,
    account_exists: Boolean(acctVal),
    data_bytes: dataBytes,
    usdc_balance: usdcBalance,
    usdt_balance: usdtBalance,
    stablecoin_total_usd: stablecoinTotalUsd,
    total_token_accounts: rawAccounts.length,
    non_zero_token_count: nonZeroTokens.length,
    top_tokens: nonZeroTokens.slice(0, 15),
    token_accounts_available: tokenAccountsSettled.ok,
    token_accounts_error: tokenAccountsSettled.ok
      ? null
      : tokenAccountsSettled.error?.message || String(tokenAccountsSettled.error),
    slot: balanceRes?.context?.slot ?? accountRes?.context?.slot ?? null,
  };
}

export async function fetchSolanaWallet(
  rawAddress,
  { fetchImpl = fetch, timeoutMs = 8000 } = {}
) {
  if (typeof rawAddress !== "string" || !rawAddress.trim()) {
    const err = new Error("Missing required 'address' query parameter (Base58 Solana address, 32-44 chars).");
    err.status = 400;
    err.code = "missing_address";
    throw err;
  }

  const address = rawAddress.trim();
  if (!isValidSolanaAddress(address)) {
    const err = new Error("Invalid Solana 'address'. Expected a Base58 public key (32-44 characters).");
    err.status = 400;
    err.code = "invalid_address";
    throw err;
  }

  const started = Date.now();
  const rpcErrors = {};
  let partialFallback = null;

  for (const rpcUrl of SOLANA_RPCS) {
    try {
      const data = await querySolanaRpc(rpcUrl, address, fetchImpl, timeoutMs);
      if (data.token_accounts_available) {
        return {
          address,
          network: "solana-mainnet",
          sol_balance: data.sol_balance,
          sol_balance_formatted: data.sol_balance_formatted,
          lamports: data.lamports,
          executable: data.executable,
          owner: data.owner,
          account_exists: data.account_exists,
          data_bytes: data.data_bytes,
          usdc_balance: data.usdc_balance,
          usdt_balance: data.usdt_balance,
          stablecoin_total_usd: data.stablecoin_total_usd,
          total_token_accounts: data.total_token_accounts,
          non_zero_token_count: data.non_zero_token_count,
          top_tokens: data.top_tokens,
          slot: data.slot,
          rpc_used: rpcUrl,
          timestamp: new Date().toISOString(),
          elapsed_ms: Date.now() - started,
        };
      }
      // Keep partial SOL/account info as graceful fallback if subsequent RPCs fail (e.g. datacenter IP 403)
      if (!partialFallback) {
        partialFallback = { data, rpcUrl };
      }
      rpcErrors[rpcUrl] = `getTokenAccountsByOwner unavailable: ${data.token_accounts_error}`;
    } catch (err) {
      // Invalid param RPC error (-32602 with 'Invalid param') means malformed Solana public key
      if (err?.rpcCode === -32602 && /invalid param/i.test(String(err.message || ""))) {
        const badErr = new Error(`Invalid Solana address '${address}': ${err.message}`);
        badErr.status = 400;
        badErr.code = "invalid_address";
        throw badErr;
      }
      rpcErrors[rpcUrl] = err?.message || String(err);
    }
  }

  if (partialFallback) {
    const { data, rpcUrl } = partialFallback;
    return {
      address,
      network: "solana-mainnet",
      sol_balance: data.sol_balance,
      sol_balance_formatted: data.sol_balance_formatted,
      lamports: data.lamports,
      executable: data.executable,
      owner: data.owner,
      account_exists: data.account_exists,
      data_bytes: data.data_bytes,
      usdc_balance: data.usdc_balance,
      usdt_balance: data.usdt_balance,
      stablecoin_total_usd: data.stablecoin_total_usd,
      total_token_accounts: data.total_token_accounts,
      non_zero_token_count: data.non_zero_token_count,
      top_tokens: data.top_tokens,
      token_accounts_partial: true,
      slot: data.slot,
      rpc_used: rpcUrl,
      timestamp: new Date().toISOString(),
      elapsed_ms: Date.now() - started,
    };
  }

  const err = new Error("All public Solana RPC endpoints failed.");
  err.status = 502;
  err.code = "solana_rpc_failed";
  err.rpc_errors = rpcErrors;
  throw err;
}
