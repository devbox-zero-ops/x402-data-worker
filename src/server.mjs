import http from "node:http";
import worker from "./worker.mjs";

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "0.0.0.0";

const server = http.createServer(async (req, res) => {
  try {
    const protocol = req.headers["x-forwarded-proto"] || "http";
    const reqHost = req.headers["x-forwarded-host"] || req.headers.host || `localhost:${port}`;
    const url = `${protocol}://${reqHost}${req.url || "/"}`;

    const headers = new Headers();
    for (const [key, val] of Object.entries(req.headers)) {
      if (val === undefined) continue;
      if (Array.isArray(val)) {
        for (const v of val) headers.append(key, v);
      } else {
        headers.set(key, val);
      }
    }

    const hasBody = !["GET", "HEAD"].includes((req.method || "GET").toUpperCase());
    let body = undefined;
    if (hasBody) {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      body = Buffer.concat(chunks);
    }

    const webRequest = new Request(url, {
      method: req.method || "GET",
      headers,
      body,
    });

    const webResponse = await worker.fetch(webRequest, process.env);

    res.statusCode = webResponse.status;
    webResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    const ab = await webResponse.arrayBuffer();
    res.end(Buffer.from(ab));
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: err?.message || "Internal Server Error" }));
  }
});

server.listen(port, host, () => {
  console.log(`x402-data-worker listening on http://${host}:${port}`);
});
