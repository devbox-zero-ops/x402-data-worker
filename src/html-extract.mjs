import { normalizeDateString } from "./csv-clean.mjs";

const NAMED_ENTITIES = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "...",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  bull: "•",
  middot: "·",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  times: "×",
  divide: "÷",
});

export function decodeHtmlEntities(str) {
  if (!str) return "";
  return String(str).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
      ? NAMED_ENTITIES[lower]
      : full;
  });
}

function stripTagsToText(html) {
  return decodeHtmlEntities(
    String(html || "")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getAttr(tagString, attrName) {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`,
    "i"
  );
  const m = tagString.match(re);
  if (!m) return null;
  return decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "").trim();
}

function stripPairedTags(html, tagNames) {
  let out = html;
  for (const tag of tagNames) {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    out = out.replace(re, "\n");
  }
  return out;
}

function resolveHref(rawHref, baseUrl) {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    /^javascript:/i.test(trimmed) ||
    /^mailto:/i.test(trimmed) ||
    /^tel:/i.test(trimmed) ||
    /^data:/i.test(trimmed)
  ) {
    return null;
  }
  if (!baseUrl) {
    return /^https?:\/\//i.test(trimmed) ? trimmed : trimmed;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

export function extractMetadata(html, fallbackUrl = null) {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const title = titleMatch ? stripTagsToText(titleMatch[1]) || null : null;

  const htmlTagMatch = html.match(/<html\b[^>]*>/i);
  const language = htmlTagMatch ? getAttr(htmlTagMatch[0], "lang") : null;

  const baseTagMatch = html.match(/<base\b[^>]*>/i);
  const baseHref = baseTagMatch ? getAttr(baseTagMatch[0], "href") : null;
  let effectiveBase = fallbackUrl || null;
  if (baseHref) {
    try {
      effectiveBase = fallbackUrl ? new URL(baseHref, fallbackUrl).toString() : baseHref;
    } catch {
      effectiveBase = fallbackUrl || baseHref;
    }
  }

  let canonicalUrl = null;
  const linkTags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of linkTags) {
    const rel = (getAttr(tag, "rel") || "").toLowerCase();
    if (rel.split(/\s+/).includes("canonical")) {
      const href = getAttr(tag, "href");
      if (href) {
        canonicalUrl = resolveHref(href, effectiveBase) || href;
        break;
      }
    }
  }

  let metaDescription = null;
  let ogDescription = null;
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const name = (getAttr(tag, "name") || "").toLowerCase();
    const property = (getAttr(tag, "property") || "").toLowerCase();
    const content = getAttr(tag, "content");
    if (!content) continue;
    if (name === "description" && !metaDescription) metaDescription = content;
    if (property === "og:description" && !ogDescription) ogDescription = content;
  }

  return {
    title,
    canonical_url: canonicalUrl,
    meta_description: metaDescription || ogDescription || null,
    language,
    effectiveBase,
  };
}

export function extractJsonLd(html) {
  const results = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const attrs = match[1] || "";
    const type = (getAttr(`<script ${attrs}>`, "type") || "").toLowerCase();
    if (!type.includes("ld+json")) continue;
    const raw = (match[2] || "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        results.push(...parsed);
      } else {
        results.push(parsed);
      }
    } catch {
      // Skip malformed JSON-LD blocks gracefully
    }
  }
  return results;
}

/**
 * Finds balanced outer blocks for a tag name (handles nested tables safely).
 */
function findBalancedTagBlocks(html, tagName) {
  const blocks = [];
  const tokenRe = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, "gi");
  let depth = 0;
  let startIdx = -1;
  let match;

  while ((match = tokenRe.exec(html)) !== null) {
    const isClose = Boolean(match[1]);
    if (!isClose) {
      if (depth === 0) startIdx = match.index;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && startIdx !== -1) {
        blocks.push({
          start: startIdx,
          end: match.index + match[0].length,
          html: html.slice(startIdx, match.index + match[0].length),
        });
        startIdx = -1;
      }
    }
  }

  return blocks;
}

function parseSingleTable(tableHtml, index) {
  const cleaned = stripPairedTags(tableHtml, ["script", "style", "noscript", "template"]);
  const captionMatch = cleaned.match(/<caption\b[^>]*>([\s\S]*?)<\/caption\s*>/i);
  const caption = captionMatch ? stripTagsToText(captionMatch[1]) || null : null;

  const hasThead = /<thead\b[^>]*>/i.test(cleaned);
  let theadRowCount = 0;
  if (hasThead) {
    const theadMatch = cleaned.match(/<thead\b[^>]*>([\s\S]*?)<\/thead\s*>/i);
    if (theadMatch) {
      theadRowCount = (theadMatch[1].match(/<tr\b[^>]*>/gi) || []).length;
    }
  }

  const rowBlocks = findBalancedTagBlocks(cleaned, "tr");
  if (rowBlocks.length === 0) return null;

  // 2D occupancy grid handling colspan and rowspan
  const grid = [];
  const rowHasTh = [];

  for (let rIdx = 0; rIdx < rowBlocks.length; rIdx += 1) {
    if (!grid[rIdx]) grid[rIdx] = [];
    const trHtml = rowBlocks[rIdx].html;

    const cellRe = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
    let cellMatch;
    let cIdx = 0;
    let thCount = 0;
    let totalCells = 0;

    while ((cellMatch = cellRe.exec(trHtml)) !== null) {
      while (grid[rIdx][cIdx] !== undefined) cIdx += 1;

      const tag = cellMatch[1].toLowerCase();
      const attrs = cellMatch[2] || "";
      const text = stripTagsToText(cellMatch[3] || "");

      const colspan = Math.max(1, Math.min(32, Number.parseInt(getAttr(`<c ${attrs}>`, "colspan") || "1", 10) || 1));
      const rowspan = Math.max(1, Math.min(32, Number.parseInt(getAttr(`<c ${attrs}>`, "rowspan") || "1", 10) || 1));

      if (tag === "th") thCount += 1;
      totalCells += 1;

      for (let dr = 0; dr < rowspan; dr += 1) {
        if (!grid[rIdx + dr]) grid[rIdx + dr] = [];
        for (let dc = 0; dc < colspan; dc += 1) {
          grid[rIdx + dr][cIdx + dc] = text;
        }
      }
      cIdx += colspan;
    }

    rowHasTh.push(totalCells > 0 && thCount === totalCells);
  }

  // Filter empty rows and normalize column count
  const nonEmptyRows = [];
  const nonEmptyThFlags = [];
  for (let i = 0; i < grid.length; i += 1) {
    const r = grid[i] || [];
    if (r.some((c) => c !== undefined && c !== "")) {
      nonEmptyRows.push(r);
      nonEmptyThFlags.push(Boolean(rowHasTh[i]));
    }
  }

  if (nonEmptyRows.length === 0) return null;

  const colCount = Math.max(...nonEmptyRows.map((r) => r.length));
  const paddedRows = nonEmptyRows.map((r) => {
    const out = [];
    for (let c = 0; c < colCount; c += 1) {
      out.push(r[c] ?? "");
    }
    return out;
  });

  // Determine header row(s)
  let headerRowCount = 0;
  if (theadRowCount > 0 && theadRowCount < paddedRows.length) {
    headerRowCount = theadRowCount;
  } else if (nonEmptyThFlags[0] || paddedRows.length >= 2) {
    headerRowCount = 1;
  }

  let rawHeaders;
  let dataRows;
  if (headerRowCount > 0) {
    rawHeaders = [];
    for (let c = 0; c < colCount; c += 1) {
      const parts = [];
      for (let h = 0; h < headerRowCount; h += 1) {
        const val = paddedRows[h][c];
        if (val && parts[parts.length - 1] !== val) parts.push(val);
      }
      rawHeaders.push(parts.join(" / ") || `column_${c + 1}`);
    }
    dataRows = paddedRows.slice(headerRowCount);
  } else {
    rawHeaders = Array.from({ length: colCount }, (_, c) => `column_${c + 1}`);
    dataRows = paddedRows;
  }

  // Deduplicate header names
  const seen = new Map();
  const headers = rawHeaders.map((h, i) => {
    const base = h.trim() || `column_${i + 1}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const records = dataRows.map((r) => {
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]] = r[c] ?? "";
    }
    return obj;
  });

  return {
    index,
    caption,
    headers,
    rows: dataRows,
    records,
    row_count: dataRows.length,
    column_count: headers.length,
  };
}

