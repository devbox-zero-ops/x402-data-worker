import { findPaidRoute, findPaidRouteByPath, resolveConfig } from "./config.mjs";
import { fetchCryptoPrimary } from "./crypto-primary.mjs";
import { cleanCsv } from "./csv-clean.mjs";
import {
  buildOpenApiSpec,
  buildWellKnownX402,
  getOrigin,
  handleDirectory,
  handleHealth,
} from "./discovery.mjs";
import { extractDocument } from "./html-extract.mjs";
import { normalizeJsonPayload } from "./json-normalize.mjs";
import { parseFeed } from "./rss-parse.mjs";
import { safeFetchHtml, SsrfBlockedError } from "./ssrf.mjs";
import { extractUrlMeta } from "./url-meta.mjs";
import { CORS_HEADERS, resolveSolanaFeePayer, withX402Payment } from "./x402.mjs";

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0b1020"/><rect x="4" y="4" width="56" height="56" rx="11" fill="none" stroke="#5eead4" stroke-width="3"/><text x="32" y="40" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="22" font-weight="700" fill="#5eead4">402</text></svg>`;

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

async function readTextBodyLimited(request, maxBytes) {
  const raw = await request.text();
  const byteLen = new TextEncoder().encode(raw).byteLength;
  if (byteLen > maxBytes) {
    const err = new Error(`Request payload (${byteLen} bytes) exceeds max limit of ${maxBytes} bytes.`);
    err.status = 413;
    err.code = "payload_too_large";
    throw err;
  }
  return raw;
}

async function handleCsvClean(request, config) {
  let rawBody;
  try {
    rawBody = await readTextBodyLimited(request, config.maxInputBytes);
  } catch (err) {
    return jsonResponse({ error: err.message, code: err.code || "invalid_body" }, err.status || 400);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let csvText = "";
  let options = {};

  if (contentType.includes("application/json")) {
    let parsed;
    try {
      parsed = JSON.parse(rawBody || "{}");
    } catch {
      return jsonResponse({ error: "Invalid JSON body.", code: "invalid_json" }, 400);
    }
    if (typeof parsed?.csv !== "string" || !parsed.csv.trim()) {
      return jsonResponse(
        { error: "JSON body must contain a non-empty 'csv' string field.", code: "missing_csv" },
        400
      );
    }
    csvText = parsed.csv;
    options = {
      delimiter: parsed.delimiter,
      dedupe: parsed.dedupe,
      trim: parsed.trim,
      normalize_dates: parsed.normalize_dates,
      infer_types: parsed.infer_types,
      normalize_currency: parsed.normalize_currency,
    };
  } else {
    // Accept raw text/csv, text/tab-separated-values, text/plain, or JSON body sent without content-type
    const trimmed = rawBody.trim();
    if (!trimmed) {
      return jsonResponse({ error: "Request body is empty. Supply CSV text or JSON { csv }.", code: "missing_csv" }, 400);
    }
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed?.csv === "string") {
          csvText = parsed.csv;
          options = {
            delimiter: parsed.delimiter,
            dedupe: parsed.dedupe,
            trim: parsed.trim,
            normalize_dates: parsed.normalize_dates,
            infer_types: parsed.infer_types,
            normalize_currency: parsed.normalize_currency,
          };
        } else {
          csvText = rawBody;
        }
      } catch {
        csvText = rawBody;
      }
    } else {
      csvText = rawBody;
      if (contentType.includes("tab-separated-values")) {
        options.delimiter = "\t";
      }
    }
  }

  try {
    const result = cleanCsv(csvText, options);
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      { error: err?.message || "Failed to clean CSV.", code: "csv_clean_error" },
      400
    );
  }
}

