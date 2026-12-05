import { extractDocument, extractPromptScanText } from "./html-extract.mjs";
import { scanPromptGuard } from "./prompt-guard.mjs";
import { extractUrlMeta } from "./url-meta.mjs";

const SECURITY_HEADERS_SPEC = Object.freeze([
  { key: "strict-transport-security", weight: 25 },
  { key: "content-security-policy", weight: 25 },
  { key: "x-frame-options", weight: 15 },
  { key: "x-content-type-options", weight: 15 },
  { key: "referrer-policy", weight: 10 },
]);

function normalizeHeaders(rawHeaders) {
  const out = {};
  if (!rawHeaders) return out;
  if (typeof rawHeaders.entries === "function") {
    for (const [k, v] of rawHeaders.entries()) {
      out[String(k).toLowerCase()] = String(v);
    }
    return out;
  }
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (v !== undefined && v !== null) {
      out[String(k).toLowerCase()] = String(v);
    }
  }
  return out;
}

function detectTechStack(html, headers, finalUrl) {
  const src = String(html || "");
  const server = (headers["server"] || "").toLowerCase();
  const poweredBy = (headers["x-powered-by"] || "").toLowerCase();
  const linkHeader = (headers["link"] || "").toLowerCase();
  const urlLower = String(finalUrl || "").toLowerCase();

  const candidates = [
    {
      name: "Next.js",
      category: "framework",
      check: () => {
        if (/__NEXT_DATA__|\/_next\/static\//i.test(src)) return "html:_next/static or __NEXT_DATA__";
        if (poweredBy.includes("next.js") || headers["x-nextjs-cache"] || headers["x-nextjs-matched-path"]) {
          return "header:x-nextjs/x-powered-by";
        }
        return null;
      },
    },
    {
      name: "React",
      category: "frontend",
      check: () => {
        if (/data-reactroot|data-reactid|__REACT_DEVTOOLS_GLOBAL_HOOK__|react-dom|react\.production\.min\.js|__NEXT_DATA__/i.test(src)) {
          return "html:react_runtime_marker";
        }
        return null;
      },
    },
    {
      name: "Nuxt",
      category: "framework",
      check: () => {
        if (/__NUXT__|\/_nuxt\//i.test(src)) return "html:__NUXT__ or /_nuxt/";
        if (poweredBy.includes("nuxt")) return "header:x-powered-by";
        return null;
      },
    },
    {
      name: "Vue",
      category: "frontend",
      check: () => {
        if (/\bdata-v-[0-9a-f]{6,}\b|__VUE__|__NUXT__|vue(?:\.runtime)?(?:\.global)?(?:\.prod)?(?:\.min)?\.js/i.test(src)) {
          return "html:vue_marker";
        }
        return null;
      },
    },
    {
      name: "WordPress",
      category: "cms",
      check: () => {
        if (/\/wp-content\/|\/wp-includes\/|<meta[^>]+name=["']generator["'][^>]+wordpress/i.test(src)) {
          return "html:wp-content/generator";
        }
        if (headers["x-pingback"] || linkHeader.includes("wp-json")) return "header:wp-json/x-pingback";
        return null;
      },
    },
    {
      name: "Shopify",
      category: "ecommerce",
      check: () => {
        if (/cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(src)) return "html:cdn.shopify.com";
        if (headers["x-shopify-stage"] || headers["x-shopid"]) return "header:x-shopify";
        return null;
      },
    },
    {
      name: "Webflow",
      category: "cms",
      check: () => {
        if (/data-wf-site|data-wf-page|website-files\.com|<meta[^>]+content=["']Webflow["']/i.test(src)) {
          return "html:webflow_marker";
        }
        return null;
      },
    },
    {
      name: "Tailwind",
      category: "css",
      check: () => {
        if (/cdn\.tailwindcss\.com|tailwindcss/i.test(src)) return "html:tailwindcss_asset";
        if (/class=["'][^"']*(?:\b(?:sm|md|lg|xl):[a-z-]+|\b(?:flex|grid)\b[^"']*\b(?:px|py|mx|my)-\d+\b[^"']*\b(?:bg|text)-(?:slate|zinc|gray|neutral|blue|emerald|teal|indigo)-\d{2,3}\b)/i.test(src)) {
          return "html:tailwind_utility_classes";
        }
        return null;
      },
    },
    {
      name: "Cloudflare",
      category: "cdn_edge",
      check: () => {
        if (headers["cf-ray"] || headers["cf-cache-status"] || server.includes("cloudflare")) {
          return "header:cf-ray/server";
        }
        if (/challenges\.cloudflare\.com|cloudflareinsights\.com/i.test(src)) return "html:cloudflare_script";
        return null;
      },
    },
    {
      name: "Vercel",
      category: "hosting",
      check: () => {
        if (headers["x-vercel-id"] || headers["x-vercel-cache"] || server.includes("vercel")) {
          return "header:x-vercel-id/server";
        }
        return null;
      },
    },
    {
      name: "Render",
      category: "hosting",
      check: () => {
        if (headers["x-render-origin-server"] || server.includes("render")) return "header:x-render-origin-server";
        if (urlLower.includes(".onrender.com")) return "url:onrender.com";
        return null;
      },
    },
    {
      name: "Stripe",
      category: "payments",
      check: () => {
        if (/js\.stripe\.com|stripe\.com\/v3|\bpk_(?:live|test)_[A-Za-z0-9]{16,}\b/i.test(src)) {
          return "html:js.stripe.com";
        }
        return null;
      },
    },
    {
      name: "Google Analytics/GTM",
      category: "analytics",
      check: () => {
        if (/googletagmanager\.com|google-analytics\.com|\bgtag\s*\(|\b(?:G-[A-Z0-9]{6,}|GTM-[A-Z0-9]{5,})\b/i.test(src)) {
          return "html:gtag/gtm_marker";
        }
        return null;
      },
    },
    {
      name: "Intercom",
      category: "support",
      check: () => {
        if (/widget\.intercom\.io|\bintercomSettings\b|\bIntercom\s*\(/i.test(src)) {
          return "html:intercom_widget";
        }
        return null;
      },
    },
    {
      name: "x402",
      category: "payments",
      check: () => {
        if (headers["payment-required"] || headers["payment-response"] || headers["x-payment-response"]) {
          return "header:x402_payment";
        }
        if (/\/\.well-known\/x402|\bx402Version\b|@x402\/|\bx-payment-info\b/i.test(src)) {
          return "html:x402_discovery";
        }
        return null;
      },
    },
  ];

  const detected = [];
  for (const c of candidates) {
    const evidence = c.check();
    if (evidence) {
      detected.push({
        name: c.name,
        category: c.category,
        evidence,
      });
    }
  }
  return detected;
}

export function auditSite(html, { url, finalUrl, status = 200, bytes = 0, redirects = 0, headers = {} } = {}) {
  const started = Date.now();
  const effectiveUrl = finalUrl || url || "";
  const normHeaders = normalizeHeaders(headers);
  const meta = extractUrlMeta(html || "", {
    url,
    finalUrl: effectiveUrl,
    status,
    bytes,
    redirects,
  });
  const doc = extractDocument(html || "", {
    baseUrl: effectiveUrl || null,
    includeLinks: true,
    includeTables: false,
  });

  // (a) SEO audit
  const title = doc.title || null;
  const titleLength = title ? title.length : 0;
  const metaDescription = doc.meta_description || null;
  const metaDescriptionLength = metaDescription ? metaDescription.length : 0;
  const h1Count = doc.headings.filter((h) => h.level === 1).length;
  const canonicalPresent = Boolean(doc.canonical_url);
  const viewportPresent = /<meta\b[^>]*\bname\s*=\s*(?:"viewport"|'viewport'|viewport(?=[\s/>]))/i.test(String(html || ""));
  const og = meta.open_graph || {};
  const openGraphComplete = Boolean(og.title && og.description && og.image);
  const jsonLdCount = doc.json_ld.length;

  let seoScore = 0;
  const issues = [];

  if (titleLength === 0) {
    issues.push("Missing <title> tag.");
  } else {
    seoScore += 15;
    if (titleLength >= 10 && titleLength <= 65) {
      seoScore += 5;
    } else if (titleLength < 10) {
      issues.push(`Title is too short (${titleLength} chars; recommended 10-65).`);
    } else {
      issues.push(`Title is too long (${titleLength} chars; recommended 10-65).`);
    }
  }

  if (metaDescriptionLength === 0) {
    issues.push("Missing meta description.");
  } else {
    seoScore += 15;
    if (metaDescriptionLength >= 50 && metaDescriptionLength <= 165) {
      seoScore += 5;
    } else if (metaDescriptionLength < 50) {
      issues.push(`Meta description is short (${metaDescriptionLength} chars; recommended 50-165).`);
    } else {
      issues.push(`Meta description is too long (${metaDescriptionLength} chars; recommended 50-165).`);
    }
  }

  if (h1Count === 1) {
    seoScore += 15;
  } else if (h1Count === 0) {
    issues.push("Missing <h1> heading.");
  } else {
    seoScore += 8;
    issues.push(`Multiple <h1> headings found (${h1Count}); prefer a single primary <h1>.`);
  }

  if (canonicalPresent) {
    seoScore += 10;
  } else {
    issues.push("Missing canonical link (<link rel=\"canonical\">).");
  }

  if (viewportPresent) {
    seoScore += 10;
  } else {
    issues.push("Missing responsive <meta name=\"viewport\"> tag.");
  }

  if (openGraphComplete) {
    seoScore += 15;
  } else {
    const missingOg = ["title", "description", "image"].filter((k) => !og[k]);
    if (missingOg.length < 3) seoScore += 5;
    issues.push(`Incomplete OpenGraph tags (missing ${missingOg.map((k) => `og:${k}`).join(", ")}).`);
  }

  if (jsonLdCount > 0) {
    seoScore += 10;
  } else {
    issues.push("No JSON-LD structured data found.");
  }

  // (b) HTTP Security Headers check
  const isHttps = effectiveUrl.toLowerCase().startsWith("https://");
  let securityScore = isHttps ? 10 : 0;
  const securityHeaders = {};
  const missingSecurityHeaders = [];

  for (const spec of SECURITY_HEADERS_SPEC) {
    const val = normHeaders[spec.key] || null;
    const present = Boolean(val);
    securityHeaders[spec.key] = { present, value: val };
    if (present) {
      securityScore += spec.weight;
    } else {
      missingSecurityHeaders.push(spec.key);
    }
  }

  // (c) Tech-stack fingerprint
  const techStack = detectTechStack(html, normHeaders, effectiveUrl);

  // (d) Prompt-injection check on extracted page text
  const textToScan = extractPromptScanText(html);
  const guardFull = scanPromptGuard(textToScan, { sanitize: false });
  const promptInjectionCheck = {
    safe: guardFull.safe,
    risk_score: guardFull.risk_score,
    risk_level: guardFull.risk_level,
    finding_count: guardFull.finding_count,
    findings: guardFull.findings.slice(0, 10),
  };

  return {
    url: url || effectiveUrl,
    final_url: effectiveUrl,
    status,
    seo: {
      title,
      title_length: titleLength,
      meta_description: metaDescription,
      meta_description_length: metaDescriptionLength,
      h1_count: h1Count,
      canonical_present: canonicalPresent,
      canonical_url: doc.canonical_url,
      viewport_present: viewportPresent,
      open_graph_complete: openGraphComplete,
      json_ld_count: jsonLdCount,
      seo_score: seoScore,
      issues,
    },
    security: {
      https: isHttps,
      headers: securityHeaders,
      security_score: securityScore,
      missing_headers: missingSecurityHeaders,
    },
    tech_stack: techStack,
    tech_names: techStack.map((t) => t.name),
    prompt_injection_check: promptInjectionCheck,
    stats: {
      bytes_fetched: bytes,
      redirects,
      word_count: doc.stats.word_count,
      link_count: doc.stats.link_count,
      tech_detected_count: techStack.length,
      elapsed_ms: Date.now() - started,
    },
  };
}
