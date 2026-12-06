import { findPaidRoute, findPaidRouteByPath, resolveConfig } from "./config.mjs";
import { fetchCryptoOhlcv } from "./crypto-ohlcv.mjs";
import { fetchCryptoOrderbook } from "./crypto-orderbook.mjs";
import { fetchCryptoPrimary } from "./crypto-primary.mjs";
import { cleanCsv } from "./csv-clean.mjs";
import { fetchDefiYields } from "./defi-yields.mjs";
import {
  buildOpenApiSpec,
  buildWellKnownX402,
  getOrigin,
  handleAgentCard,
  handleAgentsTxt,
  handleDirectory,
  handleHealth,
  handleLlmsTxt,
  handleRobotsTxt,
} from "./discovery.mjs";
import { fetchDomainIntel } from "./domain-intel.mjs";
import { fetchEvmWallet } from "./evm-wallet.mjs";
import { FAVICON_ICO_BYTES, FAVICON_SVG } from "./favicon.mjs";
import { LOGO_PNG_BYTES } from "./logo.mjs";
import { fetchGitHubRepo } from "./github-repo.mjs";
import { extractDocument, extractPromptScanText } from "./html-extract.mjs";
import { normalizeJsonPayload } from "./json-normalize.mjs";
import { DEFAULT_PROTOCOL_VERSION, handleMcpGet, handleMcpPost, handleWellKnownMcp } from "./mcp.mjs";
import { fetchPackageAudit } from "./package-audit.mjs";
import { scanPromptGuard, summarizePromptGuard } from "./prompt-guard.mjs";
import { parseFeed } from "./rss-parse.mjs";
import { auditSite } from "./site-audit.mjs";
import { fetchSolanaWallet } from "./solana-wallet.mjs";
import { safeFetchHtml, SsrfBlockedError } from "./ssrf.mjs";
import { createTelemetry, sanitizeMcpMethod } from "./telemetry.mjs";
import { fetchTokenSafety } from "./token-safety.mjs";
import { extractUrlMeta } from "./url-meta.mjs";
import { probeX402Endpoint } from "./x402-probe.mjs";
import { CORS_HEADERS, resolveSolanaFeePayer, withX402Payment } from "./x402.mjs";
import { fetchYouTubeTranscript } from "./youtube-transcript.mjs";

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
  const promptInjectionCheck = summarizePromptGuard(extractPromptScanText(fetched.html));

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
      prompt_injection_check: promptInjectionCheck,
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
  const promptInjectionCheck = summarizePromptGuard(extractPromptScanText(html));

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
      prompt_injection_check: promptInjectionCheck,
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

async function handleCryptoOhlcv(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const symbol = urlObj.searchParams.get("symbol");
  const intervalParam = urlObj.searchParams.get("interval");
  const limitParam = urlObj.searchParams.get("limit");

  if (!symbol || !symbol.trim()) {
    return jsonResponse(
      { error: "Missing required 'symbol' query parameter (e.g. ?symbol=BTC&interval=1h&limit=24).", code: "missing_symbol" },
      400
    );
  }

  try {
    const result = await fetchCryptoOhlcv(symbol, {
      interval: intervalParam !== null && intervalParam !== "" ? intervalParam : "1h",
      limit: limitParam !== null && limitParam !== "" ? limitParam : 24,
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 6500),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch crypto OHLCV klines.",
        code: err?.code || "crypto_ohlcv_failed",
        ...(err?.venue_errors ? { venue_errors: err.venue_errors } : {}),
      },
      err?.status || 502
    );
  }
}

async function handleCryptoOrderbook(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const symbol = urlObj.searchParams.get("symbol");
  const depthParam = urlObj.searchParams.get("depth");
  const orderUsdParam = urlObj.searchParams.get("order_usd");

  if (!symbol || !symbol.trim()) {
    return jsonResponse(
      { error: "Missing required 'symbol' query parameter (e.g. ?symbol=BTC&depth=20&order_usd=10000).", code: "missing_symbol" },
      400
    );
  }

  try {
    const result = await fetchCryptoOrderbook(symbol, {
      depth: depthParam !== null && depthParam !== "" ? depthParam : 20,
      orderUsd: orderUsdParam !== null && orderUsdParam !== "" ? orderUsdParam : 10000,
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 6500),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch crypto L2 order book.",
        code: err?.code || "crypto_orderbook_failed",
        ...(err?.venue_errors ? { venue_errors: err.venue_errors } : {}),
      },
      err?.status || 502
    );
  }
}

