const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,213}$/i;
const PYPI_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

const POPULAR_PACKAGES = Object.freeze({
  npm: Object.freeze([
    "lodash",
    "express",
    "react",
    "react-dom",
    "axios",
    "chalk",
    "commander",
    "typescript",
    "webpack",
    "next",
    "dotenv",
    "ethers",
    "viem",
    "eslint",
    "prettier",
    "zod",
    "uuid",
    "moment",
    "dayjs",
    "inquirer",
    "yargs",
    "jsonwebtoken",
    "mongoose",
    "sequelize",
    "prisma",
    "socket.io",
    "tailwindcss",
    "vite",
    "esbuild",
    "jest",
    "vitest",
    "playwright",
    "puppeteer",
    "openai",
    "anthropic",
    "langchain",
    "cors",
    "helmet",
    "multer",
    "redis",
    "ioredis",
    "semver",
    "glob",
    "minimist",
    "debug",
    "cheerio",
    "marked",
    "yaml",
    "ws",
    "fastify",
  ]),
  pypi: Object.freeze([
    "requests",
    "numpy",
    "pandas",
    "scipy",
    "matplotlib",
    "scikit-learn",
    "torch",
    "tensorflow",
    "flask",
    "django",
    "fastapi",
    "pydantic",
    "uvicorn",
    "sqlalchemy",
    "pytest",
    "pillow",
    "cryptography",
    "boto3",
    "pyyaml",
    "urllib3",
    "httpx",
    "aiohttp",
    "beautifulsoup4",
    "lxml",
    "selenium",
    "playwright",
    "openai",
    "anthropic",
    "langchain",
    "celery",
    "redis",
    "psycopg2",
    "click",
    "typer",
    "rich",
    "black",
    "ruff",
    "mypy",
    "setuptools",
    "wheel",
    "packaging",
    "certifi",
    "idna",
    "colorama",
    "tqdm",
    "jinja2",
    "werkzeug",
    "gunicorn",
    "paramiko",
    "stripe",
  ]),
});

