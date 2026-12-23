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
  if (name === "EVAL") {
    const script = String(command[1]);
    const numKeys = Number(command[2]);
    const keys = command.slice(3, 3 + numKeys).map(String);
    const args = command.slice(3 + numKeys).map(Number);
    if (script.includes("inspirations-farm-reserve")) {
      const ipEntry = currentEntry(keys[0]);
      const globalEntry = currentEntry(keys[1]);
      const ipCount = ipEntry ? Number(ipEntry.value) : 0;
      const globalCount = globalEntry ? Number(globalEntry.value) : 0;
      const [windowMs, ipLimit, globalLimit] = args;
      if (ipCount >= ipLimit || globalCount >= globalLimit) {
        const ipTtl = ipEntry?.expiresAt != null ? Math.max(0, ipEntry.expiresAt - Date.now()) : 0;
        const globalTtl = globalEntry?.expiresAt != null ? Math.max(0, globalEntry.expiresAt - Date.now()) : 0;
        return { result: [0, Math.max(ipTtl, globalTtl)] };
      }
      const nextIp = ipEntry ?? { value: 0, expiresAt: null };
      nextIp.value += 1;
      if (nextIp.value === 1) nextIp.expiresAt = Date.now() + windowMs;
      store.set(keys[0], nextIp);
      const nextGlobal = globalEntry ?? { value: 0, expiresAt: null };
      nextGlobal.value += 1;
      if (nextGlobal.value === 1) nextGlobal.expiresAt = Date.now() + windowMs;
      store.set(keys[1], nextGlobal);
      return { result: [1, 0] };
    }
    if (script.includes("inspirations-farm-release")) {
      for (const releaseKey of keys) {
        const entry = currentEntry(releaseKey);
        if (entry && entry.value > 0) {
          entry.value -= 1;
          store.set(releaseKey, entry);
        }
      }
      return { result: 1 };
    }
    return { error: "unsupported script" };
  }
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
