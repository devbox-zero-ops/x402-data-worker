const GITHUB_API_BASE = "https://api.github.com";

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function parseGitHubRepo(rawInput) {
  if (typeof rawInput !== "string") return null;
  let cleaned = rawInput.trim();
  if (!cleaned) return null;

  if (/^(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(cleaned)) {
    const urlStr = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    try {
      const parsed = new URL(urlStr);
      if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) return null;
      const segs = parsed.pathname.split("/").filter(Boolean);
      if (segs.length < 2) return null;
      cleaned = `${segs[0]}/${segs[1]}`;
    } catch {
      return null;
    }
  }

  cleaned = cleaned.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  const parts = cleaned.split("/");
  if (parts.length !== 2) return null;

  const [owner, name] = parts;
  if (!OWNER_RE.test(owner) || !REPO_NAME_RE.test(name) || name === "." || name === "..") {
    return null;
  }

  return { owner, name, fullName: `${owner}/${name}` };
}

async function fetchGitHubJson(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("GitHub API timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "x402-data-worker/1.3 (+https://x402-data-worker.onrender.com)",
      },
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

function computeLanguageBreakdownPct(languagesMap) {
  if (!languagesMap || typeof languagesMap !== "object" || Array.isArray(languagesMap)) {
    return {};
  }
  const entries = Object.entries(languagesMap)
    .map(([lang, bytes]) => [lang, Number(bytes)])
    .filter(([, bytes]) => Number.isFinite(bytes) && bytes > 0)
    .sort((a, b) => b[1] - a[1]);

  const total = entries.reduce((sum, [, bytes]) => sum + bytes, 0);
  if (total <= 0) return {};

  const pct = {};
  for (const [lang, bytes] of entries) {
    pct[lang] = Number(((bytes / total) * 100).toFixed(2));
  }
  return pct;
}

function computeActivityHealth({
  daysSincePush,
  stars,
  forks,
  openIssues,
  latestRelease,
  license,
  description,
  topics,
  archived,
  isFork,
  nowMs,
}) {
  let score = 0;
  const signals = [];

  // 1. Push recency (up to 35 pts)
  if (daysSincePush !== null) {
    if (daysSincePush <= 7) {
      score += 35;
      signals.push("active_commits_7d");
    } else if (daysSincePush <= 30) {
      score += 28;
      signals.push("active_commits_30d");
    } else if (daysSincePush <= 90) {
      score += 18;
      signals.push("recent_commits_90d");
    } else if (daysSincePush <= 365) {
      score += 8;
      signals.push("stale_over_90d");
    } else {
      signals.push("dormant_over_1y");
    }
  }

  // 2. Community traction (up to 25 pts)
  if (stars >= 1000) {
    score += 20;
    signals.push("high_star_adoption");
  } else if (stars >= 100) {
    score += 14;
    signals.push("solid_star_adoption");
  } else if (stars >= 10) {
    score += 8;
    signals.push("growing_adoption");
  } else if (stars >= 1) {
    score += 3;
  }

  if (forks >= 50) {
    score += 5;
    signals.push("active_fork_ecosystem");
  } else if (forks >= 5) {
    score += 3;
  }

  // 3. Release cadence (up to 15 pts)
  if (latestRelease?.published_at) {
    const relMs = Date.parse(latestRelease.published_at);
    const relDays = Number.isFinite(relMs) ? Math.max(0, (nowMs - relMs) / 86_400_000) : null;
    if (relDays !== null && relDays <= 180) {
      score += 15;
      signals.push("recent_release");
    } else {
      score += 8;
      signals.push("has_releases");
    }
  } else {
    signals.push("no_published_releases");
  }

  // 4. Repository hygiene & metadata (up to 25 pts)
  if (license?.spdx_id && license.spdx_id !== "NOASSERTION") {
    score += 10;
    signals.push("licensed");
  } else {
    signals.push("missing_license");
  }

  if (description && description.trim().length > 0) {
    score += 5;
  }
  if (Array.isArray(topics) && topics.length > 0) {
    score += 5;
    signals.push("tagged_topics");
  }
  if (stars > 0 && openIssues <= Math.max(50, stars * 0.5)) {
    score += 5;
  } else if (openIssues > 50 && stars > 0 && openIssues > stars * 0.5) {
    score -= 5;
    signals.push("high_open_issue_ratio");
  }

  // 5. Structural penalties
  if (isFork) {
    score -= 10;
    signals.push("forked_repository");
  }
  if (archived) {
    score = Math.min(score, 25);
    signals.push("archived_repository");
  }

  return {
    activity_health_score: Math.max(0, Math.min(100, Math.round(score))),
    signals,
  };
}

export async function fetchGitHubRepo(
  rawRepo,
  { fetchImpl = fetch, timeoutMs = 8000, nowMs = Date.now() } = {}
) {
  if (typeof rawRepo !== "string" || !rawRepo.trim()) {
    const err = new Error(
      "Missing required 'repo' query parameter (e.g. ?repo=coinbase/x402 or a GitHub URL)."
    );
    err.status = 400;
    err.code = "missing_repo";
    throw err;
  }

  const parsed = parseGitHubRepo(rawRepo);
  if (!parsed) {
    const err = new Error(
      `Invalid GitHub 'repo' parameter '${rawRepo}'. Expected 'owner/name' or 'https://github.com/owner/name'.`
    );
    err.status = 400;
    err.code = "invalid_repo";
    throw err;
  }

  const started = Date.now();
  const baseRepoUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}`;

  const [repoResult, releaseResult, languagesResult] = await Promise.allSettled([
    fetchGitHubJson(baseRepoUrl, fetchImpl, timeoutMs),
    fetchGitHubJson(`${baseRepoUrl}/releases/latest`, fetchImpl, timeoutMs),
    fetchGitHubJson(`${baseRepoUrl}/languages`, fetchImpl, timeoutMs),
  ]);

  if (repoResult.status === "rejected") {
    const reason = repoResult.reason;
    const isAbort = reason?.name === "AbortError" || /timeout/i.test(String(reason?.message || ""));
    const err = new Error(
      isAbort ? `GitHub API timed out after ${timeoutMs}ms.` : `GitHub API fetch failed: ${reason?.message || reason}`
    );
    err.status = isAbort ? 504 : 502;
    err.code = isAbort ? "upstream_timeout" : "github_fetch_failed";
    throw err;
  }

  const repoRes = repoResult.value;
  if (repoRes.status === 404) {
    const err = new Error(`GitHub repository '${parsed.fullName}' not found.`);
    err.status = 404;
    err.code = "repo_not_found";
    throw err;
  }
  if (repoRes.status === 403 || repoRes.status === 429) {
    const err = new Error(
      repoRes.data?.message || `GitHub API rate limit reached (HTTP ${repoRes.status}).`
    );
    err.status = 502;
    err.code = "github_rate_limited";
    throw err;
  }
  if (!repoRes.ok || !repoRes.data || typeof repoRes.data !== "object") {
    const err = new Error(`GitHub API returned HTTP ${repoRes.status}.`);
    err.status = 502;
    err.code = "github_upstream_error";
    throw err;
  }

  const r = repoRes.data;
  const relRes = releaseResult.status === "fulfilled" ? releaseResult.value : null;
  const latestRelease =
    relRes && relRes.ok && relRes.data && relRes.data.tag_name
      ? {
          tag_name: relRes.data.tag_name,
          name: relRes.data.name || relRes.data.tag_name,
          published_at: relRes.data.published_at || null,
          html_url: relRes.data.html_url || null,
          prerelease: Boolean(relRes.data.prerelease),
        }
      : null;

  const langRes = languagesResult.status === "fulfilled" ? languagesResult.value : null;
  const languageBreakdownPct =
    langRes && langRes.ok && langRes.data ? computeLanguageBreakdownPct(langRes.data) : {};

  const pushedMs = r.pushed_at ? Date.parse(r.pushed_at) : NaN;
  const daysSincePush = Number.isFinite(pushedMs)
    ? Math.max(0, Number(((nowMs - pushedMs) / 86_400_000).toFixed(2)))
    : null;

  const license = r.license
    ? {
        spdx_id: r.license.spdx_id || null,
        name: r.license.name || null,
      }
    : null;

  const stars = Number(r.stargazers_count ?? 0);
  const forks = Number(r.forks_count ?? 0);
  const openIssues = Number(r.open_issues_count ?? 0);
  const topics = Array.isArray(r.topics) ? r.topics : [];
  const archived = Boolean(r.archived);
  const isFork = Boolean(r.fork);

  const { activity_health_score, signals } = computeActivityHealth({
    daysSincePush,
    stars,
    forks,
    openIssues,
    latestRelease,
    license,
    description: r.description || "",
    topics,
    archived,
    isFork,
    nowMs,
  });

  return {
    repo: r.full_name || parsed.fullName,
    owner: r.owner?.login || parsed.owner,
    name: r.name || parsed.name,
    html_url: r.html_url || `https://github.com/${parsed.fullName}`,
    homepage: r.homepage || null,
    description: r.description || null,
    stars,
    forks,
    watchers: Number(r.subscribers_count ?? r.watchers_count ?? 0),
    open_issues: openIssues,
    default_branch: r.default_branch || null,
    primary_language: r.language || null,
    language_breakdown_pct: languageBreakdownPct,
    license,
    topics,
    archived,
    is_fork: isFork,
    created_at: r.created_at || null,
    updated_at: r.updated_at || null,
    pushed_at: r.pushed_at || null,
    days_since_push: daysSincePush,
    latest_release: latestRelease,
    activity_health_score,
    signals,
    timestamp: new Date().toISOString(),
    elapsed_ms: Date.now() - started,
  };
}
