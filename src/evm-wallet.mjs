const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const BALANCE_OF_SELECTOR = "0x70a08231";

export const EVM_CHAINS = Object.freeze({
  base: Object.freeze({
    id: "base",
    name: "Base Mainnet",
    chainId: 8453,
    nativeSymbol: "ETH",
    rpcs: Object.freeze([
      "https://mainnet.base.org",
      "https://base-rpc.publicnode.com",
      "https://base.drpc.org",
    ]),
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    usdt: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
  }),
  ethereum: Object.freeze({
    id: "ethereum",
    name: "Ethereum Mainnet",
    chainId: 1,
    nativeSymbol: "ETH",
    rpcs: Object.freeze([
      "https://ethereum-rpc.publicnode.com",
      "https://eth.drpc.org",
      "https://cloudflare-eth.com",
    ]),
    usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    usdt: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  }),
  arbitrum: Object.freeze({
    id: "arbitrum",
    name: "Arbitrum One",
    chainId: 42161,
    nativeSymbol: "ETH",
    rpcs: Object.freeze([
      "https://arb1.arbitrum.io/rpc",
      "https://arbitrum-one-rpc.publicnode.com",
      "https://arbitrum.drpc.org",
    ]),
    usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    usdt: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
  }),
  optimism: Object.freeze({
    id: "optimism",
    name: "OP Mainnet",
    chainId: 10,
    nativeSymbol: "ETH",
    rpcs: Object.freeze([
      "https://mainnet.optimism.io",
      "https://optimism-rpc.publicnode.com",
      "https://optimism.drpc.org",
    ]),
    usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    usdt: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
  }),
  polygon: Object.freeze({
    id: "polygon",
    name: "Polygon PoS",
    chainId: 137,
    nativeSymbol: "POL",
    rpcs: Object.freeze([
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon.drpc.org",
      "https://polygon-rpc.com",
    ]),
    usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    usdt: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
  }),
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
});

export function isValidEvmAddress(address) {
  return typeof address === "string" && EVM_ADDRESS_RE.test(address.trim());
}

export function normalizeEvmChain(rawChain) {
  if (rawChain === null || rawChain === undefined || String(rawChain).trim() === "") {
    return "base";
  }
  const key = String(rawChain).trim().toLowerCase();
  return CHAIN_ALIASES[key] || null;
}

export function formatBigIntUnits(rawBigInt, decimals, maxFractionDigits = decimals) {
  const value = typeof rawBigInt === "bigint" ? rawBigInt : BigInt(rawBigInt);
  if (value === 0n) return "0";
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fracRaw = (abs % base).toString().padStart(decimals, "0");
  const sliced = fracRaw.slice(0, Math.min(decimals, maxFractionDigits));
  const trimmed = sliced.replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return trimmed ? `${sign}${whole}.${trimmed}` : `${sign}${whole}`;
}

function parseHexBigInt(hexVal) {
  if (typeof hexVal !== "string") return 0n;
  const trimmed = hexVal.trim();
  if (!trimmed || trimmed === "0x" || trimmed === "0X") return 0n;
  return BigInt(trimmed);
}

function encodeBalanceOfCallData(address) {
  return `${BALANCE_OF_SELECTOR}${address.slice(2).toLowerCase().padStart(64, "0")}`;
}

async function rpcCall(rpcUrl, method, params, id, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("EVM RPC timeout")), timeoutMs);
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
      throw new Error(`RPC error (${payload.error.code ?? "unknown"}): ${msg}`);
    }
    if (!Object.prototype.hasOwnProperty.call(payload || {}, "result")) {
      throw new Error("Missing JSON-RPC result field");
    }
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

