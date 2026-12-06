import { PAID_ROUTES, SERVICE_VERSION } from "./config.mjs";
import { getOrigin } from "./discovery.mjs";
import { CORS_HEADERS, decodeBase64Json, encodeBase64Json } from "./x402.mjs";

export const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(["2025-03-26", "2024-11-05"]);

const LOCAL_ONLY_ROUTE_IDS = new Set(["csv-clean", "json-normalize", "prompt-guard"]);

const PARAM_SCHEMA_OVERRIDES = Object.freeze({
  "rss-json": {
    limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
  },
  "crypto-ohlcv": {
    interval: { default: "1h" },
    limit: { type: "integer", minimum: 5, maximum: 200, default: 24 },
  },
  "crypto-orderbook": {
    depth: { type: "integer", minimum: 5, maximum: 100, default: 20 },
    order_usd: { type: "number", minimum: 100, maximum: 5000000, default: 10000 },
  },
  "defi-yields": {
    stablecoin_only: { type: "boolean", enum: undefined },
    min_tvl: { type: "number", minimum: 0, default: 1000000 },
    limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
  },
  "evm-wallet": {
    chain: { default: "base" },
  },
  "solana-wallet": {
    address: { minLength: 32, maxLength: 44 },
  },
  "youtube-transcript": {
    video_id: { pattern: "^[A-Za-z0-9_-]{11}$" },
    lang: { default: "en" },
  },
  "html-to-markdown": {
    include_links: {
      type: "boolean",
      default: true,
      description: "Include extracted outbound links in response (default true).",
    },
    include_tables: {
      type: "boolean",
      default: true,
      description: "Include extracted HTML tables in response (default true).",
    },
  },
  "json-normalize": {
    data: {
      type: "object",
      description: "Optional pre-parsed JSON object or array to flatten, dedupe, and profile.",
    },
    trim: {
      type: "boolean",
      default: true,
      description: "Trim string values during normalization (default true).",
    },
    separator: {
      type: "string",
      default: ".",
      description: "Key separator used when flattening nested objects (default '.').",
    },
  },
  "token-safety": {
    chain: { default: "base" },
  },
  "package-audit": {
    ecosystem: { default: "npm" },
  },
  "x402-probe": {
    method: { default: "GET" },
  },
});

export function routeIdToToolName(routeId) {
  return String(routeId || "").replace(/-/g, "_");
}

const ROUTE_BY_TOOL_NAME = new Map(PAID_ROUTES.map((route) => [routeIdToToolName(route.id), route]));

function cleanSchemaProp(prop) {
  const cleaned = {};
  for (const [k, v] of Object.entries(prop)) {
    if (v !== undefined) cleaned[k] = v;
  }
  if (!cleaned.type) {
    cleaned.type = "string";
  }
  return cleaned;
}

export function buildInputSchemaForRoute(route) {
  const inputSchema = route.bazaar?.schema?.properties?.input?.properties || {};
  const bodyFields = route.bazaar?.info?.input?.bodyFields || {};
  const overrides = PARAM_SCHEMA_OVERRIDES[route.id] || {};

  const sourceObj = route.method === "GET" ? inputSchema.queryParams || {} : inputSchema.body || {};
  const rawProps = sourceObj.properties || {};
  const required = Array.isArray(sourceObj.required) ? [...sourceObj.required] : [];

  const properties = {};
  const allKeys = new Set([...Object.keys(rawProps), ...Object.keys(bodyFields), ...Object.keys(overrides)]);

  for (const key of allKeys) {
    const schemaDef = rawProps[key] || {};
    const fieldDef = bodyFields[key] || {};
    const overrideDef = overrides[key] || {};

    const merged = {
      ...schemaDef,
      ...(fieldDef.type && !schemaDef.type ? { type: fieldDef.type } : {}),
      ...(fieldDef.description ? { description: fieldDef.description } : {}),
      ...overrideDef,
    };

    properties[key] = cleanSchemaProp(merged);

    if (fieldDef.required === true && !required.includes(key)) {
      required.push(key);
    }
  }

  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

export function buildMcpTools(config) {
  return PAID_ROUTES.map((route) => {
    const openWorldHint = !LOCAL_ONLY_ROUTE_IDS.has(route.id);
    return {
      name: routeIdToToolName(route.id),
      description: `${route.summary} [$${route.priceUsd} USDC via x402 on Base/Solana]`,
      inputSchema: buildInputSchemaForRoute(route),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: !openWorldHint,
        openWorldHint,
      },
      _meta: {
        x402: {
          priceUsd: route.priceUsd,
          amountAtomic: route.amountAtomic,
          currency: "USDC",
          networks: [config.baseNetworkV2, config.solanaNetworkV2],
          facilitator: config.facilitatorUrl,
        },
      },
    };
  });
}

