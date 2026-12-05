import { decodeHtmlEntities } from "./html-extract.mjs";

function unwrapCdata(raw) {
  if (!raw) return "";
  return String(raw).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function stripHtml(raw) {
  return decodeHtmlEntities(
    unwrapCdata(raw)
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\u00A0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function firstTagText(xml, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(":", "\\:");
    const re = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}\\s*>`, "i");
    const m = xml.match(re);
    if (m) {
      const val = stripHtml(m[1]);
      if (val) return val;
    }
  }
  return null;
}

function allTagTexts(xml, tagName) {
  const escaped = tagName.replace(":", "\\:");
  const re = new RegExp(`<${escaped}\\b([^>]*)>([\\s\\S]*?)<\\/${escaped}\\s*>`, "gi");
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    const txt = stripHtml(m[2]);
    if (txt) out.push(txt);
    else {
      const term = m[1].match(/\bterm\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (term) out.push(decodeHtmlEntities(term[1] ?? term[2] ?? "").trim());
    }
  }
  return [...new Set(out.filter(Boolean))];
}

function extractAtomLink(xml, baseUrl) {
  const links = xml.match(/<link\b[^>]*>/gi) || [];
  let fallback = null;
  for (const tag of links) {
    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!hrefMatch) continue;
    const href = decodeHtmlEntities(hrefMatch[1] ?? hrefMatch[2] ?? "").trim();
    const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const rel = (relMatch ? relMatch[1] ?? relMatch[2] : "alternate").toLowerCase();
    const resolved = resolveSafe(href, baseUrl);
    if (rel === "alternate" && resolved) return resolved;
    if (!fallback && resolved) fallback = resolved;
  }
  return fallback;
}

function resolveSafe(raw, baseUrl) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!baseUrl) return trimmed;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

function toIsoDate(raw) {
  if (!raw) return null;
  const parsed = Date.parse(raw.trim());
  if (!Number.isFinite(parsed)) return raw.trim();
  return new Date(parsed).toISOString();
}

export function parseFeed(rawText, { url = null, finalUrl = null, limit = 25 } = {}) {
  const maxItems = Math.max(1, Math.min(100, Number(limit) || 25));
  const baseUrl = finalUrl || url || null;
  const trimmed = String(rawText || "").trim();

  // 1. JSON Feed 1.0 / 1.1
  if (trimmed.startsWith("{")) {
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new Error("Feed starts with '{' but is not valid JSON Feed.");
    }
    if (!Array.isArray(data?.items)) {
      throw new Error("JSON payload is not a valid JSON Feed (missing 'items' array).");
    }
    const items = data.items.slice(0, maxItems).map((it) => ({
      id: it.id ? String(it.id) : it.url || null,
      title: it.title ? String(it.title).trim() : null,
      link: resolveSafe(it.url || it.external_url || null, baseUrl),
      published_at: toIsoDate(it.date_published || it.date_modified || null),
      author:
        it.authors?.[0]?.name ||
        it.author?.name ||
        (typeof it.author === "string" ? it.author : null),
      categories: Array.isArray(it.tags) ? it.tags.map(String) : [],
      summary: it.summary ? stripHtml(it.summary) : it.content_text ? String(it.content_text).slice(0, 400) : it.content_html ? stripHtml(it.content_html).slice(0, 400) : null,
      content_text: it.content_text ? String(it.content_text) : it.content_html ? stripHtml(it.content_html) : null,
    }));

    return {
      feed_type: "json_feed",
      url,
      final_url: finalUrl || url,
      title: data.title || null,
      link: resolveSafe(data.home_page_url || data.feed_url || null, baseUrl),
      description: data.description || null,
      updated_at: items[0]?.published_at || null,
      total_items_found: data.items.length,
      item_count: items.length,
      items,
    };
  }

  // 2. Atom 1.0 (<feed ...><entry>...)
  if (/<feed\b/i.test(trimmed) && (/<entry\b/i.test(trimmed) || /xmlns=["'][^"']*Atom/i.test(trimmed))) {
    const headerPart = trimmed.split(/<entry\b/i)[0] || trimmed;
    const entryMatches = trimmed.match(/<entry\b[^>]*>[\s\S]*?<\/entry\s*>/gi) || [];
    const items = entryMatches.slice(0, maxItems).map((entry) => {
      const authorBlock = entry.match(/<author\b[^>]*>([\s\S]*?)<\/author\s*>/i);
      const author = authorBlock ? firstTagText(authorBlock[1], ["name", "email"]) : firstTagText(entry, ["dc:creator"]);
      const summary = firstTagText(entry, ["summary"]);
      const content = firstTagText(entry, ["content"]);
      return {
        id: firstTagText(entry, ["id"]),
        title: firstTagText(entry, ["title"]),
        link: extractAtomLink(entry, baseUrl) || resolveSafe(firstTagText(entry, ["link"]), baseUrl),
        published_at: toIsoDate(firstTagText(entry, ["published", "updated", "dc:date"])),
        author,
        categories: allTagTexts(entry, "category"),
        summary: summary || (content ? content.slice(0, 400) : null),
        content_text: content || summary || null,
      };
    });

    return {
      feed_type: "atom",
      url,
      final_url: finalUrl || url,
      title: firstTagText(headerPart, ["title"]),
      link: extractAtomLink(headerPart, baseUrl),
      description: firstTagText(headerPart, ["subtitle", "tagline"]),
      updated_at: toIsoDate(firstTagText(headerPart, ["updated"])) || items[0]?.published_at || null,
      total_items_found: entryMatches.length,
      item_count: items.length,
      items,
    };
  }

  // 3. RSS 2.0 / RSS 1.0 (<rss ...><channel><item>...)
  if (/<rss\b/i.test(trimmed) || /<rdf:RDF\b/i.test(trimmed) || /<channel\b/i.test(trimmed)) {
    const headerPart = trimmed.split(/<item\b/i)[0] || trimmed;
    const itemMatches = trimmed.match(/<item\b[^>]*>[\s\S]*?<\/item\s*>/gi) || [];
    const items = itemMatches.slice(0, maxItems).map((item) => {
      const desc = firstTagText(item, ["description"]);
      const contentEncoded = firstTagText(item, ["content:encoded"]);
      const linkRaw = firstTagText(item, ["link"]);
      const encMatch = item.match(/<enclosure\b([^>]*)\/?>/i);
      let enclosure = null;
      if (encMatch) {
        const encUrl = encMatch[1].match(/\burl\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        const encType = encMatch[1].match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        if (encUrl) {
          enclosure = {
            url: resolveSafe(decodeHtmlEntities(encUrl[1] ?? encUrl[2] ?? ""), baseUrl),
            type: encType ? encType[1] ?? encType[2] : null,
          };
        }
      }
      return {
        id: firstTagText(item, ["guid"]) || resolveSafe(linkRaw, baseUrl),
        title: firstTagText(item, ["title"]),
        link: resolveSafe(linkRaw, baseUrl),
        published_at: toIsoDate(firstTagText(item, ["pubDate", "dc:date", "published", "updated"])),
        author: firstTagText(item, ["dc:creator", "author"]),
        categories: allTagTexts(item, "category"),
        summary: desc ? desc.slice(0, 500) : contentEncoded ? contentEncoded.slice(0, 500) : null,
        content_text: contentEncoded || desc || null,
        ...(enclosure ? { enclosure } : {}),
      };
    });

    return {
      feed_type: "rss",
      url,
      final_url: finalUrl || url,
      title: firstTagText(headerPart, ["title"]),
      link: resolveSafe(firstTagText(headerPart, ["link"]), baseUrl),
      description: firstTagText(headerPart, ["description"]),
      updated_at:
        toIsoDate(firstTagText(headerPart, ["lastBuildDate", "pubDate"])) ||
        items[0]?.published_at ||
        null,
      total_items_found: itemMatches.length,
      item_count: items.length,
      items,
    };
  }

  throw new Error("Response is not a recognized RSS 2.0, Atom 1.0, or JSON Feed document.");
}
