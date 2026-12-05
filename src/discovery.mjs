import { PAID_ROUTES, SERVICE_VERSION } from "./config.mjs";
import { buildAcceptsV2, CORS_HEADERS, resolveSolanaFeePayer } from "./x402.mjs";

export function getOrigin(request, config) {
  if (config.publicOrigin) return config.publicOrigin;
  try {
    return new URL(request.url).origin;
  } catch {
    return "https://x402-data-worker.workers.dev";
  }
}

export function buildWellKnownX402(origin, config, solanaFeePayer) {
  const resources = PAID_ROUTES.map((route) => `${origin}${route.path}`);
  const endpoints = PAID_ROUTES.map((route) => ({
    id: route.id,
    method: route.method,
    url: `${origin}${route.path}`,
    path: route.path,
    price_usd: route.priceUsd,
    amount_atomic: route.amountAtomic,
    asset_symbol: "USDC",
    summary: route.summary,
    description: route.description,
    mimeType: route.mimeType,
    tags: route.tags,
    accepts: buildAcceptsV2(route, config, solanaFeePayer),
    extensions: {
      bazaar: route.bazaar,
    },
  }));

  return {
    version: 1,
    x402Version: 2,
    instructions:
      "Zero-KYC deterministic data cleaning and web extraction API. Call any paid resource without payment to receive an HTTP 402 PAYMENT-REQUIRED challenge payable in Base USDC (eip155:8453) or Solana USDC (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp) via PayAI Facilitator.",
    resources,
    ownershipProofs: config.ownershipProofs,
    facilitator: config.facilitatorUrl,
    service: {
      name: config.serviceName,
      version: SERVICE_VERSION,
      description: config.serviceDescription,
      openapi: `${origin}/openapi.json`,
      health: `${origin}/health`,
      directory: `${origin}/`,
    },
    wallets: {
      [config.baseNetworkV2]: {
        asset: config.baseUsdcAsset,
        payTo: config.basePayTo,
      },
      [config.solanaNetworkV2]: {
        asset: config.solanaUsdcAsset,
        payTo: config.solanaPayTo,
        feePayer: solanaFeePayer || config.solanaFeePayer,
      },
    },
    endpoints,
  };
}