function negotiateProtocolVersion(requested) {
  if (typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

function jsonRpcResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function makeRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function makeRpcError(id, code, message, data = undefined) {
  return {
    jsonrpc: "2.0",
    id: id === undefined ? null : id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function extractPaymentHeader(request, params) {
  const metaPayment = params?._meta?.["x402/payment"];
  if (typeof metaPayment === "string" && metaPayment.trim()) {
    return { headerName: "payment-signature", headerValue: metaPayment.trim() };
  }
  if (metaPayment && typeof metaPayment === "object" && !Array.isArray(metaPayment)) {
    return { headerName: "payment-signature", headerValue: encodeBase64Json(metaPayment) };
  }

  const sig = request.headers.get("payment-signature");
  if (sig && sig.trim()) {
    return { headerName: "payment-signature", headerValue: sig.trim() };
  }

  const legacy = request.headers.get("x-payment");
  if (legacy && legacy.trim()) {
    return { headerName: "x-payment", headerValue: legacy.trim() };
  }

  return null;
}

function buildSyntheticRouteRequest(route, toolArgs, incomingRequest, origin, params) {
  const headers = new Headers({
    accept: "application/json",
  });

  const payment = extractPaymentHeader(incomingRequest, params);
  if (payment) {
    headers.set(payment.headerName, payment.headerValue);
  }

  const x402Ver = incomingRequest.headers.get("x-x402-version");
  if (x402Ver) {
    headers.set("x-x402-version", x402Ver);
  }

  if (route.method === "GET") {
    const targetUrl = new URL(`${origin}${route.path}`);
    for (const [key, value] of Object.entries(toolArgs)) {
      if (value === undefined || value === null) continue;
      targetUrl.searchParams.set(key, String(value));
    }
    return new Request(targetUrl.toString(), {
      method: "GET",
      headers,
    });
  }

  headers.set("content-type", "application/json; charset=utf-8");
  return new Request(`${origin}${route.path}`, {
    method: route.method,
    headers,
    body: JSON.stringify(toolArgs),
  });
}

async function parseJsonSafe(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

async function handleToolsCall(id, params, incomingRequest, { origin, config, executePaidRoute }) {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return makeRpcError(id, -32602, "Invalid params: expected object with 'name' and optional 'arguments'.");
  }

  const toolName = typeof params.name === "string" ? params.name.trim() : "";
  if (!toolName) {
    return makeRpcError(id, -32602, "Invalid params: missing required string 'name'.");
  }

  const route = ROUTE_BY_TOOL_NAME.get(toolName);
  if (!route) {
    return makeRpcError(id, -32602, `Unknown tool '${toolName}'. Call tools/list to inspect available tools.`);
  }

  const rawArgs = params.arguments;
  if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== "object" || Array.isArray(rawArgs))) {
    return makeRpcError(id, -32602, "Invalid params: 'arguments' must be a JSON object.");
  }
  const toolArgs = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

  const syntheticRequest = buildSyntheticRouteRequest(route, toolArgs, incomingRequest, origin, params);
  const routeResponse = await executePaidRoute(route, syntheticRequest);
  const responseBody = await parseJsonSafe(routeResponse);

  // Unpaid or rejected x402 payment -> structured MCP tool error with x402 v2 challenge
  if (routeResponse.status === 402) {
    let challenge = responseBody;
    if (!challenge || !Array.isArray(challenge.accepts)) {
      const headerRaw = routeResponse.headers.get("payment-required");
      if (headerRaw) {
        try {
          challenge = decodeBase64Json(headerRaw);
        } catch {
          // keep responseBody fallback
        }
      }
    }

    const challengeWithFacilitator = {
      ...challenge,
      facilitator: config.facilitatorUrl,
    };

    return makeRpcResult(id, {
      content: [
        {
          type: "text",
          text: JSON.stringify(challengeWithFacilitator),
        },
      ],
      isError: true,
      _meta: {
        "x402/payment-required": challengeWithFacilitator,
      },
    });
  }

  // Paid & succeeded (2xx) -> return tool output + x402 settlement receipt
  if (routeResponse.status >= 200 && routeResponse.status < 300) {
    let settlementReceipt = null;
    const receiptHeader =
      routeResponse.headers.get("payment-response") || routeResponse.headers.get("x-payment-response");
    if (receiptHeader) {
      try {
        settlementReceipt = decodeBase64Json(receiptHeader);
      } catch {
        settlementReceipt = { raw: receiptHeader };
      }
    }

    return makeRpcResult(id, {
      content: [
        {
          type: "text",
          text: JSON.stringify(responseBody),
        },
      ],
      isError: false,
      ...(settlementReceipt
        ? {
            _meta: {
              "x402/payment-response": settlementReceipt,
            },
          }
        : {}),
    });
  }

  // Validation / SSRF / upstream error (4xx/5xx, NEVER settled by withX402Payment)
  const errorPayload =
    responseBody && typeof responseBody === "object" && !Array.isArray(responseBody)
      ? { ...responseBody, status: routeResponse.status, settled: false }
      : { error: String(responseBody || "Tool execution failed."), status: routeResponse.status, settled: false };

  return makeRpcResult(id, {
    content: [
      {
        type: "text",
        text: JSON.stringify(errorPayload),
      },
    ],
    isError: true,
  });
}

async function dispatchJsonRpcMessage(msg, incomingRequest, context) {
  const { config } = context;

  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return { response: makeRpcError(null, -32600, "Invalid Request: expected JSON-RPC 2.0 object."), status: 400 };
  }

  const { jsonrpc, id, method, params } = msg;
  const isNotification = id === undefined;

  if (jsonrpc !== "2.0" || typeof method !== "string" || !method.trim()) {
    return {
      response: makeRpcError(id ?? null, -32600, "Invalid Request: 'jsonrpc' must be '2.0' and 'method' must be a string."),
      status: 400,
    };
  }

  // MCP notifications (e.g. notifications/initialized) return 202 Accepted with no body
  if (method === "notifications/initialized" || (isNotification && method.startsWith("notifications/"))) {
    return { response: null, status: 202 };
  }

  if (method === "initialize") {
    const protocolVersion = negotiateProtocolVersion(params?.protocolVersion);
    return {
      response: makeRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: {
            listChanged: false,
          },
        },
        serverInfo: {
          name: "x402-data-worker",
          version: SERVICE_VERSION,
        },
        instructions:
          `Zero-KYC x402 pay-per-call data cleaning, web/SEO/security auditing, prompt-injection scanning, crypto spot/OHLCV/orderbook, DeFi yields, EVM/Solana wallets, multi-chain token safety, npm/PyPI OSV package vulnerability audits, live x402 compliance probing, YouTube transcripts, DNS domain intel, and GitHub repo analytics (${PAID_ROUTES.length} tools). Discovery (GET /mcp, GET /.well-known/mcp.json, initialize, ping, tools/list) is 100% free. Paid tools/call executions settle per call in Base USDC (${config.baseNetworkV2}) or Solana USDC (${config.solanaNetworkV2}) via PayAI Facilitator (${config.facilitatorUrl}). Provide x402 payment authorization via params._meta["x402/payment"] (standard @x402/mcp JSON payload or base64 string) or HTTP PAYMENT-SIGNATURE / X-PAYMENT header. Unpaid calls return an x402 v2 payment challenge in _meta["x402/payment-required"] and structured JSON text; invalid inputs (4xx) and upstream errors (5xx) are never settled.`,
      }),
      status: 200,
    };
  }

  if (method === "ping") {
    return { response: makeRpcResult(id, {}), status: 200 };
  }

  if (method === "tools/list") {
    return {
      response: makeRpcResult(id, {
        tools: buildMcpTools(config),
      }),
      status: 200,
    };
  }

  if (method === "tools/call") {
    const rpcRes = await handleToolsCall(id, params, incomingRequest, context);
    return { response: rpcRes, status: 200 };
  }

  if (isNotification) {
    return { response: null, status: 202 };
  }

  return {
    response: makeRpcError(id, -32601, `Method not found: '${method}'.`),
    status: 200,
  };
}

