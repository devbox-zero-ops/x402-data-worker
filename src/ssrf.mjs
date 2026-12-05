const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "instance-data",
  "instance-data.ec2.internal",
]);

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".corp",
  ".intranet",
  ".private",
];

export class SsrfBlockedError extends Error {
  constructor(message, code = "ssrf_blocked") {
    super(message);
    this.name = "SsrfBlockedError";
    this.code = code;
    this.status = 400;
  }
}

function parseIpv4Dotted(host) {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    octets.push(val);
  }
  return octets;
}

function parseLegacyIpv4(host) {
  // Catches octal (0177.0.0.1), hex (0x7f000001), decimal (2130706433), shorthand (127.1)
  if (!/^[0-9a-fx.]+$/i.test(host)) return null;
  const parts = host.split(".");
  if (parts.length < 1 || parts.length > 4) return null;

  const parsePart = (p) => {
    if (!p) return null;
    if (/^0x[0-9a-f]+$/i.test(p)) return Number.parseInt(p.slice(2), 16);
    if (/^0[0-7]+$/.test(p)) return Number.parseInt(p, 8);
    if (/^\d+$/.test(p)) return Number.parseInt(p, 10);
    return null;
  };

  const nums = parts.map(parsePart);
  if (nums.some((n) => n === null || !Number.isFinite(n) || n < 0)) return null;

  let ipInt;
  if (nums.length === 1) {
    if (nums[0] > 0xffffffff) return null;
    ipInt = nums[0] >>> 0;
  } else if (nums.length === 2) {
    if (nums[0] > 255 || nums[1] > 0xffffff) return null;
    ipInt = ((nums[0] << 24) | nums[1]) >>> 0;
  } else if (nums.length === 3) {
    if (nums[0] > 255 || nums[1] > 255 || nums[2] > 0xffff) return null;
    ipInt = ((nums[0] << 24) | (nums[1] << 16) | nums[2]) >>> 0;
  } else {
    if (nums.some((n) => n > 255)) return null;
    ipInt = ((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0;
  }

  return [(ipInt >>> 24) & 0xff, (ipInt >>> 16) & 0xff, (ipInt >>> 8) & 0xff, ipInt & 0xff];
}

export function isBlockedIpv4Octets([a, b, c, d]) {
  if (a === 0) return "0.0.0.0/8 unspecified network";
  if (a === 10) return "10.0.0.0/8 private RFC1918 network";
  if (a === 100 && b >= 64 && b <= 127) return "100.64.0.0/10 shared CGNAT space";
  if (a === 127) return "127.0.0.0/8 loopback address";
  if (a === 169 && b === 254) return "169.254.0.0/16 link-local / cloud metadata address";
  if (a === 172 && b >= 16 && b <= 31) return "172.16.0.0/12 private RFC1918 network";
  if (a === 192 && b === 0 && c === 0) return "192.0.0.0/24 IETF protocol assignments";
  if (a === 192 && b === 0 && c === 2) return "192.0.2.0/24 TEST-NET-1";
  if (a === 192 && b === 88 && c === 99) return "192.88.99.0/24 6to4 relay anycast";
  if (a === 192 && b === 168) return "192.168.0.0/16 private RFC1918 network";
  if (a === 198 && (b === 18 || b === 19)) return "198.18.0.0/15 benchmarking network";
  if (a === 198 && b === 51 && c === 100) return "198.51.100.0/24 TEST-NET-2";
  if (a === 203 && b === 0 && c === 113) return "203.0.113.0/24 TEST-NET-3";
  if (a >= 224 && a <= 239) return "224.0.0.0/4 multicast address";
  if (a >= 240) return "240.0.0.0/4 reserved / broadcast address";
  if (a === 255 && b === 255 && c === 255 && d === 255) return "255.255.255.255 broadcast";
  return null;
}

function parseIpv6Groups(rawHost) {
  let addr = rawHost.toLowerCase();
  if (addr.startsWith("[") && addr.endsWith("]")) {
    addr = addr.slice(1, -1);
  }
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);
  if (!addr.includes(":")) return null;

  // Handle embedded IPv4 suffix (e.g., ::ffff:127.0.0.1)
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseIpv4Dotted(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = addr.split("::");
  if (parts.length > 2) return null;

  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const missing = parts.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (parts.length === 1 && left.length !== 8)) return null;

  const full = [...left, ...Array(missing).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups = [];
  for (const hex of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(hex)) return null;
    groups.push(Number.parseInt(hex, 16));
  }
  return groups;
}

export function isBlockedIpv6Groups(g) {
  const allZero = g.every((x) => x === 0);
  if (allZero) return "::/128 unspecified IPv6 address";

  const isLoopback = g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
  if (isLoopback) return "::1/128 IPv6 loopback address";

  if ((g[0] & 0xfe00) === 0xfc00) return "fc00::/7 IPv6 unique local address";
  if ((g[0] & 0xffc0) === 0xfe80) return "fe80::/10 IPv6 link-local address";
  if ((g[0] & 0xffc0) === 0xfec0) return "fec0::/10 IPv6 deprecated site-local address";
  if ((g[0] & 0xff00) === 0xff00) return "ff00::/8 IPv6 multicast address";
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return "100::/64 discard prefix";
  if (g[0] === 0x2001 && g[1] === 0x0db8) return "2001:db8::/32 documentation prefix";

  // IPv4-mapped ::ffff:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const octets = [(g[6] >>> 8) & 0xff, g[6] & 0xff, (g[7] >>> 8) & 0xff, g[7] & 0xff];
    const reason = isBlockedIpv4Octets(octets);
    if (reason) return `IPv4-mapped IPv6 (${reason})`;
  }

  // IPv4-compatible ::/96 (deprecated)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    const octets = [(g[6] >>> 8) & 0xff, g[6] & 0xff, (g[7] >>> 8) & 0xff, g[7] & 0xff];
    const reason = isBlockedIpv4Octets(octets);
    if (reason) return `IPv4-compatible IPv6 (${reason})`;
  }

  // NAT64 well-known prefix 64:ff9b::/96
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    const octets = [(g[6] >>> 8) & 0xff, g[6] & 0xff, (g[7] >>> 8) & 0xff, g[7] & 0xff];
    const reason = isBlockedIpv4Octets(octets);
    if (reason) return `NAT64 embedded IPv4 (${reason})`;
  }

  // 6to4 2002::/16
  if (g[0] === 0x2002) {
    const octets = [(g[1] >>> 8) & 0xff, g[1] & 0xff, (g[2] >>> 8) & 0xff, g[2] & 0xff];
    const reason = isBlockedIpv4Octets(octets);
    if (reason) return `6to4 embedded IPv4 (${reason})`;
  }

  return null;
}

