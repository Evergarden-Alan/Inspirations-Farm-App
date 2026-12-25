// No forwarding. Simulate an empty list and, for the combined suite, a diary.
require('node:http').createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const list = path.endsWith('/contents/Inspirations');
  const day = process.env.PROBE_GROUP === 'dual' && path.match(/Journal\/Daily\/(\d{4}-\d{2}-\d{2})\.md$/);
  res.writeHead(day || list || path === '/health' ? 200 : 404, {'Content-Type':'application/json'});
  if (day) {
    const raw = `---\ndate: ${day[1]}\n---\n# 当日日程\n\n- [ ] 例子 ^if-11111111-1111-4111-8111-111111111111\n\n# 本日总结\n## 今日杂记\n`;
    return res.end(JSON.stringify({sha:'a'.repeat(40),encoding:'base64',content:Buffer.from(raw).toString('base64')}));
  }
  res.end(list ? '[]' : '{}');
}).listen(3188, '127.0.0.1');
