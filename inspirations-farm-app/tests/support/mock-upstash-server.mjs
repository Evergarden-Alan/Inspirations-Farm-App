import http from "node:http";

const port = Number(process.argv[2] ?? 3101);
let store = new Map();
let fail = false;

function currentEntry(key) {
  const entry = store.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  return entry;
}

function handleCommand(command) {
  if (!Array.isArray(command) || typeof command[0] !== "string") {
    return { error: "invalid command" };
  }
  const name = command[0].toUpperCase();
  const key = String(command[1]);
  if (name === "GET") {
    const entry = currentEntry(key);
    return { result: entry ? String(entry.value) : null };
  }
  if (name === "PTTL") {
    const entry = currentEntry(key);
    if (!entry) return { result: -2 };
    return entry.expiresAt === null ? { result: -1 } : { result: Math.max(0, entry.expiresAt - Date.now()) };
  }
  if (name === "INCR") {
    const entry = currentEntry(key) ?? { value: 0, expiresAt: null };
    entry.value += 1;
    store.set(key, entry);
    return { result: entry.value };
  }
  if (name === "DECR") {
    const entry = currentEntry(key) ?? { value: 0, expiresAt: null };
    entry.value -= 1;
    store.set(key, entry);
    return { result: entry.value };
  }
  if (name === "PEXPIRE") {
    const entry = currentEntry(key);
    if (!entry) return { result: 0 };
    entry.expiresAt = Date.now() + Number(command[2]);
    store.set(key, entry);
    return { result: 1 };
  }
  return { error: `unsupported command ${name}` };
}

const server = http.createServer(async (request, response) => {
  if (request.url === "/__health" && request.method === "GET") {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("ok");
    return;
  }
  if (request.url === "/__reset" && request.method === "POST") {
    store = new Map();
    fail = false;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.url === "/__fail" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    try {
      fail = JSON.parse(body).fail === true;
    } catch {
      fail = true;
    }
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.url === "/pipeline" && request.method === "POST") {
    if (fail) {
      response.writeHead(503);
      response.end("unavailable");
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const commands = JSON.parse(body);
    if (!Array.isArray(commands)) {
      response.writeHead(400);
      response.end("invalid pipeline");
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(commands.map(handleCommand)));
    return;
  }
  response.writeHead(404);
  response.end("not found");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mock-upstash listening on ${port}`);
});
