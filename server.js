'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 8000;
const MAX_PLAYERS = 12;
const MAX_DROPPED_FRUITS = 60;
const HTML_FILE = path.join(__dirname, 'Trash_Fruit_fix.html');

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    return res.end('Method Not Allowed');
  }

  fs.readFile(HTML_FILE, (err, html) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Thiếu file Trash_Fruit_fix.html');
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') return res.end();
    res.end(html);
  });
});

const wss = new WebSocketServer({
  server,
  maxPayload: 4096,
  perMessageDeflate: false
});

let nextPlayerId = 1;

// Các trái đã thả được lưu trong RAM để người vào sau vẫn nhìn thấy.
const droppedFruits = new Map();
const bannedNames = new Set();

// Boss đã bị hạ: key -> thời điểm hồi sinh (ms). Người vào sau vẫn thấy boss đã chết.
const deadBosses = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, until] of deadBosses) if (until <= now) deadBosses.delete(k);
}, 30000);

const cleanString = (value, maxLength, fallback = '') =>
  (typeof value === 'string' ? value : fallback).slice(0, maxLength);

const validColor = value =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffff ? value : 0xffffff;

const normalizeName = value => String(value || '').trim().toLowerCase();
const isAdmin = socket => /^admin$/i.test(socket.name || '');

function connectedPlayers() {
  return [...wss.clients].filter(client => client.id && client.readyState === WebSocket.OPEN);
}

function findPlayers(name) {
  const wanted = normalizeName(name);
  return connectedPlayers().filter(client => normalizeName(client.name) === wanted);
}

function sendToPlayers(message, except = null) {
  const data = JSON.stringify(message);
  for (const client of connectedPlayers()) {
    if (client !== except) client.send(data);
  }
}