export function normalizeEcosystem(rawEco) {
  if (rawEco === null || rawEco === undefined || String(rawEco).trim() === "") {
    return "npm";
  }
  const key = String(rawEco).trim().toLowerCase();
  if (key === "npm" || key === "node" || key === "nodejs") return "npm";
  if (key === "pypi" || key === "python" || key === "pip") return "pypi";
  return null;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

export function detectTyposquatWarnings(name, ecosystem) {
  const lower = name.toLowerCase();
  const baseName = lower.startsWith("@") ? lower.split("/")[1] || lower : lower;
  const stripped = baseName.replace(/[-_.]/g, "");
  const popularList = POPULAR_PACKAGES[ecosystem] || [];
  const popularSet = new Set(popularList);
  if (popularSet.has(lower) || popularSet.has(baseName)) {
    return [];
  }

  const warnings = [];
  for (const target of popularList) {
    const targetStripped = target.replace(/[-_.]/g, "");
    if (stripped === targetStripped && baseName !== target) {
      warnings.push(
        `Possible delimiter-confusion typosquat of popular ${ecosystem} package '${target}'.`
      );
      continue;
    }

    const dist = levenshtein(baseName, target);
    if (dist === 1 && target.length >= 4) {
      warnings.push(
        `Possible typosquat of popular ${ecosystem} package '${target}' (edit distance 1).`
      );
    } else if (dist === 2 && target.length >= 7 && baseName[0] === target[0]) {
      warnings.push(
        `Possible typosquat of popular ${ecosystem} package '${target}' (edit distance 2).`
      );
    }

    if (warnings.length >= 3) break;
  }

  return warnings;
}

function cleanRepoUrl(raw) {
  if (!raw) return null;
  let url = typeof raw === "string" ? raw.trim() : typeof raw?.url === "string" ? raw.url.trim() : "";
  if (!url) return null;
  url = url.replace(/^git\+/, "").replace(/\.git$/i, "");
  if (url.startsWith("git://")) {
    url = `https://${url.slice(6)}`;
  } else if (url.startsWith("ssh://git@github.com/")) {
    url = `https://github.com/${url.slice("ssh://git@github.com/".length)}`;
  } else if (url.startsWith("git@github.com:")) {
    url = `https://github.com/${url.slice("git@github.com:".length)}`;
  } else if (/^github:[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/i.test(url)) {
    url = `https://github.com/${url.slice("github:".length)}`;
  }
  return /^https?:\/\//i.test(url) ? url : null;
}

function normalizeLicense(raw) {
  if (!raw) return null;
  if (typeof raw === "object" && typeof raw.type === "string") {
    return raw.type.trim() || null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toUpperCase() === "UNKNOWN") return null;
  if (trimmed.length <= 80 && !trimmed.includes("\n")) return trimmed;
  const firstLine = trimmed.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() || "";
  return firstLine ? firstLine.slice(0, 80) : null;
}

function extractPypiLicense(info) {
  const direct = normalizeLicense(info?.license_expression) || normalizeLicense(info?.license);
  if (direct) return direct;
  const classifiers = Array.isArray(info?.classifiers) ? info.classifiers : [];
  const lic = classifiers.find((c) => typeof c === "string" && c.startsWith("License :: "));
  if (!lic) return null;
  const parts = lic.split(" :: ");
  return parts[parts.length - 1]?.trim() || null;
}

function extractPypiRepoUrl(info) {
  const urls = info?.project_urls && typeof info.project_urls === "object" ? info.project_urls : {};
  const preferredKeys = ["source", "source code", "repository", "code", "github", "homepage", "home"];
  const lowerMap = new Map(
    Object.entries(urls).map(([k, v]) => [String(k).trim().toLowerCase(), v])
  );
  for (const key of preferredKeys) {
    if (lowerMap.has(key)) {
      const cleaned = cleanRepoUrl(lowerMap.get(key));
      if (cleaned) return cleaned;
    }
  }
  for (const val of Object.values(urls)) {
    if (typeof val === "string" && /github\.com|gitlab\.com|bitbucket\.org/i.test(val)) {
      const cleaned = cleanRepoUrl(val);
      if (cleaned) return cleaned;
    }
  }
  return cleanRepoUrl(info?.home_page);
}

function extractSeverity(vuln) {
  const dbSev = String(vuln?.database_specific?.severity || "").trim().toUpperCase();
  if (dbSev === "CRITICAL") return "critical";
  if (dbSev === "HIGH") return "high";
  if (dbSev === "MODERATE" || dbSev === "MEDIUM") return "medium";
  if (dbSev === "LOW") return "low";

  const sevList = Array.isArray(vuln?.severity) ? vuln.severity : [];
  for (const item of sevList) {
    const scoreText = String(item?.score || "");
    const numeric = Number(scoreText);
    if (Number.isFinite(numeric)) {
      if (numeric >= 9.0) return "critical";
      if (numeric >= 7.0) return "high";
      if (numeric >= 4.0) return "medium";
      return "low";
    }
    if (/\/C:H\/I:H\/A:H/i.test(scoreText)) return "critical";
    if (/\/[CIA]:H/i.test(scoreText)) return "high";
    if (/\/[CIA]:L/i.test(scoreText)) return "medium";
  }
  return "unknown";
}

function extractFixedVersion(vuln, packageName) {
  const affected = Array.isArray(vuln?.affected) ? vuln.affected : [];
  const lowerPkg = packageName.toLowerCase();
  const matching = affected.filter(
    (a) => String(a?.package?.name || "").toLowerCase() === lowerPkg
  );
  const targets = matching.length > 0 ? matching : affected;

  const fixedSet = [];
  for (const aff of targets) {
    const ranges = Array.isArray(aff?.ranges) ? aff.ranges : [];
    for (const r of ranges) {
      const events = Array.isArray(r?.events) ? r.events : [];
      for (const ev of events) {
        if (typeof ev?.fixed === "string" && ev.fixed.trim() && !fixedSet.includes(ev.fixed.trim())) {
          fixedSet.push(ev.fixed.trim());
        }
      }
    }
  }

  return fixedSet.length > 0 ? fixedSet[0] : null;
}

function parseOsvVulns(rawOsv, packageName) {
  const vulns = Array.isArray(rawOsv?.vulns) ? rawOsv.vulns : [];
  const rank = { critical: 4, high: 3, medium: 2, low: 1, unknown: 0 };

  const mapped = vulns.map((v) => {
    const rawSummary =
      typeof v?.summary === "string" && v.summary.trim()
        ? v.summary.trim()
        : typeof v?.details === "string" && v.details.trim()
          ? v.details.trim().split(/\r?\n/)[0].slice(0, 180)
          : null;
    return {
      id: v?.id || "UNKNOWN",
      summary: rawSummary,
      severity: extractSeverity(v),
      aliases: Array.isArray(v?.aliases) ? v.aliases : [],
      fixed_in: extractFixedVersion(v, packageName),
    };
  });

  mapped.sort((a, b) => (rank[b.severity] || 0) - (rank[a.severity] || 0) || a.id.localeCompare(b.id));
  return {
    total: mapped.length,
    top: mapped.slice(0, 15),
    all: mapped,
  };
}

function computePackageHealth({
  vulnsAll,
  deprecated,
  typosquatWarnings,
  license,
  repositoryUrl,
  maintainersCount,
  daysSincePublish,
}) {
  let score = 100;
  let critPenalty = 0;
  let highPenalty = 0;
  let medPenalty = 0;
  let lowPenalty = 0;
  let hasCritical = false;
  let hasHigh = false;

  for (const v of vulnsAll) {
    if (v.severity === "critical") {
      hasCritical = true;
      critPenalty = Math.min(60, critPenalty + 30);
    } else if (v.severity === "high") {
      hasHigh = true;
      highPenalty = Math.min(50, highPenalty + 20);
    } else if (v.severity === "medium") {
      medPenalty = Math.min(30, medPenalty + 10);
    } else {
      lowPenalty = Math.min(15, lowPenalty + 5);
    }
  }
  score -= critPenalty + highPenalty + medPenalty + lowPenalty;

  if (deprecated) score -= 30;
  if (typosquatWarnings.length > 0) score -= 25;
  if (!license) score -= 10;
  if (!repositoryUrl) score -= 10;
  if (maintainersCount === 0) score -= 8;
  if (daysSincePublish !== null) {
    if (daysSincePublish > 1460) score -= 15;
    else if (daysSincePublish > 730) score -= 10;
  }

  const healthScore = Math.max(0, Math.min(100, Math.round(score)));
  let riskLevel = "low";
  if (healthScore < 35 || hasCritical || (deprecated && vulnsAll.length > 0)) {
    riskLevel = "critical";
  } else if (healthScore < 60 || hasHigh || typosquatWarnings.length > 0) {
    riskLevel = "high";
  } else if (healthScore < 80 || vulnsAll.length > 0 || deprecated) {
    riskLevel = "medium";
  }

  return { healthScore, riskLevel };
}

async function fetchJson(url, init, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Upstream timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPackageAudit(
  rawName,
  { ecosystem = "npm", version = null, fetchImpl = fetch, timeoutMs = 8000, nowMs = Date.now() } = {}
) {
  const eco = normalizeEcosystem(ecosystem);
  if (!eco) {
    const err = new Error(`Unsupported ecosystem '${ecosystem}'. Supported ecosystems: npm, pypi.`);
    err.status = 400;
    err.code = "invalid_ecosystem";
    throw err;
  }

  if (typeof rawName !== "string" || !rawName.trim()) {
    const err = new Error("Missing required 'name' query parameter (e.g. ?name=lodash&ecosystem=npm).");
    err.status = 400;
    err.code = "missing_package_name";
    throw err;
  }

  const name = rawName.trim();
  if (name.includes("..")) {
    const err = new Error(`Invalid package name '${name}'.`);
    err.status = 400;
    err.code = "invalid_package_name";
    throw err;
  }

  if (eco === "npm" && !NPM_NAME_RE.test(name)) {
    const err = new Error(`Invalid npm package name '${name}'.`);
    err.status = 400;
    err.code = "invalid_package_name";
    throw err;
  }
  if (eco === "pypi" && !PYPI_NAME_RE.test(name)) {
    const err = new Error(`Invalid PyPI package name '${name}'.`);
    err.status = 400;
    err.code = "invalid_package_name";
    throw err;
  }

  const requestedVersion =
    version !== null && version !== undefined && String(version).trim() !== ""
      ? String(version).trim()
      : null;

  if (requestedVersion && !VERSION_RE.test(requestedVersion)) {
    const err = new Error(`Invalid package version '${requestedVersion}'.`);
    err.status = 400;
    err.code = "invalid_version";
    throw err;
  }

  const started = Date.now();
  const npmEncoded = name.startsWith("@")
    ? `@${name.slice(1).split("/").map(encodeURIComponent).join("%2F")}`
    : encodeURIComponent(name);
  const registryUrl =
    eco === "npm"
      ? `https://registry.npmjs.org/${npmEncoded}`
      : `https://pypi.org/pypi/${encodeURIComponent(name)}/json`;

  const osvBody = {
    package: {
      name,
      ecosystem: eco === "npm" ? "npm" : "PyPI",
    },
    ...(requestedVersion ? { version: requestedVersion } : {}),
  };

  const [regSettled, osvSettled] = await Promise.allSettled([
    fetchJson(
      registryUrl,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": "x402-data-worker/1.5 (+https://x402-data-worker.onrender.com)",
        },
      },
      fetchImpl,
      timeoutMs
    ),
    fetchJson(
      "https://api.osv.dev/v1/query",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": "x402-data-worker/1.5 (+https://x402-data-worker.onrender.com)",
        },
        body: JSON.stringify(osvBody),
      },
      fetchImpl,
      timeoutMs
    ),
  ]);

  if (regSettled.status === "rejected") {
    const reason = regSettled.reason;
    const isAbort = reason?.name === "AbortError" || /timeout/i.test(String(reason?.message || ""));
    const err = new Error(
      isAbort
        ? `${eco} registry timed out after ${timeoutMs}ms.`
        : `${eco} registry request failed: ${reason?.message || reason}`
    );
    err.status = isAbort ? 504 : 502;
    err.code = isAbort ? "upstream_timeout" : "registry_fetch_failed";
    throw err;
  }

  const regRes = regSettled.value;
  if (regRes.status === 404) {
    const err = new Error(`Package '${name}' was not found on ${eco}.`);
    err.status = 404;
    err.code = "package_not_found";
    throw err;
  }
  if (!regRes.ok || !regRes.data || typeof regRes.data !== "object") {
    const err = new Error(`${eco} registry returned HTTP ${regRes.status}.`);
    err.status = 502;
    err.code = "registry_upstream_error";
    throw err;
  }

  let canonicalName = name;
  let latestVersion = null;
  let auditedVersion = requestedVersion;
  let license = null;
  let deprecated = false;
  let publishedAt = null;
  let maintainersCount = 0;
  let repositoryUrl = null;

  if (eco === "npm") {
    const d = regRes.data;
    canonicalName = d.name || name;
    latestVersion = d["dist-tags"]?.latest || null;
    const versionsMap = d.versions && typeof d.versions === "object" ? d.versions : null;
    if (requestedVersion && versionsMap && Object.keys(versionsMap).length > 0 && !versionsMap[requestedVersion]) {
      const err = new Error(`Version '${requestedVersion}' of npm package '${canonicalName}' was not found.`);
      err.status = 404;
      err.code = "version_not_found";
      throw err;
    }
    auditedVersion = requestedVersion || latestVersion;
    const vObj = (auditedVersion && versionsMap?.[auditedVersion]) || null;
    license = normalizeLicense(vObj?.license) || normalizeLicense(d.license);
    deprecated = Boolean(vObj?.deprecated || d.deprecated);
    publishedAt =
      (auditedVersion && d.time?.[auditedVersion]) ||
      (latestVersion && d.time?.[latestVersion]) ||
      d.time?.modified ||
      null;
    const maintList = Array.isArray(d.maintainers)
      ? d.maintainers
      : Array.isArray(vObj?.maintainers)
        ? vObj.maintainers
        : [];
    maintainersCount = maintList.length;
    repositoryUrl =
      cleanRepoUrl(vObj?.repository) ||
      cleanRepoUrl(d.repository) ||
      cleanRepoUrl(vObj?.homepage) ||
      cleanRepoUrl(d.homepage);
  } else {
    const d = regRes.data;
    const info = d.info || {};
    canonicalName = info.name || name;
    latestVersion = info.version || null;
    const releases = d.releases && typeof d.releases === "object" ? d.releases : null;
    if (requestedVersion && releases && Object.keys(releases).length > 0 && !releases[requestedVersion]) {
      const err = new Error(`Version '${requestedVersion}' of PyPI package '${canonicalName}' was not found.`);
      err.status = 404;
      err.code = "version_not_found";
      throw err;
    }
    auditedVersion = requestedVersion || latestVersion;
    const releaseFiles =
      (auditedVersion && Array.isArray(releases?.[auditedVersion]) ? releases[auditedVersion] : null) ||
      (Array.isArray(d.urls) ? d.urls : []);
    license = extractPypiLicense(info);
    deprecated = Boolean(
      info.yanked || (releaseFiles.length > 0 && releaseFiles.every((f) => Boolean(f?.yanked)))
    );
    publishedAt =
      releaseFiles[0]?.upload_time_iso_8601 ||
      (Array.isArray(d.urls) ? d.urls[0]?.upload_time_iso_8601 : null) ||
      null;
    const people = new Set(
      [info.maintainer, info.author]
        .filter((x) => typeof x === "string" && x.trim())
        .map((x) => x.trim().toLowerCase())
    );
    if (people.size === 0) {
      for (const email of [info.maintainer_email, info.author_email]) {
        if (typeof email === "string" && email.trim()) {
          people.add(email.trim().toLowerCase());
        }
      }
    }
    maintainersCount = people.size;
    repositoryUrl = extractPypiRepoUrl(info);
  }

  // If no explicit version was passed and we learned auditedVersion, OSV already queried all versions;
  // that's actually useful for package-level audit, or if OSV succeeded use its results cleanly.
  const osvRes = osvSettled.status === "fulfilled" ? osvSettled.value : null;
  const parsedOsv =
    osvRes && osvRes.ok ? parseOsvVulns(osvRes.data, canonicalName) : { total: 0, top: [], all: [] };

  const pubMs = publishedAt ? Date.parse(publishedAt) : NaN;
  const daysSincePublish = Number.isFinite(pubMs)
    ? Math.max(0, Number(((nowMs - pubMs) / 86_400_000).toFixed(2)))
    : null;

  const typosquatWarnings = detectTyposquatWarnings(canonicalName, eco);
  const { healthScore, riskLevel } = computePackageHealth({
    vulnsAll: parsedOsv.all,
    deprecated,
    typosquatWarnings,
    license,
    repositoryUrl,
    maintainersCount,
    daysSincePublish,
  });

  return {
    ecosystem: eco,
    name: canonicalName,
    latest_version: latestVersion,
    audited_version: auditedVersion,
    license,
    deprecated,
    published_at: publishedAt,
    days_since_publish: daysSincePublish,
    maintainers_count: maintainersCount,
    repository_url: repositoryUrl,
    vulnerability_count: parsedOsv.total,
    vulnerabilities: parsedOsv.top,
    typosquat_warnings: typosquatWarnings,
    health_score: healthScore,
    risk_level: riskLevel,
    osv_queried: Boolean(osvRes && osvRes.ok),
    timestamp: new Date(nowMs).toISOString(),
    elapsed_ms: Date.now() - started,
  };
}
