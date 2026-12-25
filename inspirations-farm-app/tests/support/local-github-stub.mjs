// Pure local GitHub substitute for isolated browser suites. Never forwards to the network.
// Serves an empty Inspirations list and, when DIARY_CONTENT is set, a synthetic daily diary.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 3102);
let count = 0;
const diaryMode = process.env.LOCAL_GITHUB_DIARY === "1";

function diaryMarkdown(date) {
  return [
    "---",
    `date: ${date}`,
    "---",
    "# 近期计划",
    "",
    "---",
    "",
    "# 当日日程",
    "",
    "---",
    "",
    "# 本日总结",
    "## 今日杂记",
    "",
  ].join("\n");
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;
  if (path === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
    return;
  }
  if (path === "/__reset" && req.method === "POST") {
    count = 0;
    res.writeHead(204);
    res.end();
    return;
  }
  if (path === "/__stats") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ count }));
    return;
  }
  count += 1;
  const day = path.match(/\/contents\/Journal\/Daily\/(\d{4}-\d{2}-\d{2})\.md$/);
  if (diaryMode && day) {
    const raw = diaryMarkdown(day[1]);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      sha: "a".repeat(40),
      encoding: "base64",
      content: Buffer.from(raw).toString("base64"),
    }));
    return;
  }
  if (path.endsWith("/contents/Inspirations")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("[]");
    return;
  }
  if (path === "/graphql" && req.method === "POST") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ message: "Not Found" }));
});
server.listen(port, "127.0.0.1");
