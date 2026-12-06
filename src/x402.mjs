const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const feePayerCache = {
  facilitatorUrl: "",
  feePayer: "",
  expiresAt: 0,
};

export const CORS_HEADERS = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Accept, X-PAYMENT, PAYMENT-SIGNATURE, X-X402-VERSION, Authorization, MCP-Protocol-Version, Mcp-Session-Id",
  "access-control-expose-headers":
    "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE, Mcp-Session-Id, MCP-Protocol-Version",
});

export function encodeBase64Json(obj) {
  const bytes = textEncoder.encode(JSON.stringify(obj));
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function decodeBase64Json(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("Empty payment header");
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  // Support both standard and URL-safe base64
  const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = normalized.length % 4;
  const padded = padLen === 0 ? normalized : normalized + "=".repeat(4 - padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return JSON.parse(textDecoder.decode(bytes));
}

export async function resolveSolanaFeePayer(config, fetchImpl = fetch) {
  if (!config.autoRefreshFeePayer) {
    return config.solanaFeePayer;
  }

  const now = Date.now();
  if (
    feePayerCache.facilitatorUrl === config.facilitatorUrl &&
    feePayerCache.feePayer &&
    now < feePayerCache.expiresAt
  ) {
    return feePayerCache.feePayer;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetchImpl(`${config.facilitatorUrl}/supported`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const kinds = Array.isArray(data?.kinds) ? data.kinds : [];
      const solExact =
        kinds.find(
          (k) =>
            k.x402Version === 2 &&
            k.scheme === "exact" &&
            k.network === config.solanaNetworkV2 &&
            k.extra?.feePayer
        ) ||
        kinds.find(
          (k) =>
            k.x402Version === 1 &&
            k.scheme === "exact" &&
            k.network === config.solanaNetworkV1 &&
            k.extra?.feePayer
        );

      const discovered = solExact?.extra?.feePayer || data?.signers?.["solana:*"]?.[0];
      if (typeof discovered === "string" && discovered.length >= 32) {
        feePayerCache.facilitatorUrl = config.facilitatorUrl;
        feePayerCache.feePayer = discovered;
        feePayerCache.expiresAt = now + 5 * 60 * 1000;
        return discovered;
      }
    }
  } catch {
    // Fallback cleanly to configured live-verified PayAI Solana feePayer
  }

  return config.solanaFeePayer;
}

export function clearFeePayerCache() {
  feePayerCache.facilitatorUrl = "";
  feePayerCache.feePayer = "";
  feePayerCache.expiresAt = 0;
}

/**
 * Builds canonical x402 v2 payment requirements matching live PayAI Facilitator (`amount`, CAIP-2 networks).
 * Note: Live PayAI Facilitator strictly rejects `maxAmountRequired` inside x402Version 2 requirements.
 * Verified live against PayAI /supported & /verify: Base Circle USDC uses native EIP-3009
 * (`extra: { name: "USD Coin", version: "2" }`) without requiring Permit2 / eip2612GasSponsoring extra fields.
 */
export function buildAcceptsV2(route, config, solanaFeePayer) {
  return [
    {
      scheme: "exact",
      network: config.baseNetworkV2,
      amount: route.amountAtomic,
      asset: config.baseUsdcAsset,
      payTo: config.basePayTo,
      maxTimeoutSeconds: config.paymentTimeoutSeconds,
      extra: {
        name: config.baseTokenName,
        version: config.baseTokenVersion,
      },
    },
    {
      scheme: "exact",
      network: config.solanaNetworkV2,
      amount: route.amountAtomic,
      asset: config.solanaUsdcAsset,
      payTo: config.solanaPayTo,
      maxTimeoutSeconds: config.paymentTimeoutSeconds,
      extra: {
        feePayer: solanaFeePayer || config.solanaFeePayer,
      },
    },
  ];
}

/**
 * Builds x402 v1 payment requirements (`maxAmountRequired`, legacy network names `base` / `solana`)
 * for backward-compatible verification of legacy v1 x402 clients.
 */
export function buildAcceptsV1(route, resourceUrl, config, solanaFeePayer) {
  return [
    {
      scheme: "exact",
      network: config.baseNetworkV1,
      maxAmountRequired: route.amountAtomic,
      resource: resourceUrl,
      description: route.description,
      mimeType: route.mimeType,
      payTo: config.basePayTo,
      maxTimeoutSeconds: config.paymentTimeoutSeconds,
      asset: config.baseUsdcAsset,
      outputSchema: route.bazaar?.info || undefined,
      extra: {
        name: config.baseTokenName,
        version: config.baseTokenVersion,
      },
    },
    {
      scheme: "exact",
      network: config.solanaNetworkV1,
      maxAmountRequired: route.amountAtomic,
      resource: resourceUrl,
      description: route.description,
      mimeType: route.mimeType,
      payTo: config.solanaPayTo,
      maxTimeoutSeconds: config.paymentTimeoutSeconds,
      asset: config.solanaUsdcAsset,
      outputSchema: route.bazaar?.info || undefined,
      extra: {
        feePayer: solanaFeePayer || config.solanaFeePayer,
      },
    },
  ];
}

export function buildPaymentRequiredPayload({
  route,
  resourceUrl,
  config,
  solanaFeePayer,
  version = 2,
  error = "Payment required",
}) {
  if (version === 1) {
    return {
      x402Version: 1,
      error,
      accepts: buildAcceptsV1(route, resourceUrl, config, solanaFeePayer),
    };
  }

  return {
    x402Version: 2,
    error,
    resource: {
      url: resourceUrl,
      description: route.description,
      mimeType: route.mimeType,
      serviceName: config.serviceName,
      tags: route.tags,
    },
    accepts: buildAcceptsV2(route, config, solanaFeePayer),
    extensions: {
      bazaar: route.bazaar,
    },
  };
}

export function createPaymentRequiredResponse({
  route,
  resourceUrl,
  config,
  solanaFeePayer,
  version = 2,
  error = "Payment required",
  details = null,
}) {
  const payload = buildPaymentRequiredPayload({
    route,
    resourceUrl,
    config,
    solanaFeePayer,
    version,
    error,
  });

  const bodyObj = details ? { ...payload, details } : payload;
  const headerValue = encodeBase64Json(payload);

  return new Response(JSON.stringify(bodyObj, null, 2), {
    status: 402,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "payment-required": headerValue,
    },
  });
}

function selectMatchingRequirement(paymentPayload, route, resourceUrl, config, solanaFeePayer) {
  const version = Number(paymentPayload?.x402Version || 2);

  if (version === 1) {
    const acceptsV1 = buildAcceptsV1(route, resourceUrl, config, solanaFeePayer);
    const network = paymentPayload?.network;
    const scheme = paymentPayload?.scheme || "exact";
    const match = acceptsV1.find((a) => a.network === network && a.scheme === scheme);
    if (!match) {
      return {
        error: `Unsupported v1 payment network/scheme (${scheme} on ${network || "unknown"}). Accepted: base, solana.`,
      };
    }
    return { version: 1, requirement: match };
  }

  if (version === 2) {
    const acceptsV2 = buildAcceptsV2(route, config, solanaFeePayer);
    const accepted = paymentPayload?.accepted;
    const network = accepted?.network || paymentPayload?.network;
    const scheme = accepted?.scheme || paymentPayload?.scheme || "exact";
    const match = acceptsV2.find((a) => a.network === network && a.scheme === scheme);
    if (!match) {
      return {
        error: `Unsupported v2 payment network/scheme (${scheme} on ${network || "unknown"}). Accepted: ${config.baseNetworkV2}, ${config.solanaNetworkV2}.`,
      };
    }

    // Verify client did not tamper with payTo, asset, or underpay amount
    if (accepted) {
      if (accepted.payTo && accepted.payTo.toLowerCase() !== match.payTo.toLowerCase()) {
        return { error: "Payment payTo mismatch with server requirement." };
      }
      if (accepted.asset && accepted.asset.toLowerCase() !== match.asset.toLowerCase()) {
        return { error: "Payment asset mismatch with server requirement." };
      }
      if (accepted.amount !== undefined) {
        try {
          if (BigInt(String(accepted.amount)) < BigInt(match.amount)) {
            return {
              error: `Insufficient payment amount: got ${accepted.amount}, required ${match.amount}.`,
            };
          }
        } catch {
          return { error: `Invalid payment amount '${accepted.amount}'.` };
        }
      }
    }

    return { version: 2, requirement: match };
  }

  return { error: `Unsupported x402Version '${version}'. Supported versions: 1, 2.` };
}

async function callFacilitator(facilitatorUrl, endpoint, payload, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetchImpl(`${facilitatorUrl}${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      data: {
        isValid: false,
        success: false,
        errorReason: "facilitator_unreachable",
        errorMessage: err?.message || String(err),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

function getRequestedChallengeVersion(request) {
  const headerVer = request.headers.get("x-x402-version");
  if (headerVer === "1") return 1;
  try {
    const url = new URL(request.url);
    if (url.searchParams.get("x402Version") === "1") return 1;
  } catch {
    // ignore
  }
  return 2;
}

/**
 * Full PayAI x402 payment gate:
 * 1. If unpaid -> return HTTP 402 with canonical PAYMENT-REQUIRED header + JSON body.
 * 2. If paid -> verify via POST {facilitatorUrl}/verify BEFORE running handler.
 * 3. Run handler -> only settle on 2xx responses (never charge on 4xx/5xx input or upstream errors).
 * 4. Settle via POST {facilitatorUrl}/settle -> attach PAYMENT-RESPONSE & X-PAYMENT-RESPONSE headers.
 */
export async function withX402Payment({
  request,
  route,
  resourceUrl,
  config,
  fetchImpl = fetch,
  handler,
  onPaymentEvent = null,
}) {
  const solanaFeePayer = await resolveSolanaFeePayer(config, fetchImpl);
  const paymentHeader =
    request.headers.get("payment-signature") || request.headers.get("x-payment");

  if (!paymentHeader) {
    return createPaymentRequiredResponse({
      route,
      resourceUrl,
      config,
      solanaFeePayer,
      version: getRequestedChallengeVersion(request),
    });
  }

  let paymentPayload;
  try {
    paymentPayload = decodeBase64Json(paymentHeader);
  } catch (err) {
    onPaymentEvent?.({ stage: "verify_failed", errorReason: "invalid_payment_header" });
    return createPaymentRequiredResponse({
      route,
      resourceUrl,
      config,
      solanaFeePayer,
      version: 2,
      error: "Invalid payment header encoding (expected base64 JSON).",
      details: { reason: "invalid_payment_header", message: err?.message || "decode_failed" },
    });
  }

  const matched = selectMatchingRequirement(
    paymentPayload,
    route,
    resourceUrl,
    config,
    solanaFeePayer
  );
  if (matched.error) {
    onPaymentEvent?.({ stage: "verify_failed", errorReason: "requirement_mismatch" });
    return createPaymentRequiredResponse({
      route,
      resourceUrl,
      config,
      solanaFeePayer,
      version: 2,
      error: matched.error,
      details: { reason: "requirement_mismatch" },
    });
  }

  const facilitatorRequest = {
    x402Version: matched.version,
    paymentPayload,
    paymentRequirements: matched.requirement,
  };

  // Step 1: Verify payment with PayAI Facilitator
  const verifyRes = await callFacilitator(
    config.facilitatorUrl,
    "/verify",
    facilitatorRequest,
    fetchImpl
  );

  if (!verifyRes.ok || verifyRes.data?.isValid !== true) {
    const verifyReason =
      verifyRes.data?.invalidReason || verifyRes.data?.errorReason || "invalid_payment";
    onPaymentEvent?.({ stage: "verify_failed", errorReason: verifyReason });
    return createPaymentRequiredResponse({
      route,
      resourceUrl,
      config,
      solanaFeePayer,
      version: matched.version,
      error:
        verifyRes.data?.invalidMessage ||
        verifyRes.data?.invalidReason ||
        verifyRes.data?.errorMessage ||
        "Payment verification failed.",
      details: {
        stage: "verify",
        facilitatorStatus: verifyRes.status,
        invalidReason: verifyReason,
      },
    });
  }

  // Step 2: Execute protected resource handler
  const handlerResponse = await handler({
    payer: verifyRes.data?.payer || "",
    network: matched.requirement.network,
    x402Version: matched.version,
  });

  // Never settle/charge the agent if handler returned a 4xx/5xx error
  if (!handlerResponse || handlerResponse.status < 200 || handlerResponse.status >= 300) {
    onPaymentEvent?.({ stage: "handler_error_unsettled", errorReason: null });
    return handlerResponse;
  }

  // Step 3: Settle on-chain via PayAI Facilitator
  const settleRes = await callFacilitator(
    config.facilitatorUrl,
    "/settle",
    facilitatorRequest,
    fetchImpl
  );

  if (!settleRes.ok || settleRes.data?.success !== true) {
    const settleReason = settleRes.data?.errorReason || "settlement_failed";
    onPaymentEvent?.({ stage: "settle_failed", errorReason: settleReason });
    return createPaymentRequiredResponse({
      route,
      resourceUrl,
      config,
      solanaFeePayer,
      version: matched.version,
      error:
        settleRes.data?.errorMessage ||
        settleRes.data?.errorReason ||
        "Payment settlement failed.",
      details: {
        stage: "settle",
        facilitatorStatus: settleRes.status,
        errorReason: settleReason,
      },
    });
  }

  onPaymentEvent?.({ stage: "settled_200", errorReason: null });

  const settlementReceipt = {
    success: true,
    transaction: settleRes.data.transaction || "",
    network: settleRes.data.network || matched.requirement.network,
    payer: settleRes.data.payer || verifyRes.data.payer || "",
  };
  const encodedReceipt = encodeBase64Json(settlementReceipt);

  const outHeaders = new Headers(handlerResponse.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!outHeaders.has(k)) outHeaders.set(k, v);
  }
  outHeaders.set("payment-response", encodedReceipt);
  outHeaders.set("x-payment-response", encodedReceipt);

  return new Response(handlerResponse.body, {
    status: handlerResponse.status,
    statusText: handlerResponse.statusText,
    headers: outHeaders,
  });
}