async function handlePageTables(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const targetUrl = urlObj.searchParams.get("url");

  if (!targetUrl || !targetUrl.trim()) {
    return jsonResponse(
      { error: "Missing required 'url' query parameter.", code: "missing_url" },
      400
    );
  }

  let fetched;
  try {
    fetched = await safeFetchHtml(targetUrl, {
      fetchImpl,
      timeoutMs: config.fetchTimeoutMs,
      maxBytes: config.maxFetchBytes,
    });
  } catch (err) {
    const status = err instanceof SsrfBlockedError ? err.status : err?.status || 502;
    return jsonResponse(
      { error: err?.message || "Failed to fetch URL.", code: err?.code || "fetch_failed" },
      status
    );
  }

  const doc = extractDocument(fetched.html, {
    baseUrl: fetched.finalUrl,
    includeLinks: true,
    includeTables: true,
  });

  return jsonResponse(
    {
      url: targetUrl,
      final_url: fetched.finalUrl,
      status: fetched.status,
      title: doc.title,
      canonical_url: doc.canonical_url,
      meta_description: doc.meta_description,
      language: doc.language,
      markdown: doc.markdown,
      tables: doc.tables,
      headings: doc.headings,
      links: doc.links,
      json_ld: doc.json_ld,
      stats: {
        bytes_fetched: fetched.bytes,
        redirects: fetched.redirects,
        markdown_chars: doc.stats.markdown_chars,
        word_count: doc.stats.word_count,
        table_count: doc.stats.table_count,
        heading_count: doc.stats.heading_count,
        link_count: doc.stats.link_count,
        json_ld_count: doc.stats.json_ld_count,
      },
    },
    200,
    { "cache-control": "no-store" }
  );
}

async function handleHtmlToMarkdown(request, config, fetchImpl) {
  const started = Date.now();
  let rawBody;
  try {
    rawBody = await readTextBodyLimited(request, config.maxInputBytes);
  } catch (err) {
    return jsonResponse({ error: err.message, code: err.code || "invalid_body" }, err.status || 400);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let html = "";
  let sourceUrl = null;
  let baseUrl = null;
  let includeLinks = true;
  let includeTables = true;

  const tryParseJsonInput = (text) => {
    const parsed = JSON.parse(text || "{}");
    if (typeof parsed?.html === "string") html = parsed.html;
    if (typeof parsed?.url === "string" && parsed.url.trim()) sourceUrl = parsed.url.trim();
    if (typeof parsed?.base_url === "string" && parsed.base_url.trim()) baseUrl = parsed.base_url.trim();
    if (parsed?.include_links === false) includeLinks = false;
    if (parsed?.include_tables === false) includeTables = false;
  };

  if (contentType.includes("application/json")) {
    try {
      tryParseJsonInput(rawBody);
    } catch {
      return jsonResponse({ error: "Invalid JSON body.", code: "invalid_json" }, 400);
    }
  } else {
    const trimmed = rawBody.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        tryParseJsonInput(trimmed);
      } catch {
        html = rawBody;
      }
    } else {
      html = rawBody;
    }
  }

  let fetchedMeta = null;
  if (!html.trim()) {
    if (!sourceUrl) {
      return jsonResponse(
        {
          error: "Provide non-empty 'html' (raw text/html or JSON { html }) or a public 'url'.",
          code: "missing_html_or_url",
        },
        400
      );
    }
    try {
      const fetched = await safeFetchHtml(sourceUrl, {
        fetchImpl,
        timeoutMs: config.fetchTimeoutMs,
        maxBytes: config.maxFetchBytes,
      });
      html = fetched.html;
      baseUrl = baseUrl || fetched.finalUrl;
      fetchedMeta = {
        url: sourceUrl,
        final_url: fetched.finalUrl,
        status: fetched.status,
        bytes_fetched: fetched.bytes,
      };
    } catch (err) {
      const status = err instanceof SsrfBlockedError ? err.status : err?.status || 502;
      return jsonResponse(
        { error: err?.message || "Failed to fetch URL.", code: err?.code || "fetch_failed" },
        status
      );
    }
  }

  const doc = extractDocument(html, {
    baseUrl: baseUrl || sourceUrl || null,
    includeLinks,
    includeTables,
  });

  return jsonResponse(
    {
      ...(fetchedMeta || {}),
      title: doc.title,
      canonical_url: doc.canonical_url,
      meta_description: doc.meta_description,
      markdown: doc.markdown,
      tables: doc.tables,
      headings: doc.headings,
      entities: doc.entities,
      json_ld: doc.json_ld,
      links: doc.links,
      stats: {
        ...doc.stats,
        elapsed_ms: Date.now() - started,
      },
    },
    200,
    { "cache-control": "no-store" }
  );
}