async function handleDefiYields(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const chain = urlObj.searchParams.get("chain");
  const symbol = urlObj.searchParams.get("symbol");
  const stablecoinOnly = urlObj.searchParams.get("stablecoin_only");
  const minTvlParam = urlObj.searchParams.get("min_tvl");
  const limitParam = urlObj.searchParams.get("limit");

  try {
    const result = await fetchDefiYields({
      chain,
      symbol,
      stablecoinOnly,
      minTvl: minTvlParam !== null && minTvlParam !== "" ? minTvlParam : 1000000,
      limit: limitParam !== null && limitParam !== "" ? limitParam : 20,
      fetchImpl,
      timeoutMs: Math.max(config.fetchTimeoutMs, 15000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch DeFi yield pools.",
        code: err?.code || "defi_yields_failed",
      },
      err?.status || 502
    );
  }
}

async function handlePromptGuard(request, config) {
  let rawBody;
  try {
    rawBody = await readTextBodyLimited(request, config.maxInputBytes);
  } catch (err) {
    return jsonResponse({ error: err.message, code: err.code || "invalid_body" }, err.status || 400);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let text = "";
  let sanitize = true;

  if (contentType.includes("application/json")) {
    let parsed;
    try {
      parsed = JSON.parse(rawBody || "{}");
    } catch {
      return jsonResponse({ error: "Invalid JSON body.", code: "invalid_json" }, 400);
    }
    if (typeof parsed?.text !== "string" || parsed.text.length === 0 || /^[ \t\r\n]+$/.test(parsed.text)) {
      return jsonResponse(
        { error: "JSON body must contain a non-empty 'text' string field.", code: "missing_text" },
        400
      );
    }
    if (parsed.sanitize !== undefined && typeof parsed.sanitize !== "boolean") {
      return jsonResponse(
        { error: "Optional 'sanitize' field must be a boolean.", code: "invalid_sanitize" },
        400
      );
    }
    text = parsed.text;
    if (parsed.sanitize === false) sanitize = false;
  } else {
    if (rawBody.length === 0 || /^[ \t\r\n]+$/.test(rawBody)) {
      return jsonResponse(
        { error: "Request body is empty. Supply raw text/plain or JSON { text, sanitize?: true }.", code: "missing_text" },
        400
      );
    }
    const trimmed = rawBody.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed?.text === "string" && parsed.text.length > 0) {
          text = parsed.text;
          if (parsed.sanitize === false) sanitize = false;
        } else {
          text = rawBody;
        }
      } catch {
        text = rawBody;
      }
    } else {
      text = rawBody;
    }
  }

  const result = scanPromptGuard(text, { sanitize });
  return jsonResponse(result, 200, { "cache-control": "no-store" });
}

async function handleSiteAudit(request, config, fetchImpl) {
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

  const report = auditSite(fetched.html, {
    url: targetUrl,
    finalUrl: fetched.finalUrl,
    status: fetched.status,
    bytes: fetched.bytes,
    redirects: fetched.redirects,
    headers: fetched.headers,
  });

  return jsonResponse(report, 200, { "cache-control": "no-store" });
}

async function handleEvmWallet(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const address = urlObj.searchParams.get("address");
  const chain = urlObj.searchParams.get("chain");

  try {
    const result = await fetchEvmWallet(address, {
      chain: chain !== null && chain !== "" ? chain : "base",
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 8000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch EVM wallet balances.",
        code: err?.code || "evm_wallet_failed",
        ...(err?.rpc_errors ? { rpc_errors: err.rpc_errors } : {}),
      },
      err?.status || 502
    );
  }
}

async function handleSolanaWallet(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const address = urlObj.searchParams.get("address");

  try {
    const result = await fetchSolanaWallet(address, {
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 8000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch Solana wallet balances.",
        code: err?.code || "solana_wallet_failed",
        ...(err?.rpc_errors ? { rpc_errors: err.rpc_errors } : {}),
      },
      err?.status || 502
    );
  }
}

