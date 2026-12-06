const MAX_TRACKED_PATHS = 200;
const MAX_PATH_LEN = 80;

export function normalizeTelemetryPath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return "/";
  let cleaned = rawPath.split("?")[0].split("#")[0].trim();
  if (!cleaned.startsWith("/")) cleaned = `/${cleaned}`;
  if (cleaned.length > 1) {
    cleaned = cleaned.replace(/\/+$/, "") || "/";
  }
  if (cleaned.length > MAX_PATH_LEN) {
    cleaned = `${cleaned.slice(0, MAX_PATH_LEN)}...`;
  }
  return cleaned;
}

export function createTelemetry(nowFn = () => Date.now()) {
  let startedMs = nowFn();
  let startedAt = new Date(startedMs).toISOString();
  let requestsTotal = 0;
  let nonHealthRequests = 0;
  let challenges402 = 0;
  let paidSettled200 = 0;
  let mcpRequests = 0;
  let lastExternalHitAt = null;
  const pathCounts = new Map();

  function recordRequest({
    method: _method = "GET",
    path = "/",
    status = 200,
    paid = false,
    isMcp = false,
    isKeepAlive = false,
    latencyMs: _latencyMs = 0,
    challenged = false,
  } = {}) {
    const nowMs = nowFn();
    const normalizedPath = normalizeTelemetryPath(path);
    const numericStatus = Number(status) || 0;
    const isHealth = normalizedPath === "/health";

    requestsTotal += 1;

    if (!isHealth && !isKeepAlive) {
      nonHealthRequests += 1;
      lastExternalHitAt = new Date(nowMs).toISOString();
      const bucketPath =
        pathCounts.has(normalizedPath) || pathCounts.size < MAX_TRACKED_PATHS
          ? normalizedPath
          : "(other)";
      pathCounts.set(bucketPath, (pathCounts.get(bucketPath) || 0) + 1);
    }

    if (numericStatus === 402 || challenged) {
      challenges402 += 1;
    }

    if (paid && numericStatus >= 200 && numericStatus < 300) {
      paidSettled200 += 1;
    }

    if (isMcp) {
      mcpRequests += 1;
    }
  }

  function getSnapshot() {
    const nowMs = nowFn();
    const topPaths = [...pathCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([path, count]) => ({ path, count }));

    return {
      started_at: startedAt,
      uptime_sec: Math.max(0, Math.floor((nowMs - startedMs) / 1000)),
      requests_total: requestsTotal,
      non_health_requests: nonHealthRequests,
      challenges_402: challenges402,
      paid_settled_200: paidSettled200,
      mcp_requests: mcpRequests,
      last_external_hit_at: lastExternalHitAt,
      top_paths: topPaths,
    };
  }

  function reset() {
    startedMs = nowFn();
    startedAt = new Date(startedMs).toISOString();
    requestsTotal = 0;
    nonHealthRequests = 0;
    challenges402 = 0;
    paidSettled200 = 0;
    mcpRequests = 0;
    lastExternalHitAt = null;
    pathCounts.clear();
  }

  return {
    recordRequest,
    getSnapshot,
    reset,
  };
}

export const defaultTelemetry = createTelemetry();

export function recordRequest(event) {
  return defaultTelemetry.recordRequest(event);
}

export function getTelemetrySnapshot() {
  return defaultTelemetry.getSnapshot();
}

export function resetTelemetry() {
  return defaultTelemetry.reset();
}
