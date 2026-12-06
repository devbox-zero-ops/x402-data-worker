# x402 Data & Web Extraction API (`x402-data-worker`)

[![mcptry](https://mcptry.com/badge/io.github.devbox-zero-ops/x402-data-worker)](https://mcptry.com/servers/io.github.devbox-zero-ops/x402-data-worker) *(mcptry Security A verified)*

[![x402 Data & Web Extraction API MCP connector](https://glama.ai/mcp/connectors/io.github.devbox-zero-ops/x402-data-worker/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.devbox-zero-ops/x402-data-worker)

Zero-KYC, zero-dependency, 24/7 **x402 pay-per-call** API + full **Streamable HTTP & stdio-bridge MCP Server** + **Google A2A Agent Card** (`v1.7.2`, 20 paid USDC tools + 3 free MCP Resources + 3 workflow Prompts + free `GET/HEAD /.well-known/agent-card.json` / `/.well-known/agent.json`, `GET/HEAD /agents.txt`, `GET/HEAD /llms.txt`, `GET/HEAD /robots.txt`, `GET/HEAD /.well-known/mcp.json`, `GET/HEAD /logo.png`, & `GET/HEAD/POST/DELETE /mcp`, 29 OpenAPI paths) for deterministic CSV/JSON cleaning, SSRF-safe HTML table/metadata/SEO/security site audits, prompt-injection & leaked-secret scanning, HTML-to-Markdown conversion, RSS/Atom-to-JSON normalization, multi-venue crypto spot/OHLCV/L2 orderbook analytics, DeFiLlama yield rankings, multi-chain EVM & Solana wallet balances, multi-chain token safety (DexScreener + GoPlus/RugCheck), npm/PyPI OSV supply-chain package audits, live x402 endpoint compliance probing, YouTube transcripts, DNS/SPF/DMARC domain intel, and GitHub repo analytics. Settled directly in **Base USDC (`eip155:8453`)** and **Solana USDC (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`)** via **`https://facilitator.payai.network`**.

Live Production Origin: **`https://x402-data-worker.onrender.com`** · Indexed on **`x402scan.com`** & **`402directory.com`**.

Compatible with **Cloudflare Workers**, **Vercel Edge Functions**, **Docker**, and **Node.js 20+** (`npm start` or `npx` stdio MCP bridge).

## Self-Custody Settlement Configuration

- **Facilitator:** `https://facilitator.payai.network`
- **Base Mainnet (`eip155:8453`, USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`):** `0xe4c8739bCC488bD98978CE976511735e0499d432`
- **Solana Mainnet (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`):** `89XqpaJDKajhYFs4Vmex853yxoEU7HqwnMAPtTDpgZgG`
- **PayAI Solana Fee Payer:** `CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww` (auto-refreshed & cached from `/supported`)

## Endpoints

### Free Discovery (`HTTP 200`)
| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | JSON & HTML API directory, pricing table, wallet info, and client snippets |
| `GET` | `/health` | Live service health, PayAI Facilitator `/supported` check, and zero-PII per-instance traffic telemetry |
| `GET` | `/.well-known/x402` | Standard machine-readable x402 Bazaar / `x402scan.com` discovery manifest |
| `GET` | `/.well-known/mcp.json` | Standard machine-readable MCP server discovery manifest (`streamable-http`, x402 auth, 20 tools) |
| `GET / HEAD` | `/.well-known/agent-card.json` | Google A2A Agent Card (v1.0 `supportedInterfaces` + v0.3.0 `protocolVersion: "0.3.0"`, also served at `/.well-known/agent.json`) with capabilities, MCP/OpenAPI/x402 interfaces, and all 20 x402 paid skills |
| `GET / HEAD` | `/agents.txt` | Concise plain-text autonomous agent crawler index linking OpenAPI, MCP, A2A Agent Card, x402 manifest, `/llms.txt`, `/health`, and payment summary |
| `GET / HEAD` | `/favicon.ico` | Binary 16x16 32-bit RGBA ICO (`image/x-icon`; vector SVG remains at `/icon.svg`) |
| `GET / HEAD` | `/logo.png` | Crisp 256x256 RGBA PNG brand logo (`image/png`, matches `assets/logo-256.png`) |
| `GET` | `/openapi.json` | OpenAPI 3.1.0 schema with `info["x-guidance"]`, `x-agentcash-guidance`, `@agentcash/discovery` v1 `x-payment-info` (`price.mode: "fixed"`, `protocols: [{ x402: {} }]`), `security: []` (zero API keys), and JSON schemas (29/29 paths) |
| `GET` | `/llms.txt` | Standard `llmstxt.org` concise plain-text AI-agent catalog with pricing, schemas, and `curl` examples |
| `GET / HEAD` | `/robots.txt` | Crawler policy allowing all bots (`User-agent: * / Allow: /`) with machine-readable discovery links |
| `GET` | `/mcp` | Streamable HTTP MCP server info, 20 tools + 3 resources + 3 prompts summary, and `claude_desktop_config` snippet (returns `405` on SSE-only `Accept: text/event-stream`) |
| `POST` | `/mcp` | Native Streamable HTTP MCP JSON-RPC 2.0 server (`initialize`, `ping`, `tools/list`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get` free; `tools/call` settles via x402 USDC) |
| `DELETE` | `/mcp` | Stateless MCP Streamable HTTP session termination (`204 No Content`) |

### Paid Pay-Per-Call (`HTTP 402` when unpaid)
| Method | Path | Price | Atomic USDC | Capabilities |
| --- | --- | --- | --- | --- |
| `POST` | `/api/v1/csv-clean` | `$0.01` | `10000` | Strips BOM, detects delimiter, repairs broken quotes, trims whitespace, normalizes dates (`YYYY-MM-DD`) & currency (`$1,234.50 -> 1234.5`), deduplicates rows, infers column schema |
| `GET` | `/api/v1/page-tables?url=...` | `$0.01` | `10000` | SSRF-safe public URL fetch, boilerplate-stripped LLM Markdown, all HTML `<table>` elements (with `colspan`/`rowspan`) as row objects, headings, canonical URL, meta description, JSON-LD, outbound links, and `prompt_injection_check` |
| `POST` | `/api/v1/html-to-markdown` | `$0.005` | `5000` | Deterministic HTML (or public URL) to structured Markdown + extracted emails, prices, dates, JSON-LD, headings, links, tables, and `prompt_injection_check` |
| `GET` | `/api/v1/url-meta?url=...` | `$0.003` | `3000` | Fast SSRF-safe URL unfurler: title, description, canonical, favicon, OpenGraph (`og:*`), Twitter Cards, RSS/Atom feed discovery, JSON-LD, and headings preview |
| `POST` | `/api/v1/json-normalize` | `$0.005` | `5000` | Repairs Markdown-fenced JSON, comments, trailing commas, and JSONL/NDJSON; flattens nested objects, coerces numbers/USD, deduplicates rows, infers schema, and emits CSV |
| `GET` | `/api/v1/rss-json?url=...&limit=25` | `$0.003` | `3000` | SSRF-safe RSS 2.0, Atom 1.0, and JSON Feed parser with CDATA unwrap, ISO-8601 date normalization, and clean plain-text summaries |
| `GET` | `/api/v1/crypto-primary?symbol=BTC` | `$0.002` | `2000` | Parallel multi-venue spot price consensus across Coinbase Exchange, Kraken, and Binance Vision with median/mean USD, cross-venue spread (bps), bid/ask spread, and 24h volume |
| `GET` | `/api/v1/crypto-ohlcv?symbol=BTC&interval=1h&limit=24` | `$0.002` | `2000` | Keyless OHLCV klines from Binance Vision (Coinbase Exchange fallback) plus deterministic `sma_7`, `sma_20`, `rsi_14`, `atr_14`, period return %, realized volatility %, high/low range, and trend |
| `GET` | `/api/v1/crypto-orderbook?symbol=BTC&depth=20&order_usd=10000` | `$0.002` | `2000` | Keyless L2 order book from Binance Vision (Coinbase Exchange fallback) with spread (bps), USD depth, imbalance ratio, and exact buy/sell market-order slippage simulation |
| `GET` | `/api/v1/defi-yields?chain=Base&symbol=USDC&stablecoin_only=true&limit=20` | `$0.003` | `3000` | 60s-cached DeFiLlama yield pool rankings filtered by chain, symbol, stablecoin flag, and minimum TVL, sorted by APY descending |
| `POST` | `/api/v1/prompt-guard` | `$0.002` | `2000` | Deterministic prompt-injection, role/delimiter hijack, invisible Unicode (`\u200B`/`U+E0000`), covert exfiltration, and leaked secret scanner with risk score and `sanitized_text` |
| `GET` | `/api/v1/site-audit?url=...` | `$0.005` | `5000` | SSRF-safe website SEO score (0-100), HTTP security headers score (HSTS, CSP, XFO, XCTO, Referrer-Policy), 15-tech stack fingerprinter, and built-in `prompt_injection_check` |
| `GET` | `/api/v1/evm-wallet?address=0x...&chain=base` | `$0.002` | `2000` | Keyless multi-chain EVM RPC wallet inspection (Base, Ethereum, Arbitrum, Optimism, Polygon): native ETH/POL balance, `tx_count`, contract bytecode check, and canonical USDC/USDT balances |
| `GET` | `/api/v1/solana-wallet?address=...` | `$0.002` | `2000` | Keyless Solana mainnet RPC wallet inspection: SOL balance, account owner/executable status, canonical USDC & USDT balances, non-zero SPL token count, and top 15 SPL holdings |
| `GET` | `/api/v1/youtube-transcript?url=...&lang=en` | `$0.005` | `5000` | Parses YouTube URLs/IDs, extracts balanced-JSON video metadata and best-match caption XML (`<text>` / `<p>`) into clean transcript text, timestamped segments, word count, and available languages |
| `GET` | `/api/v1/domain-intel?domain=cloudflare.com` | `$0.003` | `3000` | Parallel Cloudflare DoH queries (`A`/`AAAA`/`MX`/`NS`/`TXT`/`_dmarc`), SPF & DMARC parsing, DNS/email/hosting provider detection, and deterministic `A`–`F` email security grade with issues |
| `GET` | `/api/v1/github-repo?repo=coinbase/x402` | `$0.003` | `3000` | Parallel GitHub public API queries for stars, forks, open issues, language breakdown %, latest release, license, topics, days since push, and deterministic `0-100` activity health score |
| `GET` | `/api/v1/token-safety?address=0x...&chain=base` | `$0.003` | `3000` | Parallel DexScreener market/liquidity + GoPlus (Base/ETH/ARB/OP/Polygon/BSC) or RugCheck (Solana) security scanner returning honeypot/tax/mintable/proxy flags, `0-100` safety score, risk level, and warnings |
| `GET` | `/api/v1/package-audit?name=lodash&ecosystem=npm` | `$0.003` | `3000` | Parallel npm/PyPI registry metadata + Google OSV vulnerability scan with top 15 CVEs/GHSAs, fixed versions, deprecation/yanked checks, typosquat warnings, and `0-100` health score |
| `GET` | `/api/v1/x402-probe?url=...&method=GET` | `$0.002` | `2000` | SSRF-safe unpaid live x402 endpoint compliance probe inspecting HTTP 402 headers, `x402Version`, `accepts[]` validity & USD prices, `extensions.bazaar`, CORS exposure, and `0-100` compliance score |

## Glama MCP Listing & Online Inspector

Inspect the live Glama listing for [`io.github.devbox-zero-ops/x402-data-worker`](https://glama.ai/mcp/connectors/io.github.devbox-zero-ops/x402-data-worker) before installing or connecting your agent:

- Browse all 20 tool schemas and check the live endpoint health & quality score on [Glama MCP Connectors](https://glama.ai/mcp/connectors/io.github.devbox-zero-ops/x402-data-worker)
- Test the remote Streamable HTTP server (`https://x402-data-worker.onrender.com/mcp`) online using [Glama MCP Inspector](https://glama.ai/mcp/inspector)

## MCP Client Setup (`mcpServers`)

All 20 paid endpoints are natively exposed over **MCP Streamable HTTP** (`protocolVersion: "2025-03-26"`, backwards-compatible with `"2024-11-05"`) at `https://x402-data-worker.onrender.com/mcp` (manifest at `https://x402-data-worker.onrender.com/.well-known/mcp.json`) with **zero runtime dependencies**, alongside **3 free MCP Resources** (`x402://service/llms.txt`, `x402://service/openapi.json`, `x402://service/catalog`) and **3 free workflow Prompts** (`token_due_diligence`, `safe_web_research`, `repo_security_audit`). Discovery (`GET /mcp`, `GET /.well-known/mcp.json`, `initialize`, `notifications/initialized`, `ping`, `tools/list`, `resources/*`, `prompts/*`, `DELETE /mcp`) is 100% free; paid `tools/call` executions support both **`@x402/mcp`** (`params._meta["x402/payment"]`) and standard HTTP headers (`PAYMENT-SIGNATURE` / `X-PAYMENT`) and settle only on HTTP 2xx.

Add to Claude Desktop, Cursor, Antigravity, or Codex (`mcpServers`):

```json
{
  "mcpServers": {
    "x402-data-worker": {
      "type": "http",
      "url": "https://x402-data-worker.onrender.com/mcp"
    }
  }
}
```

### Stdio MCP Bridge (Zero-Dependency `npx` / Local CLI)

For stdio-only MCP clients (Claude Desktop, Windsurf, Cline, older Cursor, or Glama container inspection), run the built-in zero-dependency bridge (`bin/mcp-bridge.mjs`), which forwards newline-delimited JSON-RPC 2.0 over `stdin`/`stdout` to the remote Streamable HTTP `/mcp` server:

```json
{
  "mcpServers": {
    "x402-data-worker": {
      "command": "npx",
      "args": ["-y", "github:devbox-zero-ops/x402-data-worker"]
    }
  }
}
```

Or run locally with custom endpoint / optional pre-signed payment header:

```bash
node bin/mcp-bridge.mjs --endpoint https://x402-data-worker.onrender.com/mcp
# Env vars: X402_MCP_URL, X402_PAYMENT_HEADER (forwarded as PAYMENT-SIGNATURE), X402_MCP_TIMEOUT_MS
```

### Google A2A Agent Card & `/agents.txt`

Autonomous A2A agents and agent crawlers can discover capabilities, interfaces (`/mcp`, `/openapi.json`, `/.well-known/x402`), and all 20 paid skills with x402 pricing metadata via:

```bash
curl -s "https://x402-data-worker.onrender.com/.well-known/agent-card.json"
curl -s "https://x402-data-worker.onrender.com/agents.txt"
```

Inspect all 20 tools for free via `curl`:

```bash
curl -s -X POST "https://x402-data-worker.onrender.com/mcp" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## Protocol Details (Verified Live Against `facilitator.payai.network`)

- Emits canonical **x402 v2** `HTTP 402` responses with Base64-encoded `PAYMENT-REQUIRED` header and matching JSON body (`x402Version: 2`, `accepts[].amount`, CAIP-2 networks `eip155:8453` and `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, EIP-3009 USDC `extra: { name: "USD Coin", version: "2" }`, Solana `extra: { feePayer }`, and `extensions.bazaar` discovery metadata).
- Accepts both `PAYMENT-SIGNATURE` (v2) and `X-PAYMENT` (v1/v2) headers, verifies with `POST https://facilitator.payai.network/verify`, runs the handler, and **only** calls `POST https://facilitator.payai.network/settle` when the handler returns `2xx` (never charging callers on invalid inputs or blocked/unreachable URLs).
- Returns Base64 settlement receipts in both `PAYMENT-RESPONSE` and `X-PAYMENT-RESPONSE`.

## Testing & Dry-Run

```bash
npm test
npx wrangler deploy --dry-run
```

## Deployment

### Cloudflare Workers (Zero-Cost Free Tier)
```bash
npx wrangler login
npx wrangler deploy
```

### Vercel Edge
```bash
npx vercel --prod
```

### Node.js Local / VPS Server
```bash
PORT=8787 npm start
```

### Docker
```bash
docker build -t x402-data-worker .
docker run -p 8787:8787 x402-data-worker
# Or run the stdio MCP bridge inside the container:
docker run -i --rm x402-data-worker node bin/mcp-bridge.mjs
```

## Registering on x402scan / PayAI Bazaar

1. Deploy the worker to your public HTTPS domain (e.g., `https://x402-data-worker.<subdomain>.workers.dev`).
2. Verify `GET /health` shows `"status": "ok"` (with live `telemetry`), `GET /llms.txt` lists all 20 paid endpoints, `GET /.well-known/mcp.json` advertises all 20 MCP tools, and `GET /.well-known/x402` lists all 20 paid resource URLs.
3. Submit your base origin or each paid endpoint URL on `https://www.x402scan.com` (and/or complete a single real `$0.005–$0.01` test payment through PayAI Facilitator so PayAI Bazaar automatically indexes the `extensions.bazaar` metadata!).