export function extractTables(html) {
  const withoutScripts = stripPairedTags(html, ["script", "style", "noscript", "template"]);
  const tableBlocks = findBalancedTagBlocks(withoutScripts, "table");
  const tables = [];

  for (const block of tableBlocks) {
    const parsed = parseSingleTable(block.html, tables.length);
    if (parsed) tables.push(parsed);
  }

  return tables;
}

function tableToMarkdown(table) {
  if (!table || !table.headers.length) return "";
  const esc = (cell) => String(cell ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
  const lines = [];
  if (table.caption) lines.push(`*${table.caption}*`, "");
  lines.push(`| ${table.headers.map(esc).join(" | ")} |`);
  lines.push(`| ${table.headers.map(() => "---").join(" | ")} |`);
  for (const row of table.rows) {
    lines.push(`| ${table.headers.map((_, i) => esc(row[i] ?? "")).join(" | ")} |`);
  }
  return lines.join("\n");
}

export function extractHeadings(html) {
  const cleaned = stripPairedTags(html, ["script", "style", "noscript", "template", "svg"]);
  const headings = [];
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const text = stripTagsToText(match[2]);
    if (text) {
      headings.push({ level: Number(match[1]), text });
    }
  }
  return headings;
}

export function extractLinks(html, baseUrl = null) {
  const cleaned = stripPairedTags(html, ["script", "style", "noscript", "template", "svg"]);
  const links = [];
  const seen = new Set();
  let baseOrigin = null;
  if (baseUrl) {
    try {
      baseOrigin = new URL(baseUrl).origin;
    } catch {
      baseOrigin = null;
    }
  }

  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const hrefAttr = getAttr(`<a ${match[1]}>`, "href");
    const resolved = resolveHref(hrefAttr, baseUrl);
    if (!resolved) continue;
    const text = stripTagsToText(match[2]);
    const key = `${resolved}||${text}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let external = false;
    if (baseOrigin) {
      try {
        external = new URL(resolved).origin !== baseOrigin;
      } catch {
        external = false;
      }
    } else {
      external = /^https?:\/\//i.test(resolved);
    }

    links.push({ text: text || resolved, href: resolved, external });
  }

  return links;
}

export function extractEntities(plainText) {
  const text = String(plainText || "");

  // Emails
  const emailSet = new Set();
  const emailRe = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,24}\b/g;
  const imageExts = /\.(png|jpe?g|gif|svg|webp|ico|css|js)$/i;
  let m;
  while ((m = emailRe.exec(text)) !== null) {
    const email = m[0].toLowerCase();
    if (!imageExts.test(email)) emailSet.add(email);
  }

  // Prices
  const priceMap = new Map();
  const symbolToCurrency = { "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR" };
  const prefixPriceRe =
    /(?:(?<![A-Za-z0-9])(USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|USDC|USDT)\s+|([$€£¥₹]))(\d{1,3}(?:,\d{3})*(?:\.\d{1,4})?|\d+(?:\.\d{1,4})?)\b/gi;
  while ((m = prefixPriceRe.exec(text)) !== null) {
    const currency = m[1] ? m[1].toUpperCase() : symbolToCurrency[m[2]] || "USD";
    const amount = Number(m[3].replace(/,/g, ""));
    if (!Number.isFinite(amount)) continue;
    const raw = m[0].trim();
    const key = `${currency}:${amount}`;
    if (!priceMap.has(key)) {
      priceMap.set(key, { raw, currency, amount });
    }
  }

  const suffixPriceRe =
    /\b(\d{1,3}(?:,\d{3})*(?:\.\d{1,4})?|\d+(?:\.\d{1,4})?)\s*(USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|USDC|USDT)\b/gi;
  while ((m = suffixPriceRe.exec(text)) !== null) {
    const amount = Number(m[1].replace(/,/g, ""));
    const currency = m[2].toUpperCase();
    if (!Number.isFinite(amount)) continue;
    const raw = m[0].trim();
    const key = `${currency}:${amount}`;
    if (!priceMap.has(key)) {
      priceMap.set(key, { raw, currency, amount });
    }
  }

  // Dates (ISO, slash, and Month DD, YYYY / DD Mon YYYY)
  const dateSet = new Set();
  const datePatterns = [
    /\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g,
    /\b\d{1,2}\/\d{1,2}\/\d{4}\b/g,
    /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/gi,
    /\b\d{1,2}[\s-]+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s,-]+\d{4}\b/gi,
  ];
  for (const re of datePatterns) {
    while ((m = re.exec(text)) !== null) {
      const normalized = normalizeDateString(m[0]);
      if (normalized) dateSet.add(normalized);
    }
  }

  return {
    emails: [...emailSet],
    prices: [...priceMap.values()],
    dates: [...dateSet].sort(),
  };
}

export function htmlToMarkdown(rawHtml, options = {}) {
  const { baseUrl = null, includeLinks = true, includeTables = true } = options;

  let html = String(rawHtml || "").replace(/<!--[\s\S]*?-->/g, "");
  html = stripPairedTags(html, [
    "head",
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "iframe",
    "object",
    "embed",
    "canvas",
  ]);

  // Extract body if full document
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
  if (bodyMatch) html = bodyMatch[1];

  // Strip navigation/chrome boilerplate unless doing so leaves empty text
  const withoutChrome = stripPairedTags(html, ["nav", "header", "footer", "aside", "form"]);
  if (stripTagsToText(withoutChrome).length >= 20) {
    html = withoutChrome;
  }

  // Replace tables with placeholders containing rendered GFM Markdown tables
  const placeholders = [];
  const tableBlocks = findBalancedTagBlocks(html, "table");
  if (tableBlocks.length > 0) {
    let rebuilt = "";
    let cursor = 0;
    for (const block of tableBlocks) {
      rebuilt += html.slice(cursor, block.start);
      if (includeTables) {
        const parsed = parseSingleTable(block.html, placeholders.length);
        const token = `__X402_MD_BLOCK_${placeholders.length}__`;
        placeholders.push(parsed ? `\n\n${tableToMarkdown(parsed)}\n\n` : "\n\n");
        rebuilt += `\n\n${token}\n\n`;
      } else {
        rebuilt += "\n\n";
      }
      cursor = block.end;
    }
    rebuilt += html.slice(cursor);
    html = rebuilt;
  }

  // Preserve <pre><code> blocks cleanly
  html = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_, inner) => {
    const codeText = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/^\n+|\n+$/g, "");
    const token = `__X402_MD_BLOCK_${placeholders.length}__`;
    placeholders.push(`\n\n\`\`\`\n${codeText}\n\`\`\`\n\n`);
    return `\n\n${token}\n\n`;
  });

  // Inline code
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_, inner) => {
    const code = stripTagsToText(inner);
    return code ? `\`${code}\`` : "";
  });

  // Headings
  html = html.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_, lvl, inner) => {
    const text = stripTagsToText(inner);
    return text ? `\n\n${"#".repeat(Number(lvl))} ${text}\n\n` : "\n\n";
  });

  // Links
  html = html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_, attrs, inner) => {
    const label = stripTagsToText(inner);
    const hrefAttr = getAttr(`<a ${attrs}>`, "href");
    const resolved = resolveHref(hrefAttr, baseUrl);
    if (!includeLinks || !resolved) return label;
    if (!label) return resolved;
    return `[${label}](${resolved})`;
  });

  // Emphasis & strong
  html = html.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_, _tag, inner) => {
    const text = stripTagsToText(inner);
    return text ? `**${text}**` : "";
  });
  html = html.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_, _tag, inner) => {
    const text = stripTagsToText(inner);
    return text ? `*${text}*` : "";
  });

  // Blockquotes
  html = html.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote\s*>/gi, (_, inner) => {
    const text = stripTagsToText(inner);
    return text ? `\n\n> ${text}\n\n` : "\n\n";
  });

  // Ordered lists
  html = html.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol\s*>/gi, (_, inner) => {
    let idx = 0;
    const items = [];
    inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi, (__, liInner) => {
      const text = stripTagsToText(liInner);
      if (text) {
        idx += 1;
        items.push(`${idx}. ${text}`);
      }
      return "";
    });
    return items.length ? `\n\n${items.join("\n")}\n\n` : "\n\n";
  });

  // Unordered lists
  html = html.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul\s*>/gi, (_, inner) => {
    const items = [];
    inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi, (__, liInner) => {
      const text = stripTagsToText(liInner);
      if (text) items.push(`- ${text}`);
      return "";
    });
    return items.length ? `\n\n${items.join("\n")}\n\n` : "\n\n";
  });

  // Standalone <li> fallback, <hr>, <br>, block boundaries
  html = html.replace(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi, (_, inner) => {
    const text = stripTagsToText(inner);
    return text ? `\n- ${text}\n` : "\n";
  });
  html = html.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  html = html.replace(/<br\s*\/?>/gi, "\n");
  html = html.replace(/<\/?(p|div|section|article|main|figure|figcaption|dl|dt|dd)\b[^>]*>/gi, "\n\n");

  // Strip remaining HTML tags
  html = html.replace(/<[^>]+>/g, "");
  html = decodeHtmlEntities(html);

  // Normalize whitespace line-by-line before re-inserting code/table blocks
  let md = html
    .replace(/\r\n/g, "\n")
    .replace(/\u00A0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  for (let i = 0; i < placeholders.length; i += 1) {
    md = md.replace(`__X402_MD_BLOCK_${i}__`, placeholders[i].trim());
  }

  return md.replace(/\n{3,}/g, "\n\n").trim();
}

