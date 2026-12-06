import { isValidEvmAddress } from "./evm-wallet.mjs";
import { isValidSolanaAddress } from "./solana-wallet.mjs";
import { assertSafePublicUrl } from "./ssrf.mjs";
import { decodeBase64Json } from "./x402.mjs";

const KNOWN_USDC_ASSETS = new Set([
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // Base USDC
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", // Ethereum USDC
  "0xaf88d065e77c8cc2239327c5edb3a432268e5831", // Arbitrum USDC
  "0x0b2c639c533813f4aa9d7837caf62653d097ff85", // Optimism USDC
  "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", // Polygon USDC
  "epjfwdd5aufqssqem2qn1xzybapc8g4weggkzwytdt1v", // Solana USDC
]);

function classifyNetwork(network) {
  const n = String(network || "").trim().toLowerCase();
  if (!n) return "unknown";
  if (n === "eip155:8453" || n === "base" || n === "eip155:84532" || n === "base-sepolia") {
    return "base";
  }
  if (n.startsWith("solana:") || n === "solana" || n === "solana-devnet") {
    return "solana";
  }
  if (n.startsWith("eip155:")) {
    return "evm";
  }
  return "other";
}

function atomicToUsd(amountRaw, asset) {
  if (amountRaw === undefined || amountRaw === null) return null;
  const str = String(amountRaw).trim();
  if (!/^\d+$/.test(str)) return null;
  const assetLower = String(asset || "").trim().toLowerCase();
  if (!assetLower || KNOWN_USDC_ASSETS.has(assetLower)) {
    const val = Number(str) / 1e6;
    return Number.isFinite(val) ? Number(val.toFixed(6)) : null;
  }
  return null;
}

function inspectAcceptItem(item, x402Version, idx) {
  const itemIssues = [];
  if (!item || typeof item !== "object") {
    return {
      index: idx,
      valid: false,
      issues: ["accepts entry is not an object."],
    };
  }

  const scheme = item.scheme || null;
  const network = item.network || null;
  const networkFamily = classifyNetwork(network);
  const amountAtomic =
    item.amount !== undefined
      ? String(item.amount)
      : item.maxAmountRequired !== undefined
        ? String(item.maxAmountRequired)
        : null;
  const asset = item.asset || null;
  const payTo = item.payTo || null;
  const maxTimeoutSeconds = Number.isFinite(Number(item.maxTimeoutSeconds))
    ? Number(item.maxTimeoutSeconds)
    : null;

  if (!scheme) itemIssues.push("Missing 'scheme'.");
  if (!network) itemIssues.push("Missing 'network'.");
  if (x402Version === 2 && network && !String(network).includes(":")) {
    itemIssues.push(`v2 network '${network}' should use CAIP-2 format (e.g. eip155:8453).`);
  }
  if (x402Version === 2 && item.maxAmountRequired !== undefined) {
    itemIssues.push("v2 accept must use 'amount', not legacy 'maxAmountRequired' (rejected by PayAI).");
  }
  if (!amountAtomic || !/^\d+$/.test(amountAtomic) || BigInt(amountAtomic) <= 0n) {
    itemIssues.push(`Invalid or missing positive atomic amount ('${amountAtomic}').`);
  }
  if (!asset) itemIssues.push("Missing 'asset'.");
  if (!payTo) itemIssues.push("Missing 'payTo'.");

  if (networkFamily === "base" || networkFamily === "evm") {
    if (payTo && !isValidEvmAddress(payTo)) {
      itemIssues.push(`Invalid EVM payTo address '${payTo}'.`);
    }
    if (asset && !isValidEvmAddress(asset)) {
      itemIssues.push(`Invalid EVM asset contract '${asset}'.`);
    }
    if (!item.extra?.name || !item.extra?.version) {
      itemIssues.push("Missing EIP-3009 domain fields extra.name / extra.version.");
    }
  } else if (networkFamily === "solana") {
    if (payTo && !isValidSolanaAddress(payTo)) {
      itemIssues.push(`Invalid Solana Base58 payTo address '${payTo}'.`);
    }
    if (asset && !isValidSolanaAddress(asset)) {
      itemIssues.push(`Invalid Solana Base58 asset mint '${asset}'.`);
    }
    if (!item.extra?.feePayer || !isValidSolanaAddress(item.extra.feePayer)) {
      itemIssues.push("Missing or invalid Solana extra.feePayer address.");
    }
  }

  return {
    index: idx,
    scheme,
    network,
    network_family: networkFamily,
    amount_atomic: amountAtomic,
    price_usd: atomicToUsd(amountAtomic, asset),
    asset,
    pay_to: payTo,
    max_timeout_seconds: maxTimeoutSeconds,
    extra: item.extra && typeof item.extra === "object" ? item.extra : null,
    valid: itemIssues.length === 0,
    issues: itemIssues,
  };
}