export function buildOpenApiSpec(origin, config, solanaFeePayer) {
  const paymentExtension = (route) => ({
    protocols: ["x402"],
    x402Version: 2,
    price: route.priceUsd,
    currency: "USDC",
    amountAtomic: route.amountAtomic,
    facilitator: config.facilitatorUrl,
    accepts: buildAcceptsV2(route, config, solanaFeePayer),
  });

  const routeById = Object.fromEntries(PAID_ROUTES.map((r) => [r.id, r]));
  const csvRoute = routeById["csv-clean"];
  const pageRoute = routeById["page-tables"];
  const mdRoute = routeById["html-to-markdown"];
  const metaRoute = routeById["url-meta"];
  const jsonRoute = routeById["json-normalize"];
  const rssRoute = routeById["rss-json"];
  const cryptoRoute = routeById["crypto-primary"];

  return {
    openapi: "3.1.0",
    info: {
      title: config.serviceName,
      version: SERVICE_VERSION,
      description: config.serviceDescription,
      contact: {
        name: "DevBox ZeroOps",
        email: "chenweiyi0827@gmail.com",
        url: "https://github.com/devbox-zero-ops/x402-data-worker",
      },
      license: {
        name: "MIT",
        url: "https://opensource.org/licenses/MIT",
      },
    },
    servers: [{ url: origin }],
    components: {
      securitySchemes: {
        x402Payment: {
          type: "apiKey",
          in: "header",
          name: "PAYMENT-SIGNATURE",
          description: "Base64-encoded x402 v2 payment authorization payload (PayAI Facilitator; Base USDC or Solana USDC).",
        },
      },
    },
    tags: [
      { name: "discovery", description: "Free health, directory, and x402 Bazaar manifests" },
      { name: "csv", description: "Messy CSV/TSV repair and normalization" },
      { name: "json", description: "Messy JSON/JSONL repair, flattening, and schema profiling" },
      { name: "data-cleaning", description: "Deterministic tabular cleaning and schema inference" },
      { name: "scraping", description: "SSRF-safe public webpage retrieval" },
      { name: "markdown", description: "Clean LLM-ready Markdown generation" },
      { name: "tables", description: "Structured HTML table extraction" },
      { name: "html", description: "Deterministic HTML parsing" },
      { name: "metadata", description: "Link unfurling, OpenGraph, Twitter Cards, and feeds" },
      { name: "rss", description: "RSS 2.0, Atom 1.0, and JSON Feed normalization" },
      { name: "crypto", description: "Multi-venue primary spot price consensus and divergence checks" },
      { name: "extract", description: "Structured entity, metadata, and JSON-LD extraction" },
    ],
    paths: {
      "/": {
        get: {
          operationId: "getDirectory",
          summary: "API directory and pricing overview",
          tags: ["discovery"],
          security: [],
          responses: {
            "200": { description: "JSON or HTML API directory" },
          },
        },
      },
      "/health": {
        get: {
          operationId: "getHealth",
          summary: "Health and live PayAI Facilitator connectivity check",
          tags: ["discovery"],
          security: [],
          responses: {
            "200": { description: "Service and facilitator connectivity status" },
          },
        },
      },
      "/.well-known/x402": {
        get: {
          operationId: "getWellKnownX402",
          summary: "Machine-readable x402 Bazaar discovery manifest",
          tags: ["discovery"],
          security: [],
          responses: {
            "200": { description: "x402 discovery manifest" },
          },
        },
      },
      "/api/v1/csv-clean": {
        post: {
          operationId: "cleanCsv",
          summary: csvRoute.summary,
          description: csvRoute.description,
          tags: csvRoute.tags,
          security: [{ x402Payment: [] }],
          "x-payment-info": paymentExtension(csvRoute),
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["csv"],
                  properties: {
                    csv: { type: "string", description: "Raw messy CSV or TSV string" },
                    delimiter: { type: "string", maxLength: 1, description: "Optional explicit delimiter" },
                    dedupe: { type: "boolean", default: true },
                    trim: { type: "boolean", default: true },
                    normalize_dates: { type: "boolean", default: true },
                    infer_types: { type: "boolean", default: true },
                  },
                },
                example: csvRoute.bazaar.info.input.body,
              },
              "text/csv": {
                schema: { type: "string" },
              },
              "text/tab-separated-values": {
                schema: { type: "string" },
              },
            },
          },
          responses: {
            "200": {
              description: "Cleaned CSV, structured rows, inferred column schema, and repair statistics",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["clean_csv", "rows", "columns", "inferred_schema", "stats"],
                    properties: {
                      clean_csv: { type: "string" },
                      columns: { type: "array", items: { type: "string" } },
                      rows: { type: "array", items: { type: "object" } },
                      inferred_schema: { type: "array", items: { type: "object" } },
                      stats: { type: "object" },
                    },
                  },
                  example: csvRoute.bazaar.info.output.example,
                },
              },
            },
            "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header and JSON body)" },
            "400": { description: "Invalid CSV or JSON request body (not settled)" },
          },
        },
      },
      "/api/v1/page-tables": {
        get: {
          operationId: "extractPageTables",
          summary: pageRoute.summary,
          description: pageRoute.description,
          tags: pageRoute.tags,
          security: [{ x402Payment: [] }],
          "x-payment-info": paymentExtension(pageRoute),
          parameters: [
            {
              name: "url",
              in: "query",
              required: true,
              description: "Public http:// or https:// URL to fetch and extract",
              schema: { type: "string", format: "uri" },
              example: "https://example.com",
            },
          ],
          responses: {
            "200": {
              description: "Clean LLM-ready Markdown, structured HTML tables, headings, metadata, and outbound links",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["url", "final_url", "status", "markdown", "tables", "headings", "links", "stats"],
                    properties: {
                      url: { type: "string" },
                      final_url: { type: "string" },
                      status: { type: "integer" },
                      title: { type: ["string", "null"] },
                      canonical_url: { type: ["string", "null"] },
                      meta_description: { type: ["string", "null"] },
                      markdown: { type: "string" },
                      tables: { type: "array", items: { type: "object" } },
                      headings: { type: "array", items: { type: "object" } },
                      links: { type: "array", items: { type: "object" } },
                      json_ld: { type: "array", items: { type: "object" } },
                      stats: { type: "object" },
                    },
                  },
                  example: pageRoute.bazaar.info.output.example,
                },
              },
            },
            "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header and JSON body)" },
            "400": { description: "Missing URL or SSRF-blocked target (not settled)" },
          },
        },
      },
      "/api/v1/html-to-markdown": {
        post: {
          operationId: "htmlToMarkdown",
          summary: mdRoute.summary,
          description: mdRoute.description,
          tags: mdRoute.tags,
          security: [{ x402Payment: [] }],
          "x-payment-info": paymentExtension(mdRoute),
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    html: { type: "string", description: "Raw HTML string to convert" },
                    url: { type: "string", format: "uri", description: "Optional public URL to fetch via SSRF guard" },
                    base_url: { type: "string", format: "uri", description: "Optional base URL for relative links" },
                    include_links: { type: "boolean", default: true },
                    include_tables: { type: "boolean", default: true },
                  },
                },
                example: mdRoute.bazaar.info.input.body,
              },
              "text/html": {
                schema: { type: "string" },
              },
            },
          },
          responses: {
            "200": {
              description: "Structured Markdown plus extracted emails, prices, dates, JSON-LD, headings, links, and tables",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["markdown", "tables", "headings", "entities", "json_ld", "links", "stats"],
                    properties: {
                      title: { type: ["string", "null"] },
                      canonical_url: { type: ["string", "null"] },
                      meta_description: { type: ["string", "null"] },
                      markdown: { type: "string" },
                      tables: { type: "array", items: { type: "object" } },
                      headings: { type: "array", items: { type: "object" } },
                      entities: {
                        type: "object",
                        properties: {
                          emails: { type: "array", items: { type: "string" } },
                          prices: { type: "array", items: { type: "object" } },
                          dates: { type: "array", items: { type: "string" } },
                        },
                      },
                      json_ld: { type: "array", items: { type: "object" } },
                      links: { type: "array", items: { type: "object" } },
                      stats: { type: "object" },
                    },
                  },
                  example: mdRoute.bazaar.info.output.example,
                },
              },
            },
            "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header and JSON body)" },
            "400": { description: "Invalid HTML/JSON input or SSRF-blocked URL (not settled)" },
          },
        },
      },
      "/api/v1/url-meta": {
        get: {
          operationId: "extractUrlMeta",
          summary: metaRoute.summary,
          description: metaRoute.description,
          tags: metaRoute.tags,
          security: [{ x402Payment: [] }],
          "x-payment-info": paymentExtension(metaRoute),
          parameters: [
            {
              name: "url",
              in: "query",
              required: true,
              description: "Public http:// or https:// URL to unfurl",
              schema: { type: "string", format: "uri" },
              example: "https://example.com",
            },
          ],
          responses: {
            "200": {
              description: "Structured URL metadata, OpenGraph, Twitter Cards, favicon, feeds, and JSON-LD",
              content: {
                "application/json": {
                  schema: { type: "object" },
                  example: metaRoute.bazaar.info.output.example,
                },
              },
            },
            "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header and JSON body)" },
            "400": { description: "Missing URL or SSRF-blocked target (not settled)" },
          },
        },
      },
      "/api/v1/json-normalize": {
        post: {
          operationId: "normalizeJson",
          summary: jsonRoute.summary,
          description: jsonRoute.description,
          tags: jsonRoute.tags,
          security: [{ x402Payment: [] }],
          "x-payment-info": paymentExtension(jsonRoute),
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    raw: { type: "string", description: "Raw messy JSON, JSONL/NDJSON, or fenced JSON string" },
                    data: { description: "Optional JSON object or array" },
                    flatten: { type: "boolean", default: true },
                    dedupe: { type: "boolean", default: true },
                    trim: { type: "boolean", default: true },
                    coerce_numbers: { type: "boolean", default: true },
                    separator: { type: "string", default: "." },
                  },
                },
                example: jsonRoute.bazaar.info.input.body,
              },
              "text/plain": {
                schema: { type: "string" },
              },
            },
          },
          responses: {
            "200": {
              description: "Normalized rectangular records, inferred schema, flattened CSV, and repair statistics",
              content: {
                "application/json": {
                  schema: { type: "object" },
                  example: jsonRoute.bazaar.info.output.example,
                },
              },
            },
            "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header and JSON body)" },
            "400": { description: "Unparseable input (not settled)" },
          },
        },
      },
      "/api/v1/rss-json": {
        get: {
          operationId: "parseRssFeed",
          summary: rssRoute.summary,
          description: rssRoute.description,
          tags: rssRoute.tags,
          security: [{ x402Payment: [] }],
          "x-payment-info": paymentExtension(rssRoute),
          parameters: [
            {
              name: "url",
              in: "query",
              required: true,
              description: "Public RSS 2.0, Atom 1.0, or JSON Feed URL",
              schema: { type: "string", format: "uri" },
              example: "https://hnrss.org/frontpage",
            },
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of feed items (1-100, default 25)",
              schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
              example: 10,
            },
          ],
          responses: {
            "200": {
              description: "Normalized JSON feed metadata and items",
              content: {
                "application/json": {
                  schema: { type: "object" },
                  example: rssRoute.bazaar.info.output.example,
                },
              },
            },
            "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header and JSON body)" },
            "400": { description: "Missing URL, SSRF-blocked target, or unrecognized feed format (not settled)" },
          },
        },
      },
      "/api/v1/crypto-primary": {
        get: {
          operationId: "getCryptoPrimary",
          summary: cryptoRoute.summary,
          description: cryptoRoute.description,
          tags: cryptoRoute.tags,
          security: [{ x402Payment: [] }],
          "x-payment-info": paymentExtension(cryptoRoute),
          parameters: [
            {
              name: "symbol",
              in: "query",
              required: true,
              description: "Base crypto ticker symbol (e.g. BTC, ETH, SOL, LINK, ARB, OP, DOGE)",
              schema: { type: "string" },
              example: "BTC",
            },
          ],
          responses: {
            "200": {
              description: "Multi-venue spot price consensus and per-venue market metrics",
              content: {
                "application/json": {
                  schema: { type: "object" },
                  example: cryptoRoute.bazaar.info.output.example,
                },
              },
            },
            "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header and JSON body)" },
            "400": { description: "Missing or invalid symbol (not settled)" },
            "404": { description: "Symbol not listed on queried primary venues (not settled)" },
          },
        },
      },
    },
  };
}