export function assertSafePublicUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new SsrfBlockedError("Missing or empty URL.", "invalid_url");
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfBlockedError("Invalid URL syntax.", "invalid_url");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError(
      `Unsupported URL protocol '${parsed.protocol}'. Only http: and https: are allowed.`,
      "blocked_protocol"
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("Credentials in URLs are not permitted.", "blocked_credentials");
  }

  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.replace(/\.+$/, "");
  if (!host) {
    throw new SsrfBlockedError("URL hostname is empty.", "invalid_url");
  }

  if (BLOCKED_HOSTNAMES.has(host)) {
    throw new SsrfBlockedError(`Blocked internal/loopback hostname '${host}'.`, "blocked_hostname");
  }

  for (const suffix of BLOCKED_SUFFIXES) {
    if (host.endsWith(suffix)) {
      throw new SsrfBlockedError(`Blocked internal hostname suffix '${suffix}'.`, "blocked_hostname");
    }
  }

  // IPv6 literal
  if (host.includes(":") || (host.startsWith("[") && host.endsWith("]"))) {
    const groups = parseIpv6Groups(host);
    if (!groups) {
      throw new SsrfBlockedError("Malformed IPv6 literal.", "invalid_ip");
    }
    const reason = isBlockedIpv6Groups(groups);
    if (reason) {
      throw new SsrfBlockedError(`Blocked IPv6 destination: ${reason}.`, "blocked_ip");
    }
    return parsed;
  }

  // IPv4 literal (dotted or legacy decimal/octal/hex/shorthand)
  const ipv4 = parseIpv4Dotted(host) || parseLegacyIpv4(host);
  if (ipv4) {
    const reason = isBlockedIpv4Octets(ipv4);
    if (reason) {
      throw new SsrfBlockedError(`Blocked IPv4 destination: ${reason}.`, "blocked_ip");
    }
    return parsed;
  }

  // Require at least one dot for public DNS names (blocks single-label internal hostnames like http://intranet/)
  if (!host.includes(".")) {
    throw new SsrfBlockedError(`Blocked single-label non-public hostname '${host}'.`, "blocked_hostname");
  }

  return parsed;
}

