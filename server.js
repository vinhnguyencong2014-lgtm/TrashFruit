const http = require('http'), fs = require('fs'), path = require('path'), { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 8000, MAX = 8;
const server = http.createServer((q, r) => {
  fs.readFile(path.join(__dirname, 'Trash_Fruit_fix.html'), (e, d) => {
    r.writeHead(e ? 500 : 200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(e ? 'Thiếu file game' : d);
  });
});
const wss = new WebSocketServer({ server, maxPayload: 2048 });
let next = 1;
const send = (o, except) => { const m = JSON.stringify(o); wss.clients.forEach(c => c !== except && c.id && c.readyState === 1 && c.send(m)); };
wss.on('connection', ws => {
  if ([...wss.clients].filter(c => c.id).length >= MAX) { ws.send('{"t":"full"}'); return ws.close(); }
  ws.id = next++;
  ws.on('error', () => {});
  ws.on('message', raw => {
    let d; try { d = JSON.parse(raw); } catch { return; }
    if (!d) return;
    const n = String(d.n || 'Người chơi').slice(0, 20);
    if (d.t === 'pos' && [d.x, d.y, d.z, d.r].every(Number.isFinite)) send({ t: 'pos', id: ws.id, n, x: d.x, y: d.y, z: d.z, r: d.r, f: d.f === 'marine' ? 'marine' : 'pirate', s: String(d.s || '').slice(0, 16) }, ws);
    if (d.t === 'chat') send({ t: 'chat', n, m: String(d.m || '').slice(0, 120) });
  });
  ws.on('close', () => send({ t: 'left', id: ws.id }));
});
server.listen(PORT, () => console.log('Game chạy tại http://localhost:' + PORT));