export async function handleHealth(config, fetchImpl = fetch) {
  const started = Date.now();
  let reachable = false;
  let status = 0;
  let baseV2Supported = false;
  let solanaV2Supported = false;
  let solanaFeePayer = config.solanaFeePayer;
  let extensions = [];
  let error = null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetchImpl(`${config.facilitatorUrl}/supported`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    status = res.status;
    if (res.ok) {
      reachable = true;
      const data = await res.json();
      const kinds = Array.isArray(data?.kinds) ? data.kinds : [];
      extensions = Array.isArray(data?.extensions) ? data.extensions : [];
      baseV2Supported = kinds.some(
        (k) => k.x402Version === 2 && k.scheme === "exact" && k.network === config.baseNetworkV2
      );
      const solKind = kinds.find(
        (k) => k.x402Version === 2 && k.scheme === "exact" && k.network === config.solanaNetworkV2
      );
      solanaV2Supported = Boolean(solKind);
      if (solKind?.extra?.feePayer) {
        solanaFeePayer = solKind.extra.feePayer;
      }
    } else {
      error = `Facilitator returned HTTP ${res.status}`;
    }
  } catch (err) {
    error = err?.message || String(err);
  }

  const latencyMs = Date.now() - started;
  const healthy = reachable && baseV2Supported && solanaV2Supported;

  return new Response(
    JSON.stringify(
      {
        status: healthy ? "ok" : "degraded",
        service: config.serviceName,
        version: SERVICE_VERSION,
        timestamp: new Date().toISOString(),
        facilitator: {
          url: config.facilitatorUrl,
          reachable,
          http_status: status,
          latency_ms: latencyMs,
          base_v2_supported: baseV2Supported,
          solana_v2_supported: solanaV2Supported,
          solana_fee_payer: solanaFeePayer,
          extensions,
          ...(error ? { error } : {}),
        },
        wallets: {
          [config.baseNetworkV2]: {
            asset: config.baseUsdcAsset,
            payTo: config.basePayTo,
          },
          [config.solanaNetworkV2]: {
            asset: config.solanaUsdcAsset,
            payTo: config.solanaPayTo,
          },
        },
      },
      null,
      2
    ),
    {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }
  );
}

