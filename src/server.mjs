import http from "node:http";
import { normalizeTelemetryPath } from "./telemetry.mjs";
import worker from "./worker.mjs";

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "0.0.0.0";

const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  const method = (req.method || "GET").toUpperCase();
  const protocol = req.headers["x-forwarded-proto"] || "http";
  const reqHost = req.headers["x-forwarded-host"] || req.headers.host || `localhost:${port}`;
  const url = `${protocol}://${reqHost}${req.url || "/"}`;
  const pathname = normalizeTelemetryPath(req.url || "/");
  let hasPayment = false;

  try {
    const headers = new Headers();
    for (const [key, val] of Object.entries(req.headers)) {
      if (val === undefined) continue;
      if (Array.isArray(val)) {
        for (const v of val) headers.append(key, v);
      } else {
        headers.set(key, val);
      }
    }
    hasPayment = Boolean(headers.get("payment-signature") || headers.get("x-payment"));

    const hasBody = !["GET", "HEAD"].includes(method);
    let body = undefined;
    if (hasBody) {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      body = Buffer.concat(chunks);
    }

    const webRequest = new Request(url, {
      method,
      headers,
      body,
    });

    const requestMeta = { mcp_method: null, payment_stage: null };
    const webResponse = await worker.fetch(webRequest, process.env, {
      onRequestMeta: (meta) => {
        if (meta && typeof meta === "object") {
          if (meta.mcp_method) requestMeta.mcp_method = meta.mcp_method;
          if (meta.payment_stage) requestMeta.payment_stage = meta.payment_stage;
        }
      },
    });

    res.statusCode = webResponse.status;
    webResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    const ab = await webResponse.arrayBuffer();
    res.end(Buffer.from(ab));

    if (pathname !== "/health") {
      const effectiveHasPayment = hasPayment || Boolean(requestMeta.payment_stage);
      const logEntry = {
        ts: new Date().toISOString(),
        method,
        path: pathname,
        status: webResponse.status,
        ms: Date.now() - startedAt,
        has_payment: effectiveHasPayment,
      };
      if (pathname === "/mcp" && method === "POST" && requestMeta.mcp_method) {
        logEntry.mcp_method = requestMeta.mcp_method;
      }
      if (effectiveHasPayment) {
        logEntry.payment_stage = requestMeta.payment_stage || "not_required";
      }
      console.log(JSON.stringify(logEntry));
    }
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: err?.message || "Internal Server Error" }));

    if (pathname !== "/health") {
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          method,
          path: pathname,
          status: 500,
          ms: Date.now() - startedAt,
          has_payment: hasPayment,
        })
      );
    }
  }
});

server.listen(port, host, () => {
  console.log(`x402-data-worker listening on http://${host}:${port}`);
});
