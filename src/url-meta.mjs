import { decodeHtmlEntities, extractDocument } from "./html-extract.mjs";

function getAttr(tagString, attrName) {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`,
    "i"
  );
  const m = tagString.match(re);
  if (!m) return null;
  return decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "").trim();
}

function resolveUrl(raw, baseUrl) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^javascript:/i.test(trimmed) || /^data:/i.test(trimmed)) return null;
  if (!baseUrl) return trimmed;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

export function extractUrlMeta(html, { url, finalUrl, status = 200, bytes = 0, redirects = 0 } = {}) {
  const effectiveBase = finalUrl || url || null;
  const doc = extractDocument(html || "", {
    baseUrl: effectiveBase,
    includeLinks: true,
    includeTables: false,
  });

  const openGraph = {};
  const twitterCard = {};
  let author = null;
  let robots = null;
  let themeColor = null;
  let charset = null;
  let keywords = [];

  const metaTags = String(html || "").match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const cs = getAttr(tag, "charset");
    if (cs && !charset) charset = cs;

    const prop = (getAttr(tag, "property") || "").toLowerCase();
    const name = (getAttr(tag, "name") || "").toLowerCase();
    const content = getAttr(tag, "content");
    if (!content) continue;

    if (prop.startsWith("og:")) {
      const key = prop.slice(3);
      openGraph[key] = key === "image" || key === "url" ? resolveUrl(content, effectiveBase) || content : content;
    } else if (name.startsWith("twitter:") || prop.startsWith("twitter:")) {
      const key = (name || prop).slice(8);
      twitterCard[key] = key === "image" ? resolveUrl(content, effectiveBase) || content : content;
    } else if (name === "author" && !author) {
      author = content;
    } else if (name === "robots" && !robots) {
      robots = content;
    } else if (name === "theme-color" && !themeColor) {
      themeColor = content;
    } else if (name === "keywords" && keywords.length === 0) {
      keywords = content
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 30);
    }
  }

  let favicon = null;
  const feeds = [];
  const linkTags = String(html || "").match(/<link\b[^>]*>/gi) || [];
  for (const tag of linkTags) {
    const rel = (getAttr(tag, "rel") || "").toLowerCase();
    const href = getAttr(tag, "href");
    const type = (getAttr(tag, "type") || "").toLowerCase();
    const title = getAttr(tag, "title");
    if (!href) continue;

    if (!favicon && /\b(icon|shortcut icon|apple-touch-icon)\b/.test(rel)) {
      favicon = resolveUrl(href, effectiveBase);
    }
    if (
      rel.includes("alternate") &&
      (type.includes("rss") || type.includes("atom") || type.includes("feed+json") || type.includes("xml"))
    ) {
      const resolved = resolveUrl(href, effectiveBase);
      if (resolved) {
        feeds.push({
          title: title || null,
          type: type || "application/rss+xml",
          url: resolved,
        });
      }
    }
  }

  if (!favicon && effectiveBase) {
    try {
      favicon = new URL("/favicon.ico", effectiveBase).toString();
    } catch {
      favicon = null;
    }
  }

  const imageCount = (String(html || "").match(/<img\b[^>]*>/gi) || []).length;

  return {
    url: url || finalUrl || null,
    final_url: finalUrl || url || null,
    status,
    title: doc.title || openGraph.title || twitterCard.title || null,
    description: doc.meta_description || openGraph.description || twitterCard.description || null,
    canonical_url: doc.canonical_url || openGraph.url || null,
    favicon,
    language: doc.language || null,
    charset,
    author,
    robots,
    theme_color: themeColor,
    keywords,
    open_graph: openGraph,
    twitter_card: twitterCard,
    feeds,
    json_ld: doc.json_ld,
    headings_preview: doc.headings.slice(0, 12),
    stats: {
      bytes_fetched: bytes,
      redirects,
      word_count: doc.stats.word_count,
      heading_count: doc.stats.heading_count,
      link_count: doc.stats.link_count,
      image_count: imageCount,
      feed_count: feeds.length,
      json_ld_count: doc.stats.json_ld_count,
    },
  };
}
