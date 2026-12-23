import http from "node:http";

const port = Number(process.argv[2] ?? 3102);
const upstreamBase = "https://api.github.com";
let count = 0;

const stripRequestHeaders = new Set(["host", "content-length", "connection", "transfer-encoding", "accept-encoding"]);
const stripResponseHeaders = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

const server = http.createServer(async (request, response) => {
  if (request.url === "/__health" && request.method === "GET") {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("ok");
    return;
  }
  if (request.url === "/__reset" && request.method === "POST") {
    count = 0;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.url === "/__stats" && request.method === "GET") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ count }));
    return;
  }

  count += 1;
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const headers = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (value === undefined || stripRequestHeaders.has(key.toLowerCase())) continue;
      headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }
    const upstream = await fetch(`${upstreamBase}${request.url}`, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : body,
      redirect: "manual",
    });
    const responseHeaders = {};
    for (const [key, value] of upstream.headers.entries()) {
      if (stripResponseHeaders.has(key.toLowerCase())) continue;
      responseHeaders[key] = value;
    }
    const payload = upstream.status === 204 || upstream.status === 304
      ? undefined
      : Buffer.from(await upstream.arrayBuffer());
    response.writeHead(upstream.status, responseHeaders);
    response.end(payload);
  } catch {
    response.writeHead(502, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ message: "recording proxy upstream error" }));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`recording-github-proxy listening on ${port}`);
});