function renderDirectoryHtml(origin, config, solanaFeePayer) {
  const rowsHtml = PAID_ROUTES.map(
    (r) => `
      <tr>
        <td><span class="method ${r.method.toLowerCase()}">${r.method}</span></td>
        <td><code>${r.path}</code></td>
        <td><strong>$${r.priceUsd} USDC</strong><br><small>${r.amountAtomic} atomic</small></td>
        <td>${r.summary}</td>
      </tr>`
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <link rel="shortcut icon" href="/favicon.ico" />
  <title>${config.serviceName}</title>
  <style>
    :root { color-scheme: dark; --bg: #0b1020; --card: #121a30; --border: #233055; --text: #e6ecff; --muted: #9aa7cc; --accent: #5eead4; --blue: #60a5fa; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.55; }
    main { max-width: 980px; margin: 0 auto; padding: 40px 20px 64px; }
    h1 { margin: 0 0 8px; font-size: 2rem; }
    p.lead { color: var(--muted); margin: 0 0 24px; max-width: 78ch; }
    .badges { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 24px; }
    .badge { background: #182342; border: 1px solid var(--border); border-radius: 999px; padding: 4px 12px; font-size: 0.85rem; color: var(--accent); }
    .links { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 28px; }
    .links a { color: var(--blue); text-decoration: none; border: 1px solid var(--border); padding: 8px 14px; border-radius: 8px; background: var(--card); }
    .links a:hover { border-color: var(--accent); }
    section { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 20px; margin-bottom: 20px; }
    h2 { margin: 0 0 12px; font-size: 1.15rem; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; }
    .method { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; }
    .method.post { background: #1e3a5f; color: #93c5fd; }
    .method.get { background: #143d33; color: #6ee7b7; }
    pre { background: #080c18; border: 1px solid var(--border); border-radius: 8px; padding: 14px; overflow-x: auto; font-size: 0.86rem; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #c7d2fe; }
    small { color: var(--muted); }
  </style>
</head>
<body>
  <main>
    <h1>${config.serviceName}</h1>
    <p class="lead">${config.serviceDescription}</p>
    <div class="badges">
      <span class="badge">x402 v2 + v1 Compatible</span>
      <span class="badge">PayAI Facilitator</span>
      <span class="badge">Base USDC (${config.baseNetworkV2})</span>
      <span class="badge">Solana USDC (${config.solanaNetworkV2})</span>
      <span class="badge">Zero-KYC Self-Custody</span>
    </div>
    <div class="links">
      <a href="/.well-known/x402">/.well-known/x402</a>
      <a href="/openapi.json">/openapi.json</a>
      <a href="/health">/health</a>
      <a href="/?format=json">JSON Directory</a>
    </div>
    <section>
      <h2>Pay-Per-Call Endpoints</h2>
      <table>
        <thead>
          <tr><th>Method</th><th>Endpoint</th><th>Price</th><th>Description</th></tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </section>
    <section>
      <h2>Self-Custody Settlement Wallets</h2>
      <p><strong>Facilitator:</strong> <code>${config.facilitatorUrl}</code></p>
      <p><strong>Base Mainnet (<code>${config.baseNetworkV2}</code>, USDC <code>${config.baseUsdcAsset}</code>):</strong><br><code>${config.basePayTo}</code></p>
      <p><strong>Solana Mainnet (<code>${config.solanaNetworkV2}</code>, USDC <code>${config.solanaUsdcAsset}</code>):</strong><br><code>${config.solanaPayTo}</code><br><small>PayAI Fee Payer: <code>${solanaFeePayer}</code></small></p>
    </section>
    <section>
      <h2>Quick Probe (Inspect Live HTTP 402 Challenge)</h2>
      <pre><code>curl -i -X POST "${origin}/api/v1/csv-clean" \\
  -H "Content-Type: application/json" \\
  -d '{"csv":"Name,Amount\\nAlice,\\"$1,234.50\\""}'</code></pre>
      <h2>Autonomous Agent Client (@x402/fetch)</h2>
      <pre><code>import { wrapFetchWithPayment } from "@x402/fetch";
const paidFetch = wrapFetchWithPayment(fetch, signer);
const res = await paidFetch("${origin}/api/v1/page-tables?url=https://example.com");
console.log(await res.json());</code></pre>
    </section>
  </main>
</body>
</html>`;
}

export async function handleDirectory(request, config, fetchImpl = fetch) {
  const origin = getOrigin(request, config);
  const solanaFeePayer = await resolveSolanaFeePayer(config, fetchImpl);
  const url = new URL(request.url);
  const accept = (request.headers.get("accept") || "").toLowerCase();
  const wantsJson = url.searchParams.get("format") === "json" || !accept.includes("text/html");

  if (!wantsJson) {
    return new Response(renderDirectoryHtml(origin, config, solanaFeePayer), {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=60",
      },
    });
  }

  const directory = {
    service: config.serviceName,
    version: SERVICE_VERSION,
    description: config.serviceDescription,
    protocol: "x402",
    x402Version: 2,
    facilitator: config.facilitatorUrl,
    discovery: {
      well_known: `${origin}/.well-known/x402`,
      openapi: `${origin}/openapi.json`,
      health: `${origin}/health`,
    },
    wallets: {
      base: {
        network: config.baseNetworkV2,
        asset: config.baseUsdcAsset,
        payTo: config.basePayTo,
      },
      solana: {
        network: config.solanaNetworkV2,
        asset: config.solanaUsdcAsset,
        payTo: config.solanaPayTo,
        feePayer: solanaFeePayer,
      },
    },
    endpoints: PAID_ROUTES.map((route) => ({
      id: route.id,
      method: route.method,
      url: `${origin}${route.path}`,
      price_usd: route.priceUsd,
      amount_atomic: route.amountAtomic,
      asset: "USDC",
      summary: route.summary,
      tags: route.tags,
    })),
    examples: {
      probe_402_curl: `curl -i -X POST "${origin}/api/v1/csv-clean" -H "Content-Type: application/json" -d '{"csv":"Name,Amount\\nAlice,\\"$1,234.50\\""}'`,
      page_tables_curl: `curl -i "${origin}/api/v1/page-tables?url=https://example.com"`,
      html_to_markdown_curl: `curl -i -X POST "${origin}/api/v1/html-to-markdown" -H "Content-Type: application/json" -d '{"html":"<h1>Hello</h1><p>Email hi@example.com for $9.99</p>"}'`,
      url_meta_curl: `curl -i "${origin}/api/v1/url-meta?url=https://example.com"`,
      json_normalize_curl: `curl -i -X POST "${origin}/api/v1/json-normalize" -H "Content-Type: application/json" -d '{"raw":"[{\\"a\\":{\\"b\\":1}},{\\"a\\":{\\"b\\":1}}]"}'`,
      rss_json_curl: `curl -i "${origin}/api/v1/rss-json?url=https://hnrss.org/frontpage&limit=5"`,
      crypto_primary_curl: `curl -i "${origin}/api/v1/crypto-primary?symbol=BTC"`,
    },
  };

  return new Response(JSON.stringify(directory, null, 2), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
}