export function extractPromptScanText(html) {
  const withoutNoise = stripPairedTags(String(html || ""), [
    "head",
    "script",
    "style",
    "noscript",
    "template",
    "svg",
  ]);
  const stripped = withoutNoise
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(?!\/?(?:tool_response|tool_call|function_call|function_response|system_prompt|system_instruction)\b)[a-zA-Z/!][^>]*>/g,
      " "
    );
  return decodeHtmlEntities(stripped)
    .replace(/\u00A0/g, " ")
    .replace(/[ \t\r\n]+/g, " ")
    .trim();
}

export function extractDocument(html, options = {}) {
  const { baseUrl = null, includeLinks = true, includeTables = true } = options;
  const meta = extractMetadata(html, baseUrl);
  const effectiveBase = meta.effectiveBase || baseUrl;
  const jsonLd = extractJsonLd(html);
  const tables = extractTables(html);
  const headings = extractHeadings(html);
  const links = extractLinks(html, effectiveBase);
  const markdown = htmlToMarkdown(html, {
    baseUrl: effectiveBase,
    includeLinks,
    includeTables,
  });

  // Plain text for entity extraction (preserve body + stripped chrome text except script/style)
  const visibleText = stripTagsToText(
    stripPairedTags(html, ["head", "script", "style", "noscript", "template", "svg"])
  );
  const entities = extractEntities(visibleText);
  const words = markdown ? markdown.split(/\s+/).filter(Boolean).length : 0;

  return {
    title: meta.title,
    canonical_url: meta.canonical_url,
    meta_description: meta.meta_description,
    language: meta.language,
    markdown,
    tables,
    headings,
    links,
    json_ld: jsonLd,
    entities,
    stats: {
      markdown_chars: markdown.length,
      word_count: words,
      table_count: tables.length,
      heading_count: headings.length,
      link_count: links.length,
      json_ld_count: jsonLd.length,
      email_count: entities.emails.length,
      price_count: entities.prices.length,
      date_count: entities.dates.length,
    },
  };
}