async function handleUrlMeta(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const targetUrl = urlObj.searchParams.get("url");

  if (!targetUrl || !targetUrl.trim()) {
    return jsonResponse(
      { error: "Missing required 'url' query parameter.", code: "missing_url" },
      400
    );
  }

  let fetched;
  try {
    fetched = await safeFetchHtml(targetUrl, {
      fetchImpl,
      timeoutMs: config.fetchTimeoutMs,
      maxBytes: config.maxFetchBytes,
    });
  } catch (err) {
    const status = err instanceof SsrfBlockedError ? err.status : err?.status || 502;
    return jsonResponse(
      { error: err?.message || "Failed to fetch URL.", code: err?.code || "fetch_failed" },
      status
    );
  }

  const meta = extractUrlMeta(fetched.html, {
    url: targetUrl,
    finalUrl: fetched.finalUrl,
    status: fetched.status,
    bytes: fetched.bytes,
    redirects: fetched.redirects,
  });
  return jsonResponse(meta, 200, { "cache-control": "no-store" });
}

async function handleJsonNormalize(request, config) {
  let rawBody;
  try {
    rawBody = await readTextBodyLimited(request, config.maxInputBytes);
  } catch (err) {
    return jsonResponse({ error: err.message, code: err.code || "invalid_body" }, err.status || 400);
  }

  if (!rawBody || !rawBody.trim()) {
    return jsonResponse(
      { error: "Request body is empty. Supply JSON { raw }, JSON { data }, or raw JSON/JSONL text.", code: "missing_input" },
      400
    );
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let inputPayload = rawBody;
  let options = {};

  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && ("raw" in parsed || "data" in parsed)) {
        inputPayload = "raw" in parsed ? parsed.raw : parsed.data;
        options = {
          flatten: parsed.flatten,
          dedupe: parsed.dedupe,
          trim: parsed.trim,
          coerce_numbers: parsed.coerce_numbers,
          separator: parsed.separator,
        };
      } else {
        inputPayload = parsed;
      }
    } catch {
      // Allow messy JSON even with application/json header so agents can send broken JSON directly
      inputPayload = rawBody;
    }
  }

  try {
    const result = normalizeJsonPayload(inputPayload, options);
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      { error: err?.message || "Failed to normalize JSON payload.", code: "json_normalize_error" },
      400
    );
  }
}

async function handleRssJson(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const targetUrl = urlObj.searchParams.get("url");
  const limitParam = urlObj.searchParams.get("limit");

  if (!targetUrl || !targetUrl.trim()) {
    return jsonResponse(
      { error: "Missing required 'url' query parameter.", code: "missing_url" },
      400
    );
  }

  let fetched;
  try {
    fetched = await safeFetchHtml(targetUrl, {
      fetchImpl,
      timeoutMs: config.fetchTimeoutMs,
      maxBytes: config.maxFetchBytes,
      allowFeeds: true,
      accept: "application/rss+xml,application/atom+xml,application/feed+json,application/xml,text/xml,application/json,text/plain;q=0.8,*/*;q=0.1",
    });
  } catch (err) {
    const status = err instanceof SsrfBlockedError ? err.status : err?.status || 502;
    return jsonResponse(
      { error: err?.message || "Failed to fetch feed URL.", code: err?.code || "fetch_failed" },
      status
    );
  }

  try {
    const parsed = parseFeed(fetched.html, {
      url: targetUrl,
      finalUrl: fetched.finalUrl,
      limit: limitParam ? Number(limitParam) : 25,
    });
    return jsonResponse(
      {
        ...parsed,
        stats: {
          bytes_fetched: fetched.bytes,
          redirects: fetched.redirects,
          http_status: fetched.status,
        },
      },
      200,
      { "cache-control": "no-store" }
    );
  } catch (err) {
    return jsonResponse(
      { error: err?.message || "Failed to parse feed document.", code: "invalid_feed" },
      422
    );
  }
}

async function handleCryptoPrimary(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const symbol = urlObj.searchParams.get("symbol");

  if (!symbol || !symbol.trim()) {
    return jsonResponse(
      { error: "Missing required 'symbol' query parameter (e.g. ?symbol=BTC).", code: "missing_symbol" },
      400
    );
  }

  try {
    const snapshot = await fetchCryptoPrimary(symbol, {
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 6500),
    });
    return jsonResponse(snapshot, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch crypto spot consensus.",
        code: err?.code || "crypto_fetch_failed",
        ...(err?.venue_errors ? { venue_errors: err.venue_errors } : {}),
      },
      err?.status || 502
    );
  }
}

