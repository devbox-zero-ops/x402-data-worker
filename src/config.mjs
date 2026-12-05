export const SERVICE_VERSION = "1.1.0";

export const DEFAULT_CONFIG = Object.freeze({
  serviceName: "x402 Data & Web Extraction API",
  serviceDescription:
    "Deterministic pay-per-call CSV/JSON cleaning, SSRF-safe HTML table & metadata extraction, RSS/Atom-to-JSON feeds, and multi-venue crypto spot consensus settled in Base USDC and Solana USDC via PayAI Facilitator.",
  facilitatorUrl: "https://facilitator.payai.network",
  baseNetworkV2: "eip155:8453",
  baseNetworkV1: "base",
  baseUsdcAsset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  basePayTo: "0xe4c8739bCC488bD98978CE976511735e0499d432",
  baseTokenName: "USD Coin",
  baseTokenVersion: "2",
  solanaNetworkV2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  solanaNetworkV1: "solana",
  solanaUsdcAsset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  solanaPayTo: "89XqpaJDKajhYFs4Vmex853yxoEU7HqwnMAPtTDpgZgG",
  solanaFeePayer: "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww",
  paymentTimeoutSeconds: 300,
  fetchTimeoutMs: 10000,
  maxFetchBytes: 2 * 1024 * 1024,
  maxInputBytes: 2 * 1024 * 1024,
  autoRefreshFeePayer: true,
});

export function resolveConfig(env = {}) {
  const num = (val, fallback) => {
    const parsed = Number(val);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  const ownershipProofsRaw = typeof env.OWNERSHIP_PROOFS === "string" ? env.OWNERSHIP_PROOFS : "";
  const ownershipProofs = ownershipProofsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    ...DEFAULT_CONFIG,
    serviceName: env.SERVICE_NAME || DEFAULT_CONFIG.serviceName,
    facilitatorUrl: (env.FACILITATOR_URL || DEFAULT_CONFIG.facilitatorUrl).replace(/\/+$/, ""),
    basePayTo: env.BASE_PAY_TO || DEFAULT_CONFIG.basePayTo,
    solanaPayTo: env.SOLANA_PAY_TO || DEFAULT_CONFIG.solanaPayTo,
    solanaFeePayer: env.SOLANA_FEE_PAYER || DEFAULT_CONFIG.solanaFeePayer,
    paymentTimeoutSeconds: num(env.PAYMENT_TIMEOUT_SECONDS, DEFAULT_CONFIG.paymentTimeoutSeconds),
    fetchTimeoutMs: num(env.FETCH_TIMEOUT_MS, DEFAULT_CONFIG.fetchTimeoutMs),
    maxFetchBytes: num(env.MAX_FETCH_BYTES, DEFAULT_CONFIG.maxFetchBytes),
    maxInputBytes: num(env.MAX_INPUT_BYTES, DEFAULT_CONFIG.maxInputBytes),
    autoRefreshFeePayer:
      env.AUTO_REFRESH_FEE_PAYER === undefined
        ? DEFAULT_CONFIG.autoRefreshFeePayer
        : String(env.AUTO_REFRESH_FEE_PAYER).toLowerCase() !== "false",
    ownershipProofs,
    publicOrigin: typeof env.PUBLIC_ORIGIN === "string" ? env.PUBLIC_ORIGIN.replace(/\/+$/, "") : "",
  };
}

