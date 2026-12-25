// Pure local GitHub substitute for the isolated research browser suite.
// Never forwards to any network host; returns synthetic empty list/objects.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 3188);
const server = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const list = path.endsWith("/contents/Inspirations");
  res.writeHead(list || path === "/health" || path === "/graphql" ? 200 : 404, {
    "Content-Type": "application/json",
  });
  if (list) {
    res.end("[]");
    return;
  }
  res.end("{}");
});
server.listen(port, "127.0.0.1");