export function createWorker({ fetchImpl } = {}) {
  return {
    async fetch(request, env = {}, _ctx) {
      const activeFetch = fetchImpl || globalThis.fetch;
      const config = resolveConfig(env);
      const method = request.method.toUpperCase();

      if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const url = new URL(request.url);
      const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
      const origin = getOrigin(request, config);

      // Free Discovery Endpoints
      if (method === "GET" && pathname === "/") {
        return handleDirectory(request, config, activeFetch);
      }

      if (method === "GET" && (pathname === "/favicon.ico" || pathname === "/icon.svg")) {
        return new Response(FAVICON_SVG, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "image/svg+xml; charset=utf-8",
            "cache-control": "public, max-age=86400",
          },
        });
      }

      if (method === "GET" && pathname === "/health") {
        return handleHealth(config, activeFetch);
      }

      if (method === "GET" && (pathname === "/.well-known/x402" || pathname === "/.well-known/x402.json")) {
        const feePayer = await resolveSolanaFeePayer(config, activeFetch);
        return jsonResponse(buildWellKnownX402(origin, config, feePayer), 200, {
          "cache-control": "public, max-age=60",
        });
      }

      if (method === "GET" && pathname === "/openapi.json") {
        const feePayer = await resolveSolanaFeePayer(config, activeFetch);
        return jsonResponse(buildOpenApiSpec(origin, config, feePayer), 200, {
          "cache-control": "public, max-age=60",
        });
      }

      // Paid x402 Endpoints
      const paidRoute = findPaidRoute(method, pathname);
      if (paidRoute) {
        const resourceUrl = `${origin}${paidRoute.path}`;
        return withX402Payment({
          request,
          route: paidRoute,
          resourceUrl,
          config,
          fetchImpl: activeFetch,
          handler: async () => {
            if (paidRoute.id === "csv-clean") {
              return handleCsvClean(request, config);
            }
            if (paidRoute.id === "page-tables") {
              return handlePageTables(request, config, activeFetch);
            }
            if (paidRoute.id === "html-to-markdown") {
              return handleHtmlToMarkdown(request, config, activeFetch);
            }
            if (paidRoute.id === "url-meta") {
              return handleUrlMeta(request, config, activeFetch);
            }
            if (paidRoute.id === "json-normalize") {
              return handleJsonNormalize(request, config);
            }
            if (paidRoute.id === "rss-json") {
              return handleRssJson(request, config, activeFetch);
            }
            if (paidRoute.id === "crypto-primary") {
              return handleCryptoPrimary(request, config, activeFetch);
            }
            return jsonResponse({ error: "Route handler missing." }, 500);
          },
        });
      }

      // Helpful 405 when method mismatches a known paid route
      const pathMatches = findPaidRouteByPath(pathname);
      if (pathMatches.length > 0) {
        const allowed = [...new Set(pathMatches.map((r) => r.method)), "OPTIONS"];
        return jsonResponse(
          {
            error: `Method ${method} not allowed on ${pathname}.`,
            allowed_methods: allowed,
            hint: `Use ${pathMatches[0].method} ${origin}${pathname} to inspect the x402 HTTP 402 payment challenge or submit a paid request.`,
          },
          405,
          { allow: allowed.join(", ") }
        );
      }

      return jsonResponse(
        {
          error: "Not found.",
          available_endpoints: [
            "GET /",
            "GET /health",
            "GET /favicon.ico",
            "GET /.well-known/x402",
            "GET /openapi.json",
            "POST /api/v1/csv-clean",
            "GET /api/v1/page-tables?url=...",
            "POST /api/v1/html-to-markdown",
            "GET /api/v1/url-meta?url=...",
            "POST /api/v1/json-normalize",
            "GET /api/v1/rss-json?url=...&limit=25",
            "GET /api/v1/crypto-primary?symbol=BTC",
          ],
        },
        404
      );
    },
  };
}

export default createWorker();