export const PAID_ROUTES = Object.freeze([
  {
    id: "csv-clean",
    method: "POST",
    path: "/api/v1/csv-clean",
    priceUsd: "0.01",
    amountAtomic: "10000",
    summary: "Clean messy CSV/TSV into normalized CSV, JSON rows, inferred schema, and repair stats",
    description:
      "Deterministic CSV/TSV repair and cleaning: strips UTF-8 BOM, detects delimiters, repairs broken quotes, trims whitespace, normalizes dates to YYYY-MM-DD and currency strings to numeric values, deduplicates rows, and infers column types.",
    mimeType: "application/json",
    tags: ["csv", "data-cleaning", "etl", "tables", "extract"],
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "POST",
          bodyType: "json",
          body: {
            csv: "Name, Amount , Joined\nAlice, \"$1,234.50\", 03/15/2026\nAlice, \"$1,234.50\", 03/15/2026\n",
            dedupe: true,
            trim: true,
            normalize_dates: true,
            infer_types: true,
          },
          bodyFields: {
            csv: {
              type: "string",
              required: true,
              description: "Raw CSV or TSV text to clean (also accepts raw text/csv request body).",
            },
            delimiter: {
              type: "string",
              description: "Optional explicit delimiter (auto-detected among comma, tab, semicolon, pipe when omitted).",
            },
            dedupe: {
              type: "boolean",
              description: "Remove exact duplicate rows after cleaning (default true).",
            },
            trim: {
              type: "boolean",
              description: "Trim and normalize whitespace in cells and headers (default true).",
            },
            normalize_dates: {
              type: "boolean",
              description: "Normalize recognized date formats to ISO YYYY-MM-DD (default true).",
            },
            infer_types: {
              type: "boolean",
              description: "Convert numeric/boolean/currency cells and infer column schema (default true).",
            },
          },
          discoverable: true,
        },
        output: {
          type: "json",
          example: {
            clean_csv: "Name,Amount,Joined\nAlice,1234.5,2026-03-15",
            columns: ["Name", "Amount", "Joined"],
            rows: [{ Name: "Alice", Amount: 1234.5, Joined: "2026-03-15" }],
            inferred_schema: [
              { name: "Name", type: "string", nullable: false, null_count: 0, unique_count: 1 },
              { name: "Amount", type: "number", nullable: false, null_count: 0, unique_count: 1, min: 1234.5, max: 1234.5 },
              { name: "Joined", type: "date", nullable: false, null_count: 0, unique_count: 1, min: "2026-03-15", max: "2026-03-15" },
            ],
            stats: {
              raw_rows: 2,
              clean_rows: 1,
              blank_rows_removed: 0,
              duplicate_rows_removed: 1,
              repaired_quotes: 0,
              dates_normalized: 1,
              numbers_normalized: 1,
              delimiter_detected: ",",
              had_bom: false,
            },
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input", "output"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["POST"] },
              bodyType: { type: "string", enum: ["json", "text"] },
              body: {
                type: "object",
                required: ["csv"],
                properties: {
                  csv: { type: "string", description: "Raw CSV or TSV payload" },
                  delimiter: { type: "string", description: "Optional single-character delimiter" },
                  dedupe: { type: "boolean", default: true },
                  trim: { type: "boolean", default: true },
                  normalize_dates: { type: "boolean", default: true },
                  infer_types: { type: "boolean", default: true },
                },
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object" },
            },
          },
        },
      },
    },
  },
  {
    id: "page-tables",
    method: "GET",
    path: "/api/v1/page-tables",
    priceUsd: "0.01",
    amountAtomic: "10000",
    summary: "SSRF-safe web page fetcher returning clean LLM Markdown, all HTML tables, headings, metadata, and outbound links",
    description:
      "Fetches a public HTTP(S) webpage with strict SSRF protection, strips nav/script/style boilerplate into clean LLM-ready Markdown, and extracts every HTML table as structured row objects plus headings, canonical URL, meta description, JSON-LD, and outbound link inventory.",
    mimeType: "application/json",
    tags: ["scraping", "markdown", "tables", "html", "extract"],
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "GET",
          queryParams: {
            url: "https://example.com",
          },
          discoverable: true,
        },
        output: {
          type: "json",
          example: {
            url: "https://example.com",
            final_url: "https://example.com/",
            status: 200,
            title: "Example Domain",
            canonical_url: "https://example.com/",
            meta_description: null,
            markdown: "# Example Domain\n\nThis domain is for use in illustrative examples in documents.",
            tables: [],
            headings: [{ level: 1, text: "Example Domain" }],
            links: [{ text: "More information...", href: "https://www.iana.org/domains/example", external: true }],
            json_ld: [],
            stats: {
              bytes_fetched: 1256,
              word_count: 25,
              table_count: 0,
              heading_count: 1,
              link_count: 1,
            },
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input", "output"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method", "queryParams"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["GET"] },
              queryParams: {
                type: "object",
                required: ["url"],
                properties: {
                  url: {
                    type: "string",
                    format: "uri",
                    description: "Public http:// or https:// URL to fetch and extract.",
                  },
                },
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object" },
            },
          },
        },
      },
    },
  },
  {
    id: "html-to-markdown",
    method: "POST",
    path: "/api/v1/html-to-markdown",
    priceUsd: "0.005",
    amountAtomic: "5000",
    summary: "Convert raw HTML or a public URL into clean Markdown plus deterministic emails, prices, dates, JSON-LD, and tables",
    description:
      "Fast deterministic HTML-to-Markdown converter accepting raw HTML or a public URL. Strips boilerplate and extracts structured Markdown, tables, emails, currency prices, dates, JSON-LD metadata, headings, and outbound links in milliseconds without LLM calls.",
    mimeType: "application/json",
    tags: ["html", "markdown", "tables", "scraping", "extract"],
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "POST",
          bodyType: "json",
          body: {
            html: "<article><h1>Q1 Report</h1><p>Contact sales@acme.example. Total: $49.99 on 2026-04-01.</p></article>",
            base_url: "https://acme.example",
          },
          bodyFields: {
            html: {
              type: "string",
              description: "Raw HTML string to convert (required unless url is supplied; also accepts raw text/html body).",
            },
            url: {
              type: "string",
              description: "Optional public http(s) URL to fetch with SSRF protection when html is omitted.",
            },
            base_url: {
              type: "string",
              description: "Optional base URL used to resolve relative links when raw html is provided.",
            },
          },
          discoverable: true,
        },
        output: {
          type: "json",
          example: {
            title: null,
            canonical_url: null,
            meta_description: null,
            markdown: "# Q1 Report\n\nContact sales@acme.example. Total: $49.99 on 2026-04-01.",
            tables: [],
            headings: [{ level: 1, text: "Q1 Report" }],
            entities: {
              emails: ["sales@acme.example"],
              prices: [{ raw: "$49.99", currency: "USD", amount: 49.99 }],
              dates: ["2026-04-01"],
            },
            json_ld: [],
            links: [],
            stats: {
              markdown_chars: 69,
              word_count: 10,
              table_count: 0,
              email_count: 1,
              price_count: 1,
              date_count: 1,
              json_ld_count: 0,
              link_count: 0,
            },
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input", "output"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["POST"] },
              bodyType: { type: "string", enum: ["json", "text"] },
              body: {
                type: "object",
                properties: {
                  html: { type: "string", description: "Raw HTML document or fragment" },
                  url: { type: "string", format: "uri", description: "Public http(s) URL to fetch" },
                  base_url: { type: "string", format: "uri", description: "Optional base URL for relative links" },
                },
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object" },
            },
          },
        },
      },
    },
  },
  {
    id: "url-meta",
    method: "GET",
    path: "/api/v1/url-meta",
    priceUsd: "0.003",
    amountAtomic: "3000",
    summary: "Fast SSRF-safe URL unfurler returning title, description, OpenGraph, Twitter Cards, favicon, RSS feeds, and JSON-LD",
    description:
      "Fetches a public HTTP(S) webpage with strict SSRF protection and extracts clean link-preview metadata: title, meta description, canonical URL, favicon, language, OpenGraph (og:*), Twitter Cards, discovered RSS/Atom feeds, JSON-LD blocks, and top headings.",
    mimeType: "application/json",
    tags: ["metadata", "opengraph", "scraping", "unfurl", "extract"],
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "GET",
          queryParams: {
            url: "https://example.com",
          },
          discoverable: true,
        },
        output: {
          type: "json",
          example: {
            url: "https://example.com",
            final_url: "https://example.com/",
            status: 200,
            title: "Example Domain",
            description: "Illustrative example domain.",
            canonical_url: "https://example.com/",
            favicon: "https://example.com/favicon.ico",
            language: "en",
            open_graph: { title: "Example Domain", type: "website" },
            twitter_card: {},
            feeds: [],
            json_ld: [],
            headings_preview: [{ level: 1, text: "Example Domain" }],
            stats: { bytes_fetched: 1256, redirects: 0, word_count: 25, feed_count: 0, json_ld_count: 0 },
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input", "output"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method", "queryParams"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["GET"] },
              queryParams: {
                type: "object",
                required: ["url"],
                properties: {
                  url: {
                    type: "string",
                    format: "uri",
                    description: "Public http:// or https:// URL to unfurl.",
                  },
                },
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object" },
            },
          },
        },
      },
    },
  },
  {
    id: "json-normalize",
    method: "POST",
    path: "/api/v1/json-normalize",
    priceUsd: "0.005",
    amountAtomic: "5000",
    summary: "Repair messy LLM JSON/JSONL, flatten nested objects, deduplicate records, infer schema, and export CSV",
    description:
      "Deterministic JSON/JSONL/NDJSON normalizer: strips Markdown code fences, repairs comments and trailing commas, parses arrays/objects/JSONL, flattens nested keys, coerces clean numbers/booleans/USD strings, deduplicates rows, infers rectangular column schema, and emits flattened CSV.",
    mimeType: "application/json",
    tags: ["json", "data-cleaning", "etl", "schema", "csv"],
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "POST",
          bodyType: "json",
          body: {
            raw: "```json\n[{\"user\":{\"name\":\"Alice\"},\"amount\":\"$1,250.00\",},{\"user\":{\"name\":\"Alice\"},\"amount\":\"$1,250.00\"}]\n```",
            flatten: true,
            dedupe: true,
          },
          bodyFields: {
            raw: {
              type: "string",
              description: "Raw JSON, JSONL/NDJSON, or Markdown-fenced messy JSON string (provide raw or data).",
            },
            data: {
              type: "object",
              description: "Optional pre-parsed JSON object or array to flatten, dedupe, and profile.",
            },
            flatten: {
              type: "boolean",
              description: "Flatten nested objects with dot notation (default true).",
            },
            dedupe: {
              type: "boolean",
              description: "Remove exact duplicate normalized records (default true).",
            },
            coerce_numbers: {
              type: "boolean",
              description: "Coerce numeric, boolean, and USD currency strings (default true).",
            },
          },
          discoverable: true,
        },
        output: {
          type: "json",
          example: {
            format_detected: "json_array",
            columns: ["user.name", "amount"],
            records: [{ "user.name": "Alice", amount: 1250 }],
            flattened_csv: "user.name,amount\nAlice,1250",
            inferred_schema: [
              { name: "user.name", type: "string", nullable: false, null_count: 0, unique_count: 1 },
              { name: "amount", type: "number", nullable: false, null_count: 0, unique_count: 1, min: 1250, max: 1250 },
            ],
            stats: {
              raw_records: 2,
              clean_records: 1,
              duplicates_removed: 1,
              columns_count: 2,
              repaired_syntax: true,
              had_bom: false,
            },
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input", "output"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["POST"] },
              bodyType: { type: "string", enum: ["json", "text"] },
              body: {
                type: "object",
                properties: {
                  raw: { type: "string", description: "Messy JSON/JSONL string" },
                  data: { description: "JSON object or array" },
                  flatten: { type: "boolean", default: true },
                  dedupe: { type: "boolean", default: true },
                  coerce_numbers: { type: "boolean", default: true },
                },
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object" },
            },
          },
        },
      },
    },
  },
  {
    id: "rss-json",
    method: "GET",
    path: "/api/v1/rss-json",
    priceUsd: "0.003",
    amountAtomic: "3000",
    summary: "SSRF-safe RSS 2.0, Atom 1.0, and JSON Feed parser returning clean normalized JSON items",
    description:
      "Fetches any public RSS 2.0, Atom 1.0, or JSON Feed URL with strict SSRF protection, unwraps CDATA and HTML entities, normalizes timestamps to ISO-8601, strips HTML into clean text summaries, and returns structured JSON items.",
    mimeType: "application/json",
    tags: ["rss", "atom", "feeds", "news", "extract"],
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "GET",
          queryParams: {
            url: "https://hnrss.org/frontpage",
            limit: "10",
          },
          discoverable: true,
        },
        output: {
          type: "json",
          example: {
            feed_type: "rss",
            url: "https://hnrss.org/frontpage",
            final_url: "https://hnrss.org/frontpage",
            title: "Hacker News: Front Page",
            link: "https://news.ycombinator.com/",
            description: "Hacker News RSS",
            updated_at: "2026-12-06T00:00:00.000Z",
            total_items_found: 20,
            item_count: 1,
            items: [
              {
                id: "https://news.ycombinator.com/item?id=1",
                title: "Example Post",
                link: "https://example.com/post",
                published_at: "2026-12-06T00:00:00.000Z",
                author: "alice",
                categories: ["tech"],
                summary: "Clean text summary.",
                content_text: "Clean text summary.",
              },
            ],
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input", "output"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method", "queryParams"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["GET"] },
              queryParams: {
                type: "object",
                required: ["url"],
                properties: {
                  url: {
                    type: "string",
                    format: "uri",
                    description: "Public RSS 2.0, Atom 1.0, or JSON Feed URL.",
                  },
                  limit: {
                    type: "string",
                    description: "Optional max items to return (1-100, default 25).",
                  },
                },
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object" },
            },
          },
        },
      },
    },
  },
  {
    id: "crypto-primary",
    method: "GET",
    path: "/api/v1/crypto-primary",
    priceUsd: "0.002",
    amountAtomic: "2000",
    summary: "Real-time multi-venue crypto spot consensus (Coinbase, Kraken, Binance) with spread and divergence check",
    description:
      "Queries Coinbase Exchange, Kraken, and Binance public spot APIs in parallel for any major ticker (BTC, ETH, SOL, LINK, ARB, OP, DOGE, etc.) and returns median/mean USD price, cross-venue divergence in bps, bid/ask spreads, 24h volume, and per-venue breakdown.",
    mimeType: "application/json",
    tags: ["crypto", "market-data", "prices", "finance", "oracle"],
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "GET",
          queryParams: {
            symbol: "BTC",
          },
          discoverable: true,
        },
        output: {
          type: "json",
          example: {
            symbol: "BTC",
            timestamp: "2026-12-06T00:00:00.000Z",
            consensus: {
              status: "healthy",
              median_price_usd: 98500.5,
              mean_price_usd: 98501.2,
              min_price_usd: 98495.0,
              max_price_usd: 98508.1,
              cross_venue_spread_bps: 1.33,
              avg_bid_ask_spread_bps: 0.45,
              total_24h_volume_base: 41250.5,
              venues_succeeded: 3,
              venues_queried: 3,
            },
            venues: [
              {
                venue: "coinbase_exchange",
                pair: "BTC-USD",
                quote: "USD",
                price_usd: 98500.5,
                bid: 98499.0,
                ask: 98502.0,
                spread_bps: 0.3,
                volume_24h_base: 12000,
                change_24h_pct: null,
                timestamp: "2026-12-06T00:00:00.000Z",
              },
            ],
            elapsed_ms: 145,
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input", "output"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method", "queryParams"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["GET"] },
              queryParams: {
                type: "object",
                required: ["symbol"],
                properties: {
                  symbol: {
                    type: "string",
                    description: "Base crypto ticker symbol (e.g. BTC, ETH, SOL, LINK, ARB, OP, DOGE).",
                  },
                },
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object" },
            },
          },
        },
      },
    },
  },
]);

export function findPaidRoute(method, pathname) {
  const normalizedMethod = String(method || "GET").toUpperCase();
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return PAID_ROUTES.find((r) => r.method === normalizedMethod && r.path === normalizedPath) || null;
}

export function findPaidRouteByPath(pathname) {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return PAID_ROUTES.filter((r) => r.path === normalizedPath);
}
