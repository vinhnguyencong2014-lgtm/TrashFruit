const http = require('http'), fs = require('fs'), path = require('path'), { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 8000, MAX = 8;
const server = http.createServer((q, r) => {
  fs.readFile(path.join(__dirname, 'Trash_Fruit_fix.html'), (e, d) => {
    r.writeHead(e ? 500 : 200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(e ? 'Thiếu file game' : d);
  });
});
const wss = new WebSocketServer({ server, maxPayload: 2048 });
let next = 1;
const fruits = new Map(), FRUIT_MAX = 60;   // trái người chơi thả: lưu để ai vào sau cũng thấy
const S = (x, n) => typeof x === 'string' ? x.slice(0, n) : null, COL = x => Number.isInteger(x) && x >= 0 && x <= 0xffffff ? x : 0xffffff;
const send = (o, except) => { const m = JSON.stringify(o); wss.clients.forEach(c => c !== except && c.id && c.readyState === 1 && c.send(m)); };
wss.on('connection', ws => {
  if ([...wss.clients].filter(c => c.id).length >= MAX) { ws.send('{"t":"full"}'); return ws.close(); }
  ws.id = next++;
  fruits.forEach(f => ws.send(JSON.stringify({ t: 'fdrop', uid: f.uid, fid: f.fid, x: f.x, y: f.y, z: f.z })));
  ws.on('error', () => {});
  ws.on('message', raw => {
    let d; try { d = JSON.parse(raw); } catch { return; }
    if (!d) return;
    const n = String(d.n || 'Người chơi').slice(0, 20);
    if (d.t === 'pos' && [d.x, d.y, d.z, d.r].every(Number.isFinite)) send({ t: 'pos', id: ws.id, n, x: d.x, y: d.y, z: d.z, r: d.r, f: d.f === 'marine' ? 'marine' : 'pirate', s: String(d.s || '').slice(0, 16), rc: S(d.rc, 20), fr: S(d.fr, 32), wp: S(d.wp, 32), tf: d.tf ? 1 : 0, sl: [1, 2, 3].includes(d.sl) ? d.sl : 1, sw: d.sw ? 1 : 0 }, ws);
    if (d.t === 'skill' && ['Z', 'X', 'C'].includes(d.k) && [d.x, d.y, d.z, d.r].every(Number.isFinite)) {
      const now = Date.now(); if (now - (ws.lastSkill || 0) < 80) return; ws.lastSkill = now;
      send({ t: 'skill', id: ws.id, k: d.k, c: COL(d.c), c2: COL(d.c2), x: d.x, y: d.y, z: d.z, r: d.r, sl: [1, 2, 3].includes(d.sl) ? d.sl : 1 }, ws);
    }
    if (d.t === 'fdrop' && typeof d.uid === 'string' && d.uid.length <= 24 && typeof d.fid === 'string' && d.fid.length <= 32 && [d.x, d.y, d.z].every(Number.isFinite) && !fruits.has(d.uid)) {
      if (fruits.size >= FRUIT_MAX) { const old = fruits.keys().next().value; fruits.delete(old); send({ t: 'fpick', uid: old }); }
      fruits.set(d.uid, { uid: d.uid, fid: d.fid, x: d.x, y: d.y, z: d.z });
      send({ t: 'fdrop', uid: d.uid, fid: d.fid, x: d.x, y: d.y, z: d.z }, ws);
    }
    if (d.t === 'fpick' && fruits.delete(d.uid)) send({ t: 'fpick', uid: d.uid }, ws);
    if (d.t === 'chat') send({ t: 'chat', n, m: String(d.m || '').slice(0, 120) });
  });
  ws.on('close', () => send({ t: 'left', id: ws.id }));
});
server.listen(PORT, () => console.log('Game chạy tại http://localhost:' + PORT));