async function handleYouTubeTranscript(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const targetUrl = urlObj.searchParams.get("url");
  const videoId = urlObj.searchParams.get("video_id");
  const lang = urlObj.searchParams.get("lang");

  try {
    const result = await fetchYouTubeTranscript({
      url: targetUrl,
      videoId,
      lang: lang !== null && lang !== "" ? lang : "en",
      fetchImpl,
      timeoutMs: config.fetchTimeoutMs,
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to extract YouTube transcript.",
        code: err?.code || "youtube_transcript_failed",
      },
      err?.status || 502
    );
  }
}

async function handleDomainIntel(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const domain = urlObj.searchParams.get("domain");

  try {
    const result = await fetchDomainIntel(domain, {
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 8000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch domain intelligence.",
        code: err?.code || "domain_intel_failed",
      },
      err?.status || 502
    );
  }
}

async function handleGitHubRepo(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const repo = urlObj.searchParams.get("repo");

  try {
    const result = await fetchGitHubRepo(repo, {
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 8000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch GitHub repository analytics.",
        code: err?.code || "github_repo_failed",
      },
      err?.status || 502
    );
  }
}

async function handleTokenSafety(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const address = urlObj.searchParams.get("address");
  const chain = urlObj.searchParams.get("chain");

  try {
    const result = await fetchTokenSafety(address, {
      chain: chain !== null && chain !== "" ? chain : "base",
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 8000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to fetch token safety analysis.",
        code: err?.code || "token_safety_failed",
      },
      err?.status || 502
    );
  }
}

