const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";

const RESERVED_TLDS = new Set([
  "local",
  "localhost",
  "internal",
  "lan",
  "home",
  "corp",
  "intranet",
  "arpa",
  "localdomain",
]);

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function normalizeDomain(rawInput) {
  if (typeof rawInput !== "string") return null;
  let cleaned = rawInput.trim().toLowerCase();
  if (!cleaned) return null;

  // Strip protocol if provided
  cleaned = cleaned.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  // Strip userinfo if present
  if (cleaned.includes("@")) return null;
  // Strip path, query, fragment
  cleaned = cleaned.split(/[/?#]/)[0];
  // Strip port if present
  cleaned = cleaned.replace(/:\d+$/, "");
  // Strip trailing dot
  cleaned = cleaned.replace(/\.+$/, "");

  if (!cleaned || cleaned.length > 253 || !cleaned.includes(".")) return null;
  if (IPV4_RE.test(cleaned) || cleaned.includes(":")) return null;

  const labels = cleaned.split(".");
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (!LABEL_RE.test(label)) return null;
  }

  const tld = labels[labels.length - 1];
  if (!TLD_RE.test(tld) || RESERVED_TLDS.has(tld)) return null;

  return cleaned;
}

function unquoteTxtData(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed.startsWith('"')) return trimmed;
  // DNS TXT records can be split into multiple quoted chunks: "part1" "part2"
  const chunks = [];
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let match;
  while ((match = re.exec(trimmed)) !== null) {
    chunks.push(match[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  }
  return chunks.length > 0 ? chunks.join("") : trimmed.replace(/^"|"$/g, "");
}

function stripTrailingDot(host) {
  return String(host || "").trim().toLowerCase().replace(/\.+$/, "");
}

async function queryDoh(name, type, fetchImpl, timeoutMs) {
  const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("DoH timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/dns-json",
        "user-agent": "x402-data-worker/1.3 (+https://x402-data-worker.onrender.com)",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`DoH HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function extractAnswers(dohJson, expectedTypeCode) {
  const answers = Array.isArray(dohJson?.Answer) ? dohJson.Answer : [];
  return answers
    .filter((a) => !expectedTypeCode || a.type === expectedTypeCode)
    .map((a) => String(a.data || "").trim())
    .filter(Boolean);
}

function parseMxRecords(rawList) {
  return rawList
    .map((entry) => {
      const m = entry.match(/^(\d+)\s+(.+)$/);
      if (!m) return null;
      return {
        priority: Number(m[1]),
        exchange: stripTrailingDot(m[2]),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.priority - b.priority || a.exchange.localeCompare(b.exchange));
}

function parseSpf(txtRecords) {
  const spfRecords = txtRecords.filter((t) => /^v=spf1(?:\s|$)/i.test(t.trim()));
  if (spfRecords.length === 0) {
    return {
      present: false,
      record: null,
      record_count: 0,
      all_mechanism: null,
      includes: [],
      redirect: null,
    };
  }

  const primary = spfRecords[0].trim();
  const tokens = primary.split(/\s+/);
  const includes = [];
  let redirect = null;
  let allMechanism = null;

  for (const tok of tokens.slice(1)) {
    const lower = tok.toLowerCase();
    if (lower.startsWith("include:")) {
      includes.push(lower.slice("include:".length));
    } else if (lower.startsWith("redirect=")) {
      redirect = lower.slice("redirect=".length);
    } else if (/^[-~?+]?all$/.test(lower)) {
      allMechanism = lower === "all" ? "+all" : lower;
    }
  }

  return {
    present: true,
    record: primary,
    record_count: spfRecords.length,
    all_mechanism: allMechanism,
    includes,
    redirect,
  };
}

function parseDmarc(dmarcTxtRecords) {
  const dmarcRecords = dmarcTxtRecords.filter((t) => /^v=dmarc1\b/i.test(t.trim()));
  if (dmarcRecords.length === 0) {
    return {
      present: false,
      record: null,
      policy: null,
      subdomain_policy: null,
      pct: null,
      rua: [],
      ruf: [],
      adkim: null,
      aspf: null,
    };
  }

  const primary = dmarcRecords[0].trim();
  const tags = {};
  for (const part of primary.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key) tags[key] = val;
  }

  const policy = tags.p ? tags.p.toLowerCase() : null;
  const subdomainPolicy = tags.sp ? tags.sp.toLowerCase() : null;
  const pctNum = tags.pct !== undefined ? Number(tags.pct) : 100;
  const parseUriList = (v) =>
    v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];

  return {
    present: true,
    record: primary,
    policy,
    subdomain_policy: subdomainPolicy,
    pct: Number.isFinite(pctNum) ? pctNum : 100,
    rua: parseUriList(tags.rua),
    ruf: parseUriList(tags.ruf),
    adkim: tags.adkim ? tags.adkim.toLowerCase() : null,
    aspf: tags.aspf ? tags.aspf.toLowerCase() : null,
  };
}

function isCloudflareIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return false;
  const [a, b, c] = parts;
  if (a === 104 && b >= 16 && b <= 31) return true;
  if (a === 172 && b >= 64 && b <= 71) return true;
  if (a === 162 && (b === 158 || b === 159)) return true;
  if (a === 188 && b === 114 && c >= 96 && c <= 99) return true;
  if (a === 198 && b === 41 && c >= 128) return true;
  if (a === 173 && b === 245 && c >= 48 && c <= 63) return true;
  if (a === 103 && b === 21 && c >= 244 && c <= 247) return true;
  if (a === 141 && b === 101 && c >= 64 && c <= 127) return true;
  return false;
}

function detectProviders({ a, aaaa, mx, ns, txt, spf }) {
  const dnsSet = new Set();
  const emailSet = new Set();
  const hostingSet = new Set();

  for (const host of ns) {
    if (/\.ns\.cloudflare\.com$/i.test(host) || /\.cloudflare\.com$/i.test(host)) dnsSet.add("Cloudflare");
    if (/awsdns-\d+\.(?:com|net|org|co\.uk)$/i.test(host)) dnsSet.add("AWS Route53");
    if (/\.googledomains\.com$/i.test(host) || /^ns\d*\.google\.com$/i.test(host)) dnsSet.add("Google Cloud DNS");
    if (/\.vercel-dns\.com$/i.test(host)) dnsSet.add("Vercel");
    if (/\.netlify\.com$/i.test(host) || /\.nsone\.net$/i.test(host)) {
      if (/netlify/i.test(host)) dnsSet.add("Netlify");
    }
    if (/\.digitalocean\.com$/i.test(host)) dnsSet.add("DigitalOcean");
    if (/\.azure-dns\./i.test(host)) dnsSet.add("Azure DNS");
    if (/\.domaincontrol\.com$/i.test(host)) dnsSet.add("GoDaddy");
    if (/\.registrar-servers\.com$/i.test(host)) dnsSet.add("Namecheap");
  }

  const mxHosts = mx.map((m) => m.exchange);
  const spfIncludes = spf.includes || [];
  const emailSignals = [...mxHosts, ...spfIncludes];

  for (const sig of emailSignals) {
    if (/(?:^|\.)(?:google|googlemail)\.com$/i.test(sig) || sig === "_spf.google.com") {
      emailSet.add("Google Workspace");
    }
    if (/(?:^|\.)(?:mail\.protection\.outlook|protection\.outlook)\.com$/i.test(sig)) {
      emailSet.add("Microsoft 365");
    }
    if (/(?:^|\.)protonmail\.ch$/i.test(sig) || /(?:^|\.)proton\.me$/i.test(sig)) {
      emailSet.add("Proton");
    }
    if (/(?:^|\.)messagingengine\.com$/i.test(sig)) {
      emailSet.add("Fastmail");
    }
    if (/(?:^|\.)mx\.cloudflare\.net$/i.test(sig) || /(?:^|\.)cf-emailsecurity\.net$/i.test(sig)) {
      emailSet.add("Cloudflare");
    }
    if (/(?:^|\.)zoho(?:mail)?\.(?:com|eu|in)$/i.test(sig)) {
      emailSet.add("Zoho Mail");
    }
    if (/(?:^|\.)amazonses\.com$/i.test(sig) || /inbound-smtp\.[^.]+\.amazonaws\.com$/i.test(sig)) {
      emailSet.add("Amazon SES");
    }
    if (/(?:^|\.)sendgrid\.net$/i.test(sig)) {
      emailSet.add("SendGrid");
    }
    if (/(?:^|\.)mailgun\.org$/i.test(sig)) {
      emailSet.add("Mailgun");
    }
    if (/(?:^|\.)mtasv\.net$/i.test(sig)) {
      emailSet.add("Postmark");
    }
    if (/(?:^|\.)pphosted\.com$/i.test(sig)) {
      emailSet.add("Proofpoint");
    }
    if (/(?:^|\.)mimecast\.com$/i.test(sig)) {
      emailSet.add("Mimecast");
    }
  }

  for (const ip of a) {
    if (isCloudflareIpv4(ip)) hostingSet.add("Cloudflare");
    if (ip === "76.76.21.21" || ip.startsWith("76.76.21.") || ip.startsWith("216.198.79.")) {
      hostingSet.add("Vercel");
    }
    if (ip === "75.2.60.5" || ip === "99.83.190.102" || ip === "75.2.70.75" || ip === "99.83.231.61") {
      hostingSet.add("Netlify");
    }
    if (ip.startsWith("216.24.57.")) {
      hostingSet.add("Render");
    }
    if (
      ip === "185.199.108.153" ||
      ip === "185.199.109.153" ||
      ip === "185.199.110.153" ||
      ip === "185.199.111.153"
    ) {
      hostingSet.add("GitHub Pages");
    }
  }

  for (const ip6 of aaaa) {
    const low = ip6.toLowerCase();
    if (low.startsWith("2606:4700:")) hostingSet.add("Cloudflare");
    if (low.startsWith("2606:50c0:800")) hostingSet.add("GitHub Pages");
  }

  for (const record of txt) {
    if (/^vc-domain-verify=/i.test(record)) hostingSet.add("Vercel");
    if (/^netlify/i.test(record)) hostingSet.add("Netlify");
    if (/^_github-pages-challenge/i.test(record)) hostingSet.add("GitHub Pages");
  }

  const all = [...new Set([...dnsSet, ...emailSet, ...hostingSet])];
  return {
    dns: [...dnsSet],
    email: [...emailSet],
    hosting: [...hostingSet],
    all,
  };
}

function gradeEmailSecurity({ spf, dmarc, mx }) {
  let score = 0;
  const issues = [];

  if (!spf.present) {
    issues.push("Missing SPF (v=spf1) TXT record.");
  } else {
    if (spf.record_count > 1) {
      issues.push(`Multiple SPF records detected (${spf.record_count}); RFC 7208 treats this as PermError.`);
      score -= 15;
    }
    if (spf.all_mechanism === "-all") {
      score += 40;
    } else if (spf.all_mechanism === "~all") {
      score += 32;
    } else if (spf.all_mechanism === "?all") {
      score += 15;
      issues.push("SPF uses neutral '?all' mechanism instead of '~all' or '-all'.");
    } else if (spf.all_mechanism === "+all") {
      issues.push("SPF uses permissive '+all', allowing any server to spoof email.");
    } else if (spf.redirect) {
      score += 30;
    } else {
      score += 15;
      issues.push("SPF record does not end with an explicit '~all' or '-all' terminator.");
    }
  }

  if (!dmarc.present) {
    issues.push("Missing DMARC (_dmarc TXT) record.");
  } else {
    if (dmarc.policy === "reject") {
      score += 45;
    } else if (dmarc.policy === "quarantine") {
      score += 35;
    } else if (dmarc.policy === "none") {
      score += 15;
      issues.push("DMARC policy is monitoring-only (p=none); upgrade to p=quarantine or p=reject.");
    } else {
      issues.push("DMARC record lacks a valid policy (p=reject|quarantine|none).");
    }

    if (typeof dmarc.pct === "number" && dmarc.pct < 100) {
      score -= 5;
      issues.push(`DMARC enforcement percentage is partial (pct=${dmarc.pct}).`);
    }

    if (dmarc.rua.length > 0) {
      score += 10;
    } else {
      issues.push("DMARC record has no aggregate reporting address (rua=).");
    }
  }

  if (mx.length > 0 || (spf.all_mechanism === "-all" && dmarc.policy === "reject")) {
    score += 5;
  } else {
    issues.push("No MX records found for domain.");
  }

  const clamped = Math.max(0, Math.min(100, score));
  let grade = "F";
  if (clamped >= 90) grade = "A";
  else if (clamped >= 75) grade = "B";
  else if (clamped >= 55) grade = "C";
  else if (clamped >= 35) grade = "D";

  return {
    email_security_score: clamped,
    email_security_grade: grade,
    issues,
  };
}

export async function fetchDomainIntel(
  rawDomain,
  { fetchImpl = fetch, timeoutMs = 8000 } = {}
) {
  if (typeof rawDomain !== "string" || !rawDomain.trim()) {
    const err = new Error("Missing required 'domain' query parameter (e.g. ?domain=cloudflare.com).");
    err.status = 400;
    err.code = "missing_domain";
    throw err;
  }

  const domain = normalizeDomain(rawDomain);
  if (!domain) {
    const err = new Error(
      `Invalid public FQDN '${rawDomain}'. Supply a public domain name like 'cloudflare.com'.`
    );
    err.status = 400;
    err.code = "invalid_domain";
    throw err;
  }

  const started = Date.now();
  const queries = [
    { key: "A", name: domain, type: "A" },
    { key: "AAAA", name: domain, type: "AAAA" },
    { key: "MX", name: domain, type: "MX" },
    { key: "NS", name: domain, type: "NS" },
    { key: "TXT", name: domain, type: "TXT" },
    { key: "DMARC", name: `_dmarc.${domain}`, type: "TXT" },
  ];

  const settled = await Promise.allSettled(
    queries.map((q) => queryDoh(q.name, q.type, fetchImpl, timeoutMs))
  );

  const rawResults = {};
  const queryErrors = {};
  let succeededCount = 0;

  settled.forEach((res, idx) => {
    const key = queries[idx].key;
    if (res.status === "fulfilled") {
      rawResults[key] = res.value;
      succeededCount += 1;
    } else {
      queryErrors[key] = res.reason?.message || String(res.reason);
    }
  });

  if (succeededCount === 0) {
    const err = new Error("Cloudflare DNS-over-HTTPS queries failed.");
    err.status = 502;
    err.code = "doh_fetch_failed";
    throw err;
  }

  const a = extractAnswers(rawResults.A, 1);
  const aaaa = extractAnswers(rawResults.AAAA, 28);
  const mx = parseMxRecords(extractAnswers(rawResults.MX, 15));
  const ns = extractAnswers(rawResults.NS, 2).map(stripTrailingDot);
  const txt = extractAnswers(rawResults.TXT, 16).map(unquoteTxtData);
  const dmarcTxt = extractAnswers(rawResults.DMARC, 16).map(unquoteTxtData);

  const apexKeys = ["A", "AAAA", "MX", "NS", "TXT"];
  const apexStatuses = apexKeys
    .map((k) => rawResults[k]?.Status)
    .filter((s) => typeof s === "number");
  const allApexNxdomain = apexStatuses.length > 0 && apexStatuses.every((s) => s === 3);
  const hasAnyApexRecord = a.length > 0 || aaaa.length > 0 || mx.length > 0 || ns.length > 0 || txt.length > 0;

  if (allApexNxdomain && !hasAnyApexRecord) {
    const err = new Error(`Domain '${domain}' does not exist (NXDOMAIN).`);
    err.status = 404;
    err.code = "domain_not_found";
    throw err;
  }

  const spf = parseSpf(txt);
  const dmarc = parseDmarc(dmarcTxt);
  const providers = detectProviders({ a, aaaa, mx, ns, txt, spf });
  const { email_security_score, email_security_grade, issues } = gradeEmailSecurity({
    spf,
    dmarc,
    mx,
  });

  return {
    domain,
    dns: {
      a,
      aaaa,
      mx,
      ns,
      txt,
      dmarc_txt: dmarcTxt,
      has_ipv6: aaaa.length > 0,
    },
    email_security: {
      grade: email_security_grade,
      score: email_security_score,
      spf,
      dmarc,
      issues,
    },
    email_security_grade,
    email_security_score,
    issues,
    providers,
    ...(Object.keys(queryErrors).length > 0 ? { query_errors: queryErrors } : {}),
    timestamp: new Date().toISOString(),
    elapsed_ms: Date.now() - started,
  };
}
