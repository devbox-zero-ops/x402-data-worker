#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { SERVICE_VERSION } from "../src/config.mjs";

export const DEFAULT_MCP_ENDPOINT = "https://x402-data-worker.onrender.com/mcp";
export const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
export const DEFAULT_TIMEOUT_MS = 30000;

export function formatHelpText() {
  return [
    `x402-data-worker-mcp v${SERVICE_VERSION} — Zero-dependency stdio-to-Streamable-HTTP MCP bridge`,
    "",
    "Usage:",
    "  x402-data-worker-mcp [options]",
    "  node bin/mcp-bridge.mjs [options]",
    "",
    "Options:",
    `  -e, --endpoint <url>   Remote MCP Streamable HTTP endpoint (default: ${DEFAULT_MCP_ENDPOINT})`,
    `      --timeout <ms>     Per-request HTTP timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})`,
    "  -v, --version          Print version and exit",
    "  -h, --help             Print this help text and exit",
    "",
    "Environment Variables:",
    `  X402_MCP_URL           Override default remote endpoint (${DEFAULT_MCP_ENDPOINT})`,
    "  X402_PAYMENT_HEADER    Optional x402 payment header value forwarded as PAYMENT-SIGNATURE",
    `  X402_MCP_TIMEOUT_MS    Override per-request HTTP timeout in ms (default: ${DEFAULT_TIMEOUT_MS})`,
    "",
  ].join("\n");
}

export function parseBridgeArgs(argv = [], env = {}) {
  let endpoint = typeof env.X402_MCP_URL === "string" && env.X402_MCP_URL.trim()
    ? env.X402_MCP_URL.trim()
    : DEFAULT_MCP_ENDPOINT;
  const paymentHeader = typeof env.X402_PAYMENT_HEADER === "string" ? env.X402_PAYMENT_HEADER.trim() : "";
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (env.X402_MCP_TIMEOUT_MS !== undefined && String(env.X402_MCP_TIMEOUT_MS).trim() !== "") {
    const parsedEnvTimeout = Number(env.X402_MCP_TIMEOUT_MS);
    if (Number.isFinite(parsedEnvTimeout) && parsedEnvTimeout > 0) {
      timeoutMs = Math.floor(parsedEnvTimeout);
    }
  }

  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "-v" || arg === "--version") {
      version = true;
    } else if (arg === "-e" || arg === "--endpoint") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`Missing URL value for ${arg}.`);
      }
      endpoint = next.trim();
      i += 1;
    } else if (arg.startsWith("--endpoint=")) {
      endpoint = arg.slice("--endpoint=".length).trim();
    } else if (arg === "--timeout") {
      const next = argv[i + 1];
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid positive millisecond value for --timeout: '${next ?? ""}'.`);
      }
      timeoutMs = Math.floor(parsed);
      i += 1;
    } else if (arg.startsWith("--timeout=")) {
      const val = arg.slice("--timeout=".length).trim();
      const parsed = Number(val);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid positive millisecond value for --timeout: '${val}'.`);
      }
      timeoutMs = Math.floor(parsed);
    } else {
      throw new Error(`Unknown argument: '${arg}'. Run with --help for usage.`);
    }
  }

  if (!help && !version) {
    let parsedUrl;
    try {
      parsedUrl = new URL(endpoint);
    } catch {
      throw new Error(`Invalid --endpoint URL: '${endpoint}'. Expected an http:// or https:// URL.`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`Unsupported --endpoint protocol '${parsedUrl.protocol}'. Expected http: or https:.`);
    }
  }

  return {
    endpoint,
    paymentHeader,
    timeoutMs,
    help,
    version,
  };
}

function buildErrorForParsed(parsed, code, message) {
  if (Array.isArray(parsed)) {
    const errors = parsed
      .filter((item) => item && typeof item === "object" && !Array.isArray(item) && item.id !== undefined)
      .map((item) => ({
        jsonrpc: "2.0",
        id: item.id,
        error: { code, message },
      }));
    return errors.length > 0 ? JSON.stringify(errors) : null;
  }

  if (parsed && typeof parsed === "object") {
    if (parsed.id === undefined) {
      return null;
    }
    return JSON.stringify({
      jsonrpc: "2.0",
      id: parsed.id,
      error: { code, message },
    });
  }

  return JSON.stringify({
    jsonrpc: "2.0",
    id: null,
    error: { code, message },
  });
}