async function readResponseWithLimit(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes > maxBytes) {
      throw new SsrfBlockedError(`Upstream response exceeded limit of ${maxBytes} bytes.`, "response_too_large");
    }
    return { text, bytes };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new SsrfBlockedError(`Upstream response exceeded limit of ${maxBytes} bytes.`, "response_too_large");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(merged),
    bytes: totalBytes,
  };
}

export async function safeFetchHtml(rawUrl, options = {}) {
  const {
    fetchImpl = fetch,
    timeoutMs = 10000,
    maxBytes = 2 * 1024 * 1024,
    maxRedirects = 5,
    userAgent = "x402-data-worker/1.2 (+https://x402-data-worker.onrender.com)",
    accept = "text/html,application/xhtml+xml,application/rss+xml,application/atom+xml,application/feed+json,application/xml,text/xml,text/plain;q=0.9,*/*;q=0.1",
    allowFeeds = false,
  } = options;

  let currentUrl = assertSafePublicUrl(rawUrl);
  let redirects = 0;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Upstream fetch timeout")), timeoutMs);

    let response;
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": userAgent,
          accept,
          "accept-language": "en-US,en;q=0.9",
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err?.name === "AbortError" || /timeout/i.test(String(err?.message || ""));
      const error = new Error(isAbort ? `Upstream fetch timed out after ${timeoutMs}ms.` : `Upstream fetch failed: ${err?.message || err}`);
      error.status = isAbort ? 504 : 502;
      error.code = isAbort ? "upstream_timeout" : "upstream_fetch_failed";
      throw error;
    }

    // Handle 3xx redirects safely
    if (response.status >= 300 && response.status < 400) {
      clearTimeout(timer);
      const location = response.headers.get("location");
      if (!location) {
        const error = new Error(`Upstream returned ${response.status} redirect without Location header.`);
        error.status = 502;
        error.code = "invalid_redirect";
        throw error;
      }
      redirects += 1;
      if (redirects > maxRedirects) {
        const error = new Error(`Too many redirects (>${maxRedirects}).`);
        error.status = 502;
        error.code = "too_many_redirects";
        throw error;
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertSafePublicUrl(nextUrl);
      continue;
    }

    try {
      const contentLength = Number(response.headers.get("content-length") || "0");
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new SsrfBlockedError(`Upstream content-length (${contentLength}) exceeded limit (${maxBytes}).`, "response_too_large");
      }

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      const allowedBase =
        !contentType ||
        contentType.includes("text/html") ||
        contentType.includes("application/xhtml") ||
        contentType.includes("text/plain") ||
        contentType.includes("application/xml") ||
        contentType.includes("text/xml") ||
        contentType.includes("+xml");
      const allowedFeed =
        allowFeeds &&
        (contentType.includes("application/feed+json") ||
          contentType.includes("application/json") ||
          contentType.includes("rss") ||
          contentType.includes("atom"));
      if (!allowedBase && !allowedFeed) {
        const error = new Error(`Unsupported upstream content-type '${contentType}'. Expected HTML, XML/RSS, or text.`);
        error.status = 422;
        error.code = "unsupported_content_type";
        throw error;
      }

      const { text, bytes } = await readResponseWithLimit(response, maxBytes);
      const responseHeaders = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key.toLowerCase()] = value;
      });
      return {
        status: response.status,
        ok: response.ok,
        finalUrl: currentUrl.toString(),
        contentType: response.headers.get("content-type") || "text/html",
        headers: responseHeaders,
        html: text,
        bytes,
        redirects,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
