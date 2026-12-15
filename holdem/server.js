const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Game } = require('./game');

const PORT = process.env.PORT || 3000;
const ROOM_PASSWORD = process.env.ROOM_PASSWORD || 'poker';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  let url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(PUBLIC, url));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 8 * 1024 });
const clients = new Map(); // ws -> player

const chatLog = [];
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'state.json');
const game = new Game(evt => {
  if (evt.chat) {
    chatLog.push(evt.chat);
    if (chatLog.length > 200) chatLog.shift();
    for (const [ws, p] of clients) if (p) send(ws, { type: 'chat', msg: evt.chat });
  }
  scheduleBroadcast();
});

try { game.restore(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))); console.log('Restored saved chip counts'); } catch {}
let saveT = null;
function save() {
  if (saveT) return;
  saveT = setTimeout(() => {
    saveT = null;
    try { fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true }); fs.writeFileSync(DATA_FILE, JSON.stringify(game.snapshot())); } catch (e) { console.error('save failed', e.message); }
  }, 2000);
}

let pending = false;
function scheduleBroadcast() {
  save();
  if (pending) return;
  pending = true;
  setImmediate(() => {
    pending = false;
    const lastNo = game.history[0] ? game.history[0].no : 0;
    for (const [ws, p] of clients) {
      if (!p) continue;
      send(ws, { type: 'state', state: game.viewFor(p) });
      if (p && p._histNo !== lastNo) { p._histNo = lastNo; send(ws, { type: 'history', history: game.historyFor(p) }); }
    }
  });
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function cleanName(n) {
  return String(n || '').replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, 16);
}

wss.on('connection', ws => {
  clients.set(ws, null);
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    const p = clients.get(ws);
    const err = e => { if (typeof e === 'string' && e !== 'kicked') send(ws, { type: 'error', error: e }); };

    if (m.type === 'join') {
      if (m.token) {
        const q = game.byToken(m.token);
        if (q) {
          for (const [w, x] of clients) if (x === q && w !== ws) { send(w, { type: 'replaced' }); clients.set(w, null); w.close(); }
          q.connected = true; q._histNo = -1;
          clients.set(ws, q);
          send(ws, { type: 'joined', token: q.token, chat: chatLog });
          game.maybeStart();
          return scheduleBroadcast();
        }
      }
      if (m.password !== ROOM_PASSWORD) return err('Wrong room password');
      const name = cleanName(m.name);
      if (!name) return err('Enter a nickname');
      const isAdmin = !!m.adminPassword && m.adminPassword === ADMIN_PASSWORD;
      if (m.adminPassword && !isAdmin) return err('Wrong admin password');
      const existing = game.byName(name);
      if (existing) {
        // Returning player on a new browser: reclaim their stack if they're not online right now.
        if (existing.connected) return err('That name is taken');
        existing.connected = true; existing._histNo = -1;
        if (isAdmin) existing.isAdmin = true;
        clients.set(ws, existing);
        send(ws, { type: 'joined', token: existing.token, chat: chatLog });
        game.chat(null, `${existing.name} is back`);
        game.maybeStart();
        return;
      }
      const q = game.addPlayer(name, isAdmin);
      q._histNo = -1;
      clients.set(ws, q);
      send(ws, { type: 'joined', token: q.token, chat: chatLog });
      game.chat(null, `${name} joined${isAdmin ? ' (admin)' : ''}`);
      return;
    }
    if (!p || !game.players.has(p.id)) return err('Please join first');

    switch (m.type) {
      case 'seed': p.clientSeed = String(m.seed || '').slice(0, 64); break;
      case 'sit': err(game.sit(p, Number(m.seat))); break;
      case 'stand': game.stand(p); break;
      case 'sitout': game.setSitOut(p, m.value); break;
      case 'straddle': game.setStraddle(p, m.value); break;
      case 'rebuy': err(game.rebuy(p)); break;
      case 'act': err(game.act(p, m.action, m.amount)); break;
      case 'chat': {
        const t = String(m.text || '').trim().slice(0, 300);
        if (t) game.chat(p, t);
        break;
      }
      case 'admin': {
        if (!p.isAdmin) return err('Admin only');
        if (m.op === 'chips') err(game.adminSetChips(m.id, m.amount));
        else if (m.op === 'settings') err(game.adminSettings(m.settings || {}));
        else if (m.op === 'addbot') err(game.addBot());
        else if (m.op === 'removebots') game.removeBots();
        else if (m.op === 'kick') {
          for (const [w, x] of clients) if (x && x.id === m.id) { send(w, { type: 'kicked' }); clients.set(w, null); }
          err(game.adminKick(m.id));
        }
        break;
      }
    }
  });
  ws.on('close', () => {
    const p = clients.get(ws);
    clients.delete(ws);
    if (p && ![...clients.values()].includes(p)) { p.connected = false; scheduleBroadcast(); }
  });
});

// Keep the timer display in sync roughly every 5s even without actions.
setInterval(scheduleBroadcast, 5000);

server.listen(PORT, () => {
  console.log(`Hold'em table running on http://localhost:${PORT}`);
  if (!process.env.ROOM_PASSWORD) console.log('Room password: poker  (set ROOM_PASSWORD to change)');
  if (!process.env.ADMIN_PASSWORD) console.log('Admin password: admin  (set ADMIN_PASSWORD to change)');
});