export function createBridgeHandler({
  endpoint = DEFAULT_MCP_ENDPOINT,
  paymentHeader = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  protocolVersion = DEFAULT_PROTOCOL_VERSION,
  stderr = process.stderr,
} = {}) {
  let currentProtocolVersion = protocolVersion || DEFAULT_PROTOCOL_VERSION;
  const trimmedPayment = typeof paymentHeader === "string" ? paymentHeader.trim() : "";

  const logError = (msg) => {
    try {
      stderr?.write?.(`[x402-mcp-bridge] ${msg}\n`);
    } catch {
      // ignore stderr write failures
    }
  };

  async function processLine(rawLine) {
    const trimmed = String(rawLine ?? "").replace(/^\uFEFF/, "").trim();
    if (!trimmed) {
      return null;
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      logError(`Invalid JSON on stdin: ${err?.message || String(err)}`);
      return JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: "Parse error: invalid JSON received on stdin.",
        },
      });
    }

    const headers = {
      "content-type": "application/json",
      accept: "application/json",
      "mcp-protocol-version": currentProtocolVersion,
      "user-agent": `x402-data-worker-mcp/${SERVICE_VERSION}`,
    };
    if (trimmedPayment) {
      headers["payment-signature"] = trimmedPayment;
    }

    const controller = new AbortController();
    const timer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs)
        : null;

    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(parsed),
        signal: controller.signal,
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      const errMsg = err?.message || String(err);
      logError(`POST ${endpoint} failed: ${errMsg}`);
      return buildErrorForParsed(parsed, -32603, `MCP bridge network error: ${errMsg}`);
    } finally {
      if (timer) clearTimeout(timer);
    }

    // 202 Accepted / 204 No Content (e.g., notifications/initialized) -> emit nothing on stdout
    if (response.status === 202 || response.status === 204) {
      return null;
    }

    let responseText = "";
    try {
      responseText = await response.text();
    } catch (err) {
      const errMsg = err?.message || String(err);
      logError(`Failed reading response body (HTTP ${response.status}): ${errMsg}`);
      return buildErrorForParsed(parsed, -32603, `MCP bridge read error: ${errMsg}`);
    }

    if (!responseText.trim()) {
      if (response.ok) {
        return null;
      }
      logError(`Upstream returned HTTP ${response.status} with empty body.`);
      return buildErrorForParsed(parsed, -32603, `Upstream MCP endpoint returned HTTP ${response.status}.`);
    }

    let responseJson;
    try {
      responseJson = JSON.parse(responseText);
    } catch {
      logError(`Upstream returned HTTP ${response.status} with non-JSON body.`);
      return buildErrorForParsed(
        parsed,
        -32603,
        `Upstream MCP endpoint returned HTTP ${response.status} with non-JSON body.`
      );
    }

    const isJsonRpcObj =
      responseJson &&
      typeof responseJson === "object" &&
      !Array.isArray(responseJson) &&
      responseJson.jsonrpc === "2.0" &&
      ("result" in responseJson || "error" in responseJson);
    const isJsonRpcBatch = Array.isArray(responseJson);

    if (isJsonRpcObj) {
      if (
        !Array.isArray(parsed) &&
        parsed?.method === "initialize" &&
        typeof responseJson?.result?.protocolVersion === "string" &&
        responseJson.result.protocolVersion.trim()
      ) {
        currentProtocolVersion = responseJson.result.protocolVersion.trim();
      }
      return JSON.stringify(responseJson);
    }

    if (isJsonRpcBatch) {
      return JSON.stringify(responseJson);
    }

    if (!response.ok) {
      logError(`Upstream returned HTTP ${response.status}: ${responseText.slice(0, 200)}`);
      return buildErrorForParsed(parsed, -32603, `Upstream MCP endpoint error (HTTP ${response.status}).`);
    }

    return JSON.stringify(responseJson);
  }

  return {
    processLine,
    getProtocolVersion: () => currentProtocolVersion,
  };
}

export async function processLine(line, options = {}) {
  const handler = createBridgeHandler(options);
  return handler.processLine(line);
}

export async function runBridge({
  input = process.stdin,
  output = process.stdout,
  stderr = process.stderr,
  endpoint = DEFAULT_MCP_ENDPOINT,
  paymentHeader = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const handler = createBridgeHandler({
    endpoint,
    paymentHeader,
    fetchImpl,
    timeoutMs,
    stderr,
  });

  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const out = await handler.processLine(line);
    if (out !== null) {
      output.write(`${out}\n`);
    }
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isMainModule()) {
  let opts;
  try {
    opts = parseBridgeArgs(process.argv.slice(2), process.env);
  } catch (err) {
    process.stderr.write(`[x402-mcp-bridge] ${err?.message || String(err)}\n`);
    process.exit(1);
  }

  if (opts.help) {
    process.stdout.write(`${formatHelpText()}\n`);
    process.exit(0);
  }

  if (opts.version) {
    process.stdout.write(`x402-data-worker-mcp ${SERVICE_VERSION}\n`);
    process.exit(0);
  }

  runBridge({
    endpoint: opts.endpoint,
    paymentHeader: opts.paymentHeader,
    timeoutMs: opts.timeoutMs,
  }).catch((err) => {
    process.stderr.write(`[x402-mcp-bridge] Fatal error: ${err?.message || String(err)}\n`);
    process.exit(1);
  });
}