export function handleMcpGet(request, config) {
  const origin = getOrigin(request, config);
  const endpoint = `${origin}/mcp`;

  const info = {
    service: config.serviceName,
    version: SERVICE_VERSION,
    protocol: "mcp",
    protocolVersion: DEFAULT_PROTOCOL_VERSION,
    supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
    transport: "streamable-http",
    endpoint,
    tools_count: PAID_ROUTES.length,
    tools: PAID_ROUTES.map((route) => ({
      name: routeIdToToolName(route.id),
      method: route.method,
      path: route.path,
      price_usd: route.priceUsd,
      amount_atomic: route.amountAtomic,
      currency: "USDC",
      summary: route.summary,
    })),
    payment: {
      protocol: "x402",
      x402Version: 2,
      currency: "USDC",
      facilitator: config.facilitatorUrl,
      networks: [config.baseNetworkV2, config.solanaNetworkV2],
      discovery_free: true,
      accepted_payment_carriers: [
        'params._meta["x402/payment"]',
        "PAYMENT-SIGNATURE",
        "X-PAYMENT",
      ],
    },
    claude_desktop_config: {
      mcpServers: {
        "x402-data-worker": {
          type: "http",
          url: endpoint,
        },
      },
    },
    links: {
      directory: `${origin}/`,
      openapi: `${origin}/openapi.json`,
      well_known_x402: `${origin}/.well-known/x402`,
      well_known_mcp: `${origin}/.well-known/mcp.json`,
      llms_txt: `${origin}/llms.txt`,
      health: `${origin}/health`,
    },
  };

  return new Response(JSON.stringify(info, null, 2), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
}

export function buildWellKnownMcp(origin, config) {
  return {
    name: "io.github.devbox-zero-ops/x402-data-worker",
    version: SERVICE_VERSION,
    description: config.serviceDescription,
    endpoint: `${origin}/mcp`,
    transport: "streamable-http",
    protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
    authentication: {
      type: "x402",
      x402Version: 2,
      currency: "USDC",
      facilitator: config.facilitatorUrl,
      networks: [config.baseNetworkV2, config.solanaNetworkV2],
      discovery_free: true,
    },
    websiteUrl: origin,
    icons: [
      {
        src: `${origin}/icon.svg`,
        mimeType: "image/svg+xml",
      },
    ],
    tools_count: PAID_ROUTES.length,
    tools: PAID_ROUTES.map((route) => ({
      name: routeIdToToolName(route.id),
      description: route.summary,
      method: route.method,
      path: route.path,
      price_usd: route.priceUsd,
      amount_atomic: route.amountAtomic,
      currency: "USDC",
    })),
    links: {
      directory: `${origin}/`,
      mcp: `${origin}/mcp`,
      openapi: `${origin}/openapi.json`,
      well_known_x402: `${origin}/.well-known/x402`,
      llms_txt: `${origin}/llms.txt`,
      health: `${origin}/health`,
    },
  };
}

export function handleWellKnownMcp(request, config) {
  const origin = getOrigin(request, config);
  return new Response(JSON.stringify(buildWellKnownMcp(origin, config), null, 2), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
}

export async function handleMcpPost(request, { origin, config, executePaidRoute }) {
  const rawBody = await request.text();
  const byteLen = new TextEncoder().encode(rawBody).byteLength;
  if (byteLen > config.maxInputBytes) {
    return jsonRpcResponse(
      makeRpcError(null, -32600, `Request payload (${byteLen} bytes) exceeds max limit of ${config.maxInputBytes} bytes.`),
      413
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return jsonRpcResponse(makeRpcError(null, -32700, "Parse error: invalid JSON body."), 400);
  }

  const context = { origin, config, executePaidRoute };

  // Support JSON-RPC 2.0 batch arrays per MCP Streamable HTTP spec
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return jsonRpcResponse(makeRpcError(null, -32600, "Invalid Request: empty JSON-RPC batch."), 400);
    }
    const results = [];
    for (const item of parsed) {
      const { response } = await dispatchJsonRpcMessage(item, request, context);
      if (response !== null) {
        results.push(response);
      }
    }
    if (results.length === 0) {
      return new Response(null, { status: 202, headers: { ...CORS_HEADERS } });
    }
    return jsonRpcResponse(results, 200);
  }

  const { response, status } = await dispatchJsonRpcMessage(parsed, request, context);
  if (response === null) {
    return new Response(null, { status: 202, headers: { ...CORS_HEADERS } });
  }
  return jsonRpcResponse(response, status);
}