function sendToOne(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function handleAdminCommand(socket, data) {
  if (!isAdmin(socket) || !['kick', 'ban', 'unban', 'give'].includes(data.k)) return false;

  const targetName = cleanString(data.to, 20);
  const targetKey = normalizeName(targetName);

  if (data.k === 'unban') {
    bannedNames.delete(targetKey);
    sendToOne(socket, { t: 'sys', m: 'Đã bỏ ban ' + targetName });
    return true;
  }

  const targets = findPlayers(targetName).filter(client => client !== socket);
  if (data.k === 'ban') bannedNames.add(targetKey);

  if (!targets.length) {
    sendToOne(socket, {
      t: 'sys',
      m: data.k === 'ban'
        ? 'Đã ban ' + targetName + ' (không online)'
        : 'Không thấy người chơi ' + targetName
    });
    return true;
  }

  for (const target of targets) {
    if (data.k === 'give') {
      const rawQty = Number(data.qty);
      const qty = Number.isFinite(rawQty)
        ? Math.max(-1e12, Math.min(1e12, Math.floor(rawQty) || 1))
        : 1;

      sendToOne(target, {
        t: 'give',
        from: socket.name,
        item: cleanString(data.item, 40),
        qty
      });
    } else {
      sendToOne(target, { t: data.k === 'ban' ? 'banned' : 'kicked' });
      target.close(1000, data.k);
    }
  }

  sendToOne(socket, { t: 'sys', m: 'Đã ' + data.k + ' ' + targetName });
  return true;
}

wss.on('connection', socket => {
  if (connectedPlayers().length >= MAX_PLAYERS) {
    sendToOne(socket, { t: 'full' });
    return socket.close(1000, 'Server đầy');
  }

  socket.id = nextPlayerId++;
  socket.name = '';
  socket.lastSkillAt = 0;
  socket.lastPvpAt = 0;
  socket.pos = { x: 0, y: 0, z: 0 };
  socket.hp = 100;
  socket.maxHp = 100;
  sendToOne(socket, { t: 'welcome', id: socket.id });

  // Gửi các trái đang tồn tại cho người vừa tham gia.
  for (const fruit of droppedFruits.values()) {
    sendToOne(socket, {
      t: 'fdrop',
      uid: fruit.uid,
      fid: fruit.fid,
      x: fruit.x,
      y: fruit.y,
      z: fruit.z
    });
  }

  // Gửi các boss đang chết cho người vừa tham gia.
  {
    const now = Date.now();
    for (const [k, until] of deadBosses) {
      if (until <= now) { deadBosses.delete(k); continue; }
      sendToOne(socket, { t: 'edead', k, rt: Math.ceil((until - now) / 1000) });
    }
  }

  socket.on('error', () => {});

  socket.on('message', raw => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) return;

    const name = cleanString(data.n, 20, 'Người chơi') || 'Người chơi';

    // HTML gửi tên qua gói vị trí và chat. Kiểm tra ban trước khi chấp nhận.
    if (data.t === 'pos' || data.t === 'chat') {
      if (bannedNames.has(normalizeName(name))) {
        sendToOne(socket, { t: 'banned' });
        return socket.close(1000, 'Banned');
      }
      socket.name = name;
    }

    if (data.t === 'cmd') {
      handleAdminCommand(socket, data);
      return;
    }

    // Đồng bộ vị trí, phe, bảng điểm và trạng thái trái/biến hình.
    if (
      data.t === 'pos' &&
      [data.x, data.y, data.z, data.r].every(Number.isFinite)
    ) {
      socket.faction = data.f === 'marine' ? 'marine' : 'pirate';
      socket.pos = { x: data.x, y: data.y, z: data.z };
      const incomingMax = Number.isFinite(data.maxHp) ? Math.max(1, Math.min(1000000, data.maxHp)) : socket.maxHp;
      socket.maxHp = incomingMax;
      // Máu do client tự hồi/ăn/hồi sinh nên tin client, trừ ngay sau khi vừa bị đánh (tránh ghi đè sát thương PvP).
      if (!socket.hpInitialized || Date.now() - (socket.lastDamagedAt || 0) > 400) {
        socket.hp = Number.isFinite(data.hp) ? Math.max(0, Math.min(incomingMax, data.hp)) : Math.min(socket.hp, incomingMax);
      }
      socket.hpInitialized = true;
      sendToPlayers({
        t: 'pos',
        id: socket.id,
        n: name,
        x: data.x,
        y: data.y,
        z: data.z,
        r: data.r,
        f: data.f === 'marine' ? 'marine' : 'pirate',
        s: cleanString(data.s, 16),
        rc: cleanString(data.rc, 32, 'human'),
        oc: validColor(data.oc),
        fr: cleanString(data.fr, 32),
        ft: cleanString(data.ft, 32),
        wp: cleanString(data.wp, 32),
        tf: data.tf ? 1 : 0,
        sl: [1, 2, 3].includes(data.sl) ? data.sl : 1,
        sw: data.sw ? 1 : 0,
        hp: socket.hp,
        maxHp: socket.maxHp
      }, socket);
      return;
    }

    // PvP: máy chủ xác định mục tiêu từ vị trí mới nhất và trừ máu tập trung.
    if (data.t === 'pvpHit') {
      const now = Date.now();
      if (now - socket.lastPvpAt < 180) return;
      socket.lastPvpAt = now;
      if (![data.cx, data.cz, data.rad, data.dmg].every(Number.isFinite)) return;
      const radius = Math.max(1, Math.min(55, data.rad));
      const damage = Math.max(1, Math.min(5000, data.dmg));
      const cx = Math.max(socket.pos.x - 60, Math.min(socket.pos.x + 60, data.cx));
      const cz = Math.max(socket.pos.z - 60, Math.min(socket.pos.z + 60, data.cz));
      // Tâm đòn đánh không được đặt quá xa người ra đòn.
      if (Math.hypot(cx - socket.pos.x, cz - socket.pos.z) > 60) return;
      for (const target of connectedPlayers()) {
        if (target === socket || !target.pos || target.hp <= 0) continue;
        const dist = Math.hypot(target.pos.x - cx, target.pos.z - cz);
        if (dist > radius + 1.5) continue;
        const actual = Math.min(target.hp, damage);
        target.hp = Math.max(0, target.hp - actual);
        target.lastDamagedAt = Date.now();
        sendToPlayers({ t: 'pvpDamage', targetId: target.id, attackerId: socket.id,
          attacker: socket.name, target: target.name, amount: actual, hp: target.hp, maxHp: target.maxHp,
          ax: socket.pos.x, az: socket.pos.z });
      }
      return;
    }

    if (data.t === 'pvpRespawn') {
      socket.hp = socket.maxHp;
      if ([data.x, data.y, data.z].every(Number.isFinite)) socket.pos = { x: data.x, y: data.y, z: data.z };
      return;
    }

    // Chuyển tiếp hiệu ứng kỹ năng Z/X/C cho những người chơi khác.
    if (
      data.t === 'skill' &&
      ['Z', 'X', 'C'].includes(data.k) &&
      [data.x, data.y, data.z, data.r].every(Number.isFinite)
    ) {
      const now = Date.now();
      if (now - socket.lastSkillAt < 80) return;
      socket.lastSkillAt = now;

      sendToPlayers({
        t: 'skill',
        id: socket.id,
        k: data.k,
        c: validColor(data.c),
        c2: validColor(data.c2),
        x: data.x,
        y: data.y,
        z: data.z,
        r: data.r,
        sl: [1, 2, 3].includes(data.sl) ? data.sl : 1
      }, socket);
      return;
    }

    // Thả trái: lưu trạng thái để người chơi vào sau cũng nhận được.
    if (
      data.t === 'fdrop' &&
      typeof data.uid === 'string' &&
      data.uid.length > 0 &&
      data.uid.length <= 24 &&
      typeof data.fid === 'string' &&
      data.fid.length > 0 &&
      data.fid.length <= 32 &&
      [data.x, data.y, data.z].every(Number.isFinite) &&
      !droppedFruits.has(data.uid)
    ) {
      if (droppedFruits.size >= MAX_DROPPED_FRUITS) {
        const oldestUid = droppedFruits.keys().next().value;
        droppedFruits.delete(oldestUid);
        sendToPlayers({ t: 'fpick', uid: oldestUid });
      }

      const fruit = {
        uid: data.uid,
        fid: data.fid,
        x: data.x,
        y: data.y,
        z: data.z
      };

      droppedFruits.set(fruit.uid, fruit);
      sendToPlayers({ t: 'fdrop', ...fruit }, socket);
      return;
    }

    // Nhặt trái: xóa khỏi bộ nhớ server và báo cho toàn bộ người còn lại.
    if (data.t === 'fpick' && typeof data.uid === 'string') {
      if (droppedFruits.delete(data.uid)) {
        sendToPlayers({ t: 'fpick', uid: data.uid }, socket);
      }
      return;
    }

    // Boss bị hạ: báo cho mọi người để boss biến mất ở máy của họ.
    if (
      data.t === 'edead' &&
      typeof data.k === 'string' &&
      data.k.length > 0 &&
      data.k.length <= 64 &&
      Number.isFinite(data.rt)
    ) {
      const rt = Math.max(1, Math.min(3600, Math.round(data.rt)));
      if (deadBosses.size < 3000) deadBosses.set(data.k, Date.now() + rt * 1000);
      sendToPlayers({ t: 'edead', k: data.k, rt }, socket);
      return;
    }

    // Máu quái: chỉ chuyển tiếp (mỗi máy tự áp dụng nếu thấp hơn máu đang có).
    if (data.t === 'ehp' && typeof data.k === 'string' && data.k.length <= 64 && Number.isFinite(data.hp)) {
      sendToPlayers({ t: 'ehp', k: data.k, hp: data.hp }, socket);
      return;
    }

    // Vị trí quái do máy chủ-nhà (người có id nhỏ nhất) gửi, chuyển cho những người còn lại.
    if (data.t === 'epos' && Array.isArray(data.a) && data.a.length <= 30) {
      const ok = data.a.every(q => Array.isArray(q) && q.length === 3 && q.every(Number.isFinite));
      if (ok) sendToPlayers({ t: 'epos', a: data.a }, socket);
      return;
    }

    // Chat thường và gói dữ liệu cổng không gian (HTML đóng gói trong chat).
    if (data.t === 'chat') {
      sendToPlayers({
        t: 'chat',
        n: name,
        m: cleanString(data.m, 120)
      });
    }
  });

  socket.on('close', () => {
    sendToPlayers({ t: 'left', id: socket.id });
  });
});

server.on('error', error => {
  console.error('Lỗi máy chủ:', error);
});

server.listen(PORT, () => {
  console.log('Game chạy tại http://localhost:' + PORT);
});
