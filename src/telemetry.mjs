const MAX_TRACKED_PATHS = 200;
const MAX_PATH_LEN = 80;
const MAX_TRACKED_MCP_METHODS = 50;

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

export function statusToBucket(status) {
  const code = Number(status) || 0;
  if (code === 200 || code === 202 || code === 204 || code === 402 || code === 404 || code === 405) {
    return String(code);
  }
  if (code >= 200 && code < 300) return "2xx";
  if (code >= 300 && code < 400) return "3xx";
  if (code >= 400 && code < 500) return "4xx";
  if (code >= 500 && code < 600) return "5xx";
  return "other";
}

export function sanitizeMcpMethod(rawMethod) {
  if (typeof rawMethod !== "string") return null;
  const trimmed = rawMethod.trim();
  if (!trimmed) return null;
  if (!/^[a-zA-Z0-9_./-]{1,48}$/.test(trimmed)) return "(invalid)";
  return trimmed;
}

export function sanitizeErrorReason(rawReason) {
  if (typeof rawReason !== "string") return null;
  const trimmed = rawReason.trim();
  if (!trimmed) return null;
  // Never store potential addresses, signatures, or long base64 tokens
  if (/0x[0-9a-fA-F]{16,}/.test(trimmed) || trimmed.length > 96) {
    return "redacted_error_reason";
  }
  const clean = trimmed.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 64);
  return clean || null;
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
  const statusCounts = new Map();
  const mcpMethodCounts = new Map();
  let paymentEvents = {
    attempts: 0,
    verify_failed: 0,
    settle_failed: 0,
    settled_200: 0,
    last_payment_attempt_at: null,
    last_payment_error_reason: null,
  };

  function recordPaymentEvent({ stage, errorReason = null } = {}) {
    if (!stage) return;
    const nowIso = new Date(nowFn()).toISOString();
    paymentEvents.attempts += 1;
    paymentEvents.last_payment_attempt_at = nowIso;

    if (stage === "verify_failed") {
      paymentEvents.verify_failed += 1;
      paymentEvents.last_payment_error_reason = sanitizeErrorReason(errorReason) || "verify_failed";
    } else if (stage === "settle_failed") {
      paymentEvents.settle_failed += 1;
      paymentEvents.last_payment_error_reason = sanitizeErrorReason(errorReason) || "settle_failed";
    } else if (stage === "settled_200") {
      paymentEvents.settled_200 += 1;
    }
  }

  function recordMcpMethod(rawMethod) {
    const clean = sanitizeMcpMethod(rawMethod);
    if (!clean) return;
    const bucket =
      mcpMethodCounts.has(clean) || mcpMethodCounts.size < MAX_TRACKED_MCP_METHODS
        ? clean
        : "(other)";
    mcpMethodCounts.set(bucket, (mcpMethodCounts.get(bucket) || 0) + 1);
  }

  function recordRequest({
    method: _method = "GET",
    path = "/",
    status = 200,
    paid = false,
    isMcp = false,
    isKeepAlive = false,
    latencyMs: _latencyMs = 0,
    challenged = false,
    mcpMethod = null,
    mcpMethods = null,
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

      const statusBucket = statusToBucket(numericStatus);
      statusCounts.set(statusBucket, (statusCounts.get(statusBucket) || 0) + 1);
    }

    if (numericStatus === 402 || challenged) {
      challenges402 += 1;
    }

    if (paid && numericStatus >= 200 && numericStatus < 300) {
      paidSettled200 += 1;
    }

    if (isMcp) {
      mcpRequests += 1;
      if (Array.isArray(mcpMethods) && mcpMethods.length > 0) {
        for (const m of mcpMethods) {
          recordMcpMethod(m);
        }
      } else if (mcpMethod) {
        recordMcpMethod(mcpMethod);
      }
    }
  }

  function getSnapshot() {
    const nowMs = nowFn();
    const topPaths = [...pathCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([path, count]) => ({ path, count }));

    const statusCountsObj = Object.fromEntries(
      [...statusCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    );
    const mcpMethodsObj = Object.fromEntries(
      [...mcpMethodCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    );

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
      status_counts: statusCountsObj,
      mcp_methods: mcpMethodsObj,
      payment_events: { ...paymentEvents },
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
    statusCounts.clear();
    mcpMethodCounts.clear();
    paymentEvents = {
      attempts: 0,
      verify_failed: 0,
      settle_failed: 0,
      settled_200: 0,
      last_payment_attempt_at: null,
      last_payment_error_reason: null,
    };
  }

  return {
    recordRequest,
    recordPaymentEvent,
    getSnapshot,
    reset,
  };
}

export const defaultTelemetry = createTelemetry();

export function recordRequest(event) {
  return defaultTelemetry.recordRequest(event);
}

export function recordPaymentEvent(event) {
  return defaultTelemetry.recordPaymentEvent(event);
}

export function getTelemetrySnapshot() {
  return defaultTelemetry.getSnapshot();
}

export function resetTelemetry() {
  return defaultTelemetry.reset();
}