function gradeFromScore(score) {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

export async function probeX402Endpoint(
  rawUrl,
  { method = "GET", fetchImpl = fetch, timeoutMs = 8000 } = {}
) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    const err = new Error("Missing required 'url' query parameter.");
    err.status = 400;
    err.code = "missing_url";
    throw err;
  }

  const normalizedMethod =
    method === null || method === undefined || String(method).trim() === ""
      ? "GET"
      : String(method).trim().toUpperCase();

  if (normalizedMethod !== "GET" && normalizedMethod !== "POST") {
    const err = new Error(`Unsupported method '${method}'. Supported methods: GET, POST.`);
    err.status = 400;
    err.code = "invalid_method";
    throw err;
  }

  // Strictly blocks private IPs, localhost, cloud metadata, and non-HTTP(S) BEFORE any fetch/settlement
  const parsedUrl = assertSafePublicUrl(rawUrl.trim());

  const started = Date.now();
  const controller = new AbortController();
  const effectiveTimeout = Math.min(Number(timeoutMs) || 8000, 8000);
  const timer = setTimeout(() => controller.abort(new Error("x402 probe timeout")), effectiveTimeout);

  let response;
  try {
    response = await fetchImpl(parsedUrl.toString(), {
      method: normalizedMethod,
      redirect: "manual",
      signal: controller.signal,
      headers: {
        accept: "application/json, */*;q=0.1",
        "user-agent": "x402-data-worker/1.5 (+https://x402-data-worker.onrender.com)",
        ...(normalizedMethod === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(normalizedMethod === "POST" ? { body: "{}" } : {}),
    });
  } catch (err) {
    clearTimeout(timer);
    const isAbort = err?.name === "AbortError" || /timeout/i.test(String(err?.message || ""));
    const error = new Error(
      isAbort
        ? `Target endpoint timed out after ${effectiveTimeout}ms.`
        : `Failed to connect to target endpoint: ${err?.message || err}`
    );
    error.status = isAbort ? 504 : 502;
    error.code = isAbort ? "upstream_timeout" : "probe_fetch_failed";
    throw error;
  }

  let rawBodyText = "";
  try {
    rawBodyText = (await response.text()).slice(0, 65536);
  } catch {
    rawBodyText = "";
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Date.now() - started;
  const httpStatus = response.status;
  const contentType = response.headers.get("content-type") || null;
  const redirectLocation =
    httpStatus >= 300 && httpStatus < 400 ? response.headers.get("location") || null : null;

  const prHeaderRaw = response.headers.get("payment-required");
  const xprHeaderRaw = response.headers.get("x-payment-required");
  const exposeHeaders = (response.headers.get("access-control-expose-headers") || "").toLowerCase();
  const corsExposesPaymentHeaders =
    exposeHeaders.includes("payment-required") || exposeHeaders.includes("payment-response");

  const issues = [];
  let headerChallenge = null;
  if (prHeaderRaw || xprHeaderRaw) {
    try {
      headerChallenge = decodeBase64Json(prHeaderRaw || xprHeaderRaw);
    } catch {
      issues.push("PAYMENT-REQUIRED header is present but failed Base64/JSON decoding.");
    }
  }

  let bodyChallenge = null;
  if (rawBodyText.trim().startsWith("{")) {
    try {
      const parsedBody = JSON.parse(rawBodyText);
      if (parsedBody && typeof parsedBody === "object") {
        bodyChallenge = parsedBody;
      }
    } catch {
      if (httpStatus === 402) {
        issues.push("HTTP 402 response body is not valid JSON.");
      }
    }
  }

  const challenge = headerChallenge || bodyChallenge || null;
  const x402Version =
    challenge?.x402Version !== undefined && Number.isFinite(Number(challenge.x402Version))
      ? Number(challenge.x402Version)
      : null;

  const rawAccepts = Array.isArray(challenge?.accepts) ? challenge.accepts : [];
  const accepts = rawAccepts.map((item, idx) => inspectAcceptItem(item, x402Version, idx));

  const bazaar = challenge?.extensions?.bazaar || null;
  const bazaarSummary = {
    present: Boolean(bazaar && typeof bazaar === "object"),
    has_input: Boolean(bazaar?.info?.input),
    has_output: Boolean(bazaar?.info?.output),
    has_schema: Boolean(bazaar?.schema),
  };

  let headerBodyConsistent = null;
  if (headerChallenge && bodyChallenge) {
    const hLen = Array.isArray(headerChallenge.accepts) ? headerChallenge.accepts.length : -1;
    const bLen = Array.isArray(bodyChallenge.accepts) ? bodyChallenge.accepts.length : -1;
    headerBodyConsistent =
      Number(headerChallenge.x402Version) === Number(bodyChallenge.x402Version) && hLen === bLen;
  }

  let score = 0;
  if (httpStatus !== 402) {
    issues.push(
      `Expected HTTP 402 Payment Required for an unpaid x402 probe, received HTTP ${httpStatus}.`
    );
  } else {
    score += 20;

    if (headerChallenge) {
      score += 15;
    } else {
      issues.push("Missing Base64-encoded PAYMENT-REQUIRED header on HTTP 402 response.");
    }

    if (bodyChallenge && Array.isArray(bodyChallenge.accepts)) {
      score += 10;
    } else {
      issues.push("Missing JSON x402 challenge payload with 'accepts' in HTTP 402 response body.");
    }

    if (headerBodyConsistent === true) {
      score += 5;
    } else if (headerBodyConsistent === false) {
      issues.push("PAYMENT-REQUIRED header and JSON 402 body disagree on x402Version or accepts count.");
    }

    if (x402Version === 2) {
      score += 10;
    } else if (x402Version === 1) {
      score += 7;
      issues.push("Endpoint advertises legacy x402Version 1; upgrading to x402 v2 is recommended.");
    } else {
      issues.push("Missing or unrecognized x402Version field.");
    }

    if (accepts.length === 0) {
      issues.push("No payment requirements found in accepts[].");
    } else {
      const validCount = accepts.filter((a) => a.valid).length;
      const ratio = validCount / accepts.length;
      score += Math.round(20 * ratio);
      for (const a of accepts) {
        for (const subIssue of a.issues) {
          issues.push(`accepts[${a.index}] (${a.network || "unknown"}): ${subIssue}`);
        }
      }
    }

    if (bazaarSummary.present) {
      if (bazaarSummary.has_input && bazaarSummary.has_output && bazaarSummary.has_schema) {
        score += 10;
      } else {
        score += 5;
        issues.push("extensions.bazaar is present but incomplete (expected info.input, info.output, and schema).");
      }
    } else {
      issues.push("Missing extensions.bazaar discovery metadata (limits Bazaar/x402scan indexing).");
    }

    if (x402Version === 2) {
      if (challenge?.resource?.url && challenge?.resource?.description) {
        score += 5;
      } else {
        issues.push("Missing v2 resource.url or resource.description metadata.");
      }
    } else if (accepts.length > 0 && rawAccepts[0]?.resource) {
      score += 5;
    }

    if (corsExposesPaymentHeaders) {
      score += 5;
    } else {
      issues.push("Access-Control-Expose-Headers does not expose PAYMENT-REQUIRED / PAYMENT-RESPONSE.");
    }
  }

  const complianceScore = Math.max(0, Math.min(100, Math.round(score)));

  return {
    url: parsedUrl.toString(),
    method: normalizedMethod,
    http_status: httpStatus,
    is_x402: httpStatus === 402 && Boolean(challenge),
    latency_ms: latencyMs,
    content_type: contentType,
    ...(redirectLocation ? { redirect_location: redirectLocation } : {}),
    x402_version: x402Version,
    headers: {
      payment_required_present: Boolean(prHeaderRaw),
      x_payment_required_present: Boolean(xprHeaderRaw),
      header_body_consistent: headerBodyConsistent,
      cors_exposes_payment_headers: corsExposesPaymentHeaders,
    },
    resource:
      challenge?.resource && typeof challenge.resource === "object"
        ? {
            url: challenge.resource.url || null,
            description: challenge.resource.description || null,
            mime_type: challenge.resource.mimeType || null,
          }
        : null,
    accepts_count: accepts.length,
    accepts,
    bazaar: bazaarSummary,
    compliance_score: complianceScore,
    compliance_grade: gradeFromScore(complianceScore),
    issues,
    timestamp: new Date().toISOString(),
  };
}