async function queryEvmRpc(rpcUrl, address, chainConfig, fetchImpl, timeoutMs) {
  const balanceOfData = encodeBalanceOfCallData(address);

  const [balanceHex, nonceHex, codeHex, usdcResult, usdtResult] = await Promise.all([
    rpcCall(rpcUrl, "eth_getBalance", [address, "latest"], 1, fetchImpl, timeoutMs),
    rpcCall(rpcUrl, "eth_getTransactionCount", [address, "latest"], 2, fetchImpl, timeoutMs),
    rpcCall(rpcUrl, "eth_getCode", [address, "latest"], 3, fetchImpl, timeoutMs),
    rpcCall(rpcUrl, "eth_call", [{ to: chainConfig.usdc, data: balanceOfData }, "latest"], 4, fetchImpl, timeoutMs),
    rpcCall(rpcUrl, "eth_call", [{ to: chainConfig.usdt, data: balanceOfData }, "latest"], 5, fetchImpl, timeoutMs).catch(
      () => "0x0"
    ),
  ]);

  if (typeof balanceHex !== "string" || !balanceHex.startsWith("0x")) {
    throw new Error("Invalid eth_getBalance response");
  }
  if (typeof nonceHex !== "string" || !nonceHex.startsWith("0x")) {
    throw new Error("Invalid eth_getTransactionCount response");
  }
  if (typeof codeHex !== "string" || !codeHex.startsWith("0x")) {
    throw new Error("Invalid eth_getCode response");
  }

  const wei = parseHexBigInt(balanceHex);
  const txCount = Number(parseHexBigInt(nonceHex));
  const codeBody = codeHex.slice(2);
  const bytecodeBytes = codeBody.length > 0 ? Math.floor(codeBody.length / 2) : 0;
  const isContract = bytecodeBytes > 0;

  const usdcAtomic = parseHexBigInt(typeof usdcResult === "string" ? usdcResult : "0x0");
  const usdtAtomic = parseHexBigInt(typeof usdtResult === "string" ? usdtResult : "0x0");
  const stablecoinTotalAtomic = usdcAtomic + usdtAtomic;

  const nativeFormatted = formatBigIntUnits(wei, 18, 18);
  const nativeBalanceClean = Number(formatBigIntUnits(wei, 18, 8));
  const usdcBalance = Number(formatBigIntUnits(usdcAtomic, 6, 6));
  const usdtBalance = Number(formatBigIntUnits(usdtAtomic, 6, 6));
  const stablecoinTotalUsd = Number(formatBigIntUnits(stablecoinTotalAtomic, 6, 6));

  return {
    wei: wei.toString(),
    native_balance: Number.isFinite(nativeBalanceClean) ? nativeBalanceClean : nativeFormatted,
    native_balance_formatted: nativeFormatted,
    tx_count: txCount,
    is_contract: isContract,
    bytecode_bytes: bytecodeBytes,
    usdc_balance: usdcBalance,
    usdt_balance: usdtBalance,
    stablecoin_total_usd: stablecoinTotalUsd,
    tokens: {
      usdc: {
        contract: chainConfig.usdc,
        decimals: 6,
        balance: usdcBalance,
        raw_atomic: usdcAtomic.toString(),
      },
      usdt: {
        contract: chainConfig.usdt,
        decimals: 6,
        balance: usdtBalance,
        raw_atomic: usdtAtomic.toString(),
      },
    },
  };
}

export async function fetchEvmWallet(
  rawAddress,
  { chain = "base", fetchImpl = fetch, timeoutMs = 8000 } = {}
) {
  if (typeof rawAddress !== "string" || !rawAddress.trim()) {
    const err = new Error("Missing required 'address' query parameter (0x-prefixed 40-hex EVM address).");
    err.status = 400;
    err.code = "missing_address";
    throw err;
  }

  const address = rawAddress.trim();
  if (!isValidEvmAddress(address)) {
    const err = new Error("Invalid EVM 'address'. Expected 0x followed by 40 hexadecimal characters.");
    err.status = 400;
    err.code = "invalid_address";
    throw err;
  }

  const normalizedChain = normalizeEvmChain(chain);
  if (!normalizedChain) {
    const err = new Error(
      `Unsupported 'chain' value '${chain}'. Supported chains: base, ethereum, arbitrum, optimism, polygon.`
    );
    err.status = 400;
    err.code = "invalid_chain";
    throw err;
  }

  const chainConfig = EVM_CHAINS[normalizedChain];
  const started = Date.now();
  const rpcErrors = {};

  for (const rpcUrl of chainConfig.rpcs) {
    try {
      const data = await queryEvmRpc(rpcUrl, address, chainConfig, fetchImpl, timeoutMs);
      return {
        address,
        chain: chainConfig.id,
        chain_name: chainConfig.name,
        chain_id: chainConfig.chainId,
        native_symbol: chainConfig.nativeSymbol,
        native_balance: data.native_balance,
        native_balance_formatted: data.native_balance_formatted,
        native_balance_wei: data.wei,
        tx_count: data.tx_count,
        is_contract: data.is_contract,
        bytecode_bytes: data.bytecode_bytes,
        usdc_balance: data.usdc_balance,
        usdt_balance: data.usdt_balance,
        stablecoin_total_usd: data.stablecoin_total_usd,
        tokens: data.tokens,
        rpc_used: rpcUrl,
        timestamp: new Date().toISOString(),
        elapsed_ms: Date.now() - started,
      };
    } catch (err) {
      rpcErrors[rpcUrl] = err?.message || String(err);
    }
  }

  const err = new Error(`All public RPC endpoints failed for chain '${chainConfig.id}'.`);
  err.status = 502;
  err.code = "evm_rpc_failed";
  err.rpc_errors = rpcErrors;
  throw err;
}