async function handlePackageAudit(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const name = urlObj.searchParams.get("name");
  const ecosystem = urlObj.searchParams.get("ecosystem");
  const version = urlObj.searchParams.get("version");

  try {
    const result = await fetchPackageAudit(name, {
      ecosystem: ecosystem !== null && ecosystem !== "" ? ecosystem : "npm",
      version,
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 8000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    return jsonResponse(
      {
        error: err?.message || "Failed to audit package.",
        code: err?.code || "package_audit_failed",
      },
      err?.status || 502
    );
  }
}

async function handleX402Probe(request, config, fetchImpl) {
  const urlObj = new URL(request.url);
  const targetUrl = urlObj.searchParams.get("url");
  const method = urlObj.searchParams.get("method");

  try {
    const result = await probeX402Endpoint(targetUrl, {
      method: method !== null && method !== "" ? method : "GET",
      fetchImpl,
      timeoutMs: Math.min(config.fetchTimeoutMs, 8000),
    });
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (err) {
    const status = err instanceof SsrfBlockedError ? err.status : err?.status || 502;
    return jsonResponse(
      {
        error: err?.message || "Failed to probe x402 endpoint.",
        code: err?.code || "x402_probe_failed",
      },
      status
    );
  }
}

function executePaidRoute(paidRoute, request, { origin, config, activeFetch, onPaymentEvent = null }) {
  const resourceUrl = `${origin}${paidRoute.path}`;
  return withX402Payment({
    request,
    route: paidRoute,
    resourceUrl,
    config,
    fetchImpl: activeFetch,
    onPaymentEvent,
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
      if (paidRoute.id === "crypto-ohlcv") {
        return handleCryptoOhlcv(request, config, activeFetch);
      }
      if (paidRoute.id === "crypto-orderbook") {
        return handleCryptoOrderbook(request, config, activeFetch);
      }
      if (paidRoute.id === "defi-yields") {
        return handleDefiYields(request, config, activeFetch);
      }
      if (paidRoute.id === "prompt-guard") {
        return handlePromptGuard(request, config);
      }
      if (paidRoute.id === "site-audit") {
        return handleSiteAudit(request, config, activeFetch);
      }
      if (paidRoute.id === "evm-wallet") {
        return handleEvmWallet(request, config, activeFetch);
      }
      if (paidRoute.id === "solana-wallet") {
        return handleSolanaWallet(request, config, activeFetch);
      }
      if (paidRoute.id === "youtube-transcript") {
        return handleYouTubeTranscript(request, config, activeFetch);
      }
      if (paidRoute.id === "domain-intel") {
        return handleDomainIntel(request, config, activeFetch);
      }
      if (paidRoute.id === "github-repo") {
        return handleGitHubRepo(request, config, activeFetch);
      }
      if (paidRoute.id === "token-safety") {
        return handleTokenSafety(request, config, activeFetch);
      }
      if (paidRoute.id === "package-audit") {
        return handlePackageAudit(request, config, activeFetch);
      }
      if (paidRoute.id === "x402-probe") {
        return handleX402Probe(request, config, activeFetch);
      }
      return jsonResponse({ error: "Route handler missing." }, 500);
    },
  });
}

export function createWorker({ fetchImpl, telemetry } = {}) {
  const stats = telemetry || createTelemetry();

  async function dispatch(request, { activeFetch, config, method, pathname, origin, mcpMeta, paymentMeta }) {
    const onPaymentEvent = (evt) => {
      stats.recordPaymentEvent(evt);
      if (evt?.stage) {
        paymentMeta.lastStage = evt.stage;
      }
    };

    // Free Discovery Endpoints
    if ((method === "GET" || method === "HEAD") && pathname === "/") {
      const res = await handleDirectory(request, config, activeFetch);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/favicon.ico") {
      return new Response(method === "HEAD" ? null : FAVICON_ICO_BYTES, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "image/x-icon",
          "content-length": String(FAVICON_ICO_BYTES.byteLength),
          "cache-control": "public, max-age=86400",
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && (pathname === "/icon.svg" || pathname === "/favicon.svg")) {
      return new Response(method === "HEAD" ? null : FAVICON_SVG, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "image/svg+xml; charset=utf-8",
          "content-length": String(new TextEncoder().encode(FAVICON_SVG).byteLength),
          "cache-control": "public, max-age=86400",
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/logo.png") {
      return new Response(method === "HEAD" ? null : LOGO_PNG_BYTES, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "image/png",
          "content-length": String(LOGO_PNG_BYTES.byteLength),
          "cache-control": "public, max-age=86400",
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/health") {
      const res = await handleHealth(config, activeFetch, stats);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if ((method === "GET" || method === "HEAD") && (pathname === "/.well-known/x402" || pathname === "/.well-known/x402.json")) {
      const feePayer = await resolveSolanaFeePayer(config, activeFetch);
      const res = jsonResponse(buildWellKnownX402(origin, config, feePayer), 200, {
        "cache-control": "public, max-age=60",
      });
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/.well-known/mcp.json") {
      const res = handleWellKnownMcp(request, config);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if (
      (method === "GET" || method === "HEAD") &&
      (pathname === "/.well-known/agent-card.json" || pathname === "/.well-known/agent.json")
    ) {
      const res = handleAgentCard(request, config);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/agents.txt") {
      const res = handleAgentsTxt(request, config);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/openapi.json") {
      const feePayer = await resolveSolanaFeePayer(config, activeFetch);
      const res = jsonResponse(buildOpenApiSpec(origin, config, feePayer), 200, {
        "cache-control": "public, max-age=60",
      });
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/llms.txt") {
      const res = await handleLlmsTxt(request, config, activeFetch);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/robots.txt") {
      const res = handleRobotsTxt(request, config);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    // Native Streamable HTTP MCP Server Endpoint
    if (pathname === "/mcp") {
      if (method === "GET" || method === "HEAD") {
        const res = handleMcpGet(request, config);
        return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
      if (method === "DELETE") {
        return new Response(null, {
          status: 204,
          headers: {
            ...CORS_HEADERS,
            "mcp-protocol-version": DEFAULT_PROTOCOL_VERSION,
          },
        });
      }
      if (method === "POST") {
        return handleMcpPost(request, {
          origin,
          config,
          fetchImpl: activeFetch,
          onMcpMethod: (rpcMethod) => {
            mcpMeta.methods.push(rpcMethod);
          },
          executePaidRoute: async (route, syntheticReq) => {
            const res = await executePaidRoute(route, syntheticReq, {
              origin,
              config,
              activeFetch,
              onPaymentEvent,
            });
            if (res.status === 402) mcpMeta.challenged = true;
            if (
              res.status >= 200 &&
              res.status < 300 &&
              (res.headers.get("payment-response") || res.headers.get("x-payment-response"))
            ) {
              mcpMeta.settled = true;
            }
            return res;
          },
        });
      }
      return jsonResponse(
        {
          error: `Method ${method} not allowed on /mcp.`,
          allowed_methods: ["GET", "HEAD", "POST", "DELETE", "OPTIONS"],
          hint: `Use POST ${origin}/mcp for MCP Streamable HTTP JSON-RPC 2.0, DELETE ${origin}/mcp to close a stateless session, or GET ${origin}/mcp for server info.`,
        },
        405,
        { allow: "GET, HEAD, POST, DELETE, OPTIONS" }
      );
    }

    // Paid x402 Endpoints
    const paidRoute = findPaidRoute(method, pathname);
    if (paidRoute) {
      return executePaidRoute(paidRoute, request, {
        origin,
        config,
        activeFetch,
        onPaymentEvent,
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
          "GET /icon.svg",
          "GET /logo.png",
          "GET /.well-known/x402",
          "GET /.well-known/mcp.json",
          "GET /.well-known/agent-card.json",
          "GET /.well-known/agent.json",
          "GET /openapi.json",
          "GET /llms.txt",
          "GET /agents.txt",
          "GET /robots.txt",
          "GET /mcp",
          "POST /mcp",
          "DELETE /mcp",
          "POST /api/v1/csv-clean",
          "GET /api/v1/page-tables?url=...",
          "POST /api/v1/html-to-markdown",
          "GET /api/v1/url-meta?url=...",
          "POST /api/v1/json-normalize",
          "GET /api/v1/rss-json?url=...&limit=25",
          "GET /api/v1/crypto-primary?symbol=BTC",
          "GET /api/v1/crypto-ohlcv?symbol=BTC&interval=1h&limit=24",
          "GET /api/v1/crypto-orderbook?symbol=BTC&depth=20&order_usd=10000",
          "GET /api/v1/defi-yields?chain=Base&symbol=USDC&stablecoin_only=true&limit=20",
          "POST /api/v1/prompt-guard",
          "GET /api/v1/site-audit?url=...",
          "GET /api/v1/evm-wallet?address=0x...&chain=base",
          "GET /api/v1/solana-wallet?address=...",
          "GET /api/v1/youtube-transcript?url=...&lang=en",
          "GET /api/v1/domain-intel?domain=cloudflare.com",
          "GET /api/v1/github-repo?repo=coinbase/x402",
          "GET /api/v1/token-safety?address=0x...&chain=base",
          "GET /api/v1/package-audit?name=lodash&ecosystem=npm",
          "GET /api/v1/x402-probe?url=...",
        ],
      },
      404
    );
  }

  return {
    telemetry: stats,
    async fetch(request, env = {}, _ctx) {
      const startedAt = Date.now();
      const activeFetch = fetchImpl || globalThis.fetch;
      const config = resolveConfig(env);
      const method = request.method.toUpperCase();

      if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const url = new URL(request.url);
      const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
      const origin = getOrigin(request, config);
      const mcpMeta = { settled: false, challenged: false, methods: [] };
      const paymentMeta = { lastStage: null };

      const response = await dispatch(request, {
        activeFetch,
        config,
        method,
        pathname,
        origin,
        mcpMeta,
        paymentMeta,
      });

      const isKeepAlive =
        pathname === "/health" ||
        url.searchParams.has("keepalive") ||
        request.headers.get("x-keepalive") === "1";
      const hasPaymentReceipt = Boolean(
        response.headers.get("payment-response") || response.headers.get("x-payment-response")
      );

      stats.recordRequest({
        method,
        path: pathname,
        status: response.status,
        paid: hasPaymentReceipt || mcpMeta.settled,
        challenged: response.status === 402 || mcpMeta.challenged,
        isMcp: pathname === "/mcp",
        isKeepAlive,
        latencyMs: Date.now() - startedAt,
        mcpMethods: mcpMeta.methods,
      });

      if (typeof _ctx?.onRequestMeta === "function") {
        const cleanMethods = mcpMeta.methods
          .map((m) => sanitizeMcpMethod(m))
          .filter(Boolean);
        const mcpMethodSummary =
          cleanMethods.length === 0
            ? null
            : cleanMethods.length === 1
              ? cleanMethods[0]
              : `batch:${cleanMethods.slice(0, 5).join(",")}`;
        _ctx.onRequestMeta({
          mcp_method: mcpMethodSummary,
          payment_stage: paymentMeta.lastStage,
        });
      }

      return response;
    },
  };
}

export default createWorker();
