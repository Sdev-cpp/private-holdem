'use strict';
const store = (() => { try { localStorage.setItem('_t', '1'); return localStorage; } catch { const m = {}; return { getItem: k => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; } })();
const $ = s => document.querySelector(s);
const fmt = n => Number(n).toLocaleString('en-GB');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let ws, S = null, history = [], token = store.getItem('holdem-token');
// States are shown one at a time so each deal/bet animation can finish before the next.
const queue = []; let pumping = false, P = null;
async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const { state, at } = queue.shift();
    P = S; S = state; receivedAt = at;
    sendSeedIfNeeded();
    try { await render(queue.length > 4); } catch (e) { console.error(e); }
  }
  pumping = false;
}
let lastSeedCommit = null, mySeed = '', receivedAt = 0, actionKey = '';

// ---------------- connection ----------------
function connect(join) {
  if (window.LocalServer) { ws = window.LocalServer(handle); ws.send(JSON.stringify(join || { type: 'join', name: 'You' })); return; }
  // Only one live connection per page: close any older one so messages never arrive twice.
  if (ws && ws.close) { const old = ws; ws = null; try { old.close(); } catch {} }
  const sock = ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  sock.onopen = () => sock.send(JSON.stringify(join || { type: 'join', token }));
  sock.onmessage = e => { if (sock === ws) handle(JSON.parse(e.data)); };
  sock.onclose = () => { if (sock === ws && token && !replaced) setTimeout(() => { if (sock === ws) connect(); }, 1500); };
}
let replaced = false;
const send = o => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));

function handle(m) {
  if (m.type === 'joined') {
    token = m.token; store.setItem('holdem-token', token);
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    $('#chat-log').innerHTML = ''; m.chat.forEach(addChat);
  } else if (m.type === 'error') {
    if (!$('#app').classList.contains('hidden')) toast(m.error);
    else { $('#lg-err').textContent = m.error; token = null; store.removeItem('holdem-token'); }
  } else if (m.type === 'state') {
    if (!m.state.you) { store.removeItem('holdem-token'); token = null; location.reload(); return; }
    queue.push({ state: m.state, at: Date.now() });
    pump();
  } else if (m.type === 'chat') addChat(m.msg);
  else if (m.type === 'history') { history = m.history; renderHistory(); }
  else if (m.type === 'replaced') { replaced = true; toast('You opened the table in another tab or window. Reload this page to play here.'); }
  else if (m.type === 'kicked') { store.removeItem('holdem-token'); token = null; alert('You were removed from the table.'); location.reload(); }
}

// Your browser adds its own randomness to every shuffle.
function sendSeedIfNeeded() {
  if (S.nextCommit === lastSeedCommit) return;
  lastSeedCommit = S.nextCommit;
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  mySeed = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  send({ type: 'seed', seed: mySeed });
}

// ---------------- login ----------------
$('#lg-go').onclick = () => {
  $('#lg-err').textContent = '';
  connect({ type: 'join', name: $('#lg-name').value, password: $('#lg-pass').value, adminPassword: $('#lg-admin').value || undefined });
};
['#lg-name', '#lg-pass', '#lg-admin'].forEach(id => $(id).addEventListener('keydown', e => { if (e.key === 'Enter') $('#lg-go').click(); }));
if (window.LocalServer) connect({ type: 'join', name: 'You' });
else if (token) connect();

// ---------------- cards ----------------
const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
function cardHTML(c, cls = '') {
  if (!c || c === 'back') return `<div class="card back ${cls}"></div>`;
  const r = c[0] === 'T' ? '10' : c[0], s = SUIT[c[1]], red = 'hd'.includes(c[1]) ? 'red' : '';
  return `<div class="card ${red} ${cls}"><div class="ix"><span class="r">${r}</span><span class="s">${s}</span></div><div class="big-s">${s}</div></div>`;
}

// ---------------- table ----------------
const ANG = i => (90 + i * 40) * Math.PI / 180;
function pos(i, rx, ry, shift = 0) {
  const a = ANG(i) + shift;
  return { x: 50 + rx * Math.cos(a), y: 50 + ry * Math.sin(a) };
}

async function render(fast) {
  const before = snapshotDOM();
  const me = S.you, H = S.hand;
  $('#blinds-info').textContent = `Blinds ${fmt(S.settings.sb)}/${fmt(S.settings.bb)} · ${S.settings.timer}s timer` + (S.settings.paused ? ' · PAUSED' : '');
  $('#hand-info').textContent = H ? `Hand #${H.no}` : 'Waiting for players';
  $('#tab-admin').classList.toggle('hidden', !me.isAdmin);

  const seated = me.seat !== null;
  $('#btn-stand').classList.toggle('hidden', !seated);
  $('#btn-sitout').classList.toggle('hidden', !seated);
  $('#btn-sitout').textContent = me.sittingOut ? "I'm back" : 'Sit out';
  $('#btn-rebuy').classList.toggle('hidden', !(seated && me.chips === 0 && !(S.seats[me.seat] && S.seats[me.seat].inHand && H && H.stage !== 'done')));
  $('#btn-straddle').classList.toggle('hidden', !(seated && S.settings.straddle));
  $('#btn-straddle').textContent = me.straddle ? 'Straddle: ON' : 'Straddle: off';
  $('#btn-straddle').classList.toggle('on', !!me.straddle);

  const offset = seated ? me.seat : 0;
  const live = H && H.stage !== 'done';
  const winners = new Set();
  if (H && H.results) H.results.forEach(p => p.winners.forEach(w => winners.add(w.seat)));

  let html = '';
  S.seats.forEach((s, seat) => {
    const i = (seat - offset + 9) % 9;
    const p = pos(i, 52, 60);
    if (!s) {
      const canSit = !seated || !live || !(S.seats[me.seat] && S.seats[me.seat].inHand && !S.seats[me.seat].folded);
      const label = !canSit ? 'Empty' : seated ? '<span class="def">Empty</span><span class="alt">Move here</span>' : 'Sit here';
      html += `<div class="seat empty ${canSit ? 'can-sit' : ''} ${seated ? 'moving' : ''}" style="left:${p.x}%;top:${p.y}%" data-sit="${seat}"><div class="cards"></div><div class="plate">${label}</div></div>`;
      return;
    }
    const acting = live && H.actor === seat;
    let status = '';
    if (s.allIn && live) status = '<b class="allin">ALL-IN</b>';
    else if (s.folded && live) status = 'Folded';
    else if (s.sittingOut) status = 'Sitting out';
    else if (s.chips === 0 && !s.inHand) status = 'Busted';
    if (!s.connected) status += (status ? ' · ' : '') + 'Away';
    const cards = s.cards ? s.cards.map(c => cardHTML(c)).join('') : '';
    let timer = '';
    if (acting) timer = `<div class="timer" data-timer="1"><div></div></div>`;
    const cls = ['seat', acting && 'acting', s.folded && live && 'folded', (s.sittingOut || (!s.inHand && H && live)) && 'out', s.id === me.id && 'me', H && H.stage === 'done' && winners.has(seat) && 'winner'].filter(Boolean).join(' ');
    html += `<div class="${cls}" data-seat="${seat}" style="left:${p.x}%;top:${p.y}%"><div class="cards">${cards}</div><div class="plate"><div class="name">${esc(s.name)}${s.isAdmin ? '<span class="tag">HOST</span>' : ''}${s.isBot ? '<span class="tag">BOT</span>' : ''}</div><div class="chips">${fmt(s.chips)}</div>${status ? `<div class="status">${status}</div>` : ''}${timer}</div></div>`;
    if (s.bet > 0 && live) {
      const b = pos(i, 32, 30);
      html += `<div class="bet" data-seat="${seat}" style="left:${b.x}%;top:${b.y}%"><span class="chip"></span>${fmt(s.bet)}</div>`;
    }
    if (H && live && H.straddleSeat === seat && H.stage === 'preflop') {
      const t = pos(i, 40, 42, -0.3);
      html += `<div class="str" style="left:${t.x}%;top:${t.y}%">STR</div>`;
    }
    if (H && H.button === seat) {
      const d = pos(i, 38, 40, 0.28);
      html += `<div class="dealer" style="left:${d.x}%;top:${d.y}%">D</div>`;
    }
  });
  $('#seats').innerHTML = html;
  document.querySelectorAll('.seat.can-sit').forEach(el => el.onclick = () => send({ type: 'sit', seat: Number(el.dataset.sit) }));

  // center
  const onTable = S.seats.reduce((a, s) => a + (s && live ? s.bet : 0), 0);
  $('#pot').textContent = H && (H.pot + onTable) > 0 ? `Pot ${fmt(H.pot + onTable)}` : '';
  if (H && H.stage === 'done' && H.results) {
    const total = H.results.reduce((a, r) => a + r.amount, 0);
    $('#pot').textContent = `Pot ${fmt(total)}`;
  }
  $('#board').innerHTML = H ? H.board.map(c => cardHTML(c)).join('') : '';
  $('#result').innerHTML = H && H.stage === 'done' && H.results ? H.results.map(r =>
    r.winners.map(w => `${esc(w.name)} wins ${fmt(w.won)}${r.winners.length > 1 || H.results.length > 1 ? ` (${r.pot.toLowerCase()})` : ''}${w.descr !== 'uncontested' ? ' with ' + esc(w.descr) : ''}`).join(' · ')
  ).join('<br>') : (S.settings.paused ? 'Game paused by host' : (!H || H.stage === 'done' ? (S.seats.filter(s => s && s.chips > 0 && !s.sittingOut).length < 2 ? 'Waiting for at least 2 players…' : '') : ''));

  renderActions();
  renderFair();
  if (me.isAdmin) renderAdmin();
  tickTimers();
  if (!fast) await animate(P, S, before);
}

function renderActions() {
  const o = S.options, H = S.hand, me = S.you;
  const key = o ? `${H.no}-${H.stage}-${H.currentBet}-${H.actor}` : (me.seat === null ? 'spect' : 'wait');
  if (key === actionKey) return;
  actionKey = key;
  const box = $('#actions');
  if (me.seat === null) { box.innerHTML = `<span class="msg">You're watching. Click an empty seat to sit down with ${fmt(S.settings.startStack)} chips${me.hasStack ? ' (or your saved stack)' : ''}.</span>`; return; }
  if (!o) { box.innerHTML = `<span class="msg">${me.sittingOut ? "You're sitting out." : 'Waiting for your turn…'}</span>`; return; }

  const myBet = S.seats[me.seat].bet;
  const onTable = S.seats.reduce((a, s) => a + (s ? s.bet : 0), 0);
  const potTotal = H.pot + onTable;
  let html = `<button class="btn big fold" data-a="fold">Fold</button>`;
  html += o.canCheck ? `<button class="btn big callb" data-a="check">Check</button>`
    : `<button class="btn big callb" data-a="call">Call ${fmt(o.toCall)}${o.toCall >= me.chips ? ' (all-in)' : ''}</button>`;
  if (o.canRaise) {
    const label = o.isBet ? 'Bet' : 'Raise to';
    const preset = f => Math.max(o.minTo, Math.min(o.maxTo, Math.round(H.currentBet + f * (potTotal + (H.currentBet - myBet)))));
    html += `<div class="raise-box">
      <div class="raise-row">
        <button class="btn small" data-p="${preset(0.5)}">½ pot</button>
        <button class="btn small" data-p="${preset(0.75)}">¾ pot</button>
        <button class="btn small" data-p="${preset(1)}">Pot</button>
        <button class="btn small" data-p="${o.maxTo}">All-in</button>
      </div>
      <div class="raise-row">
        <input type="range" id="r-range" min="${o.minTo}" max="${o.maxTo}" step="${S.settings.sb}" value="${o.minTo}">
        <input type="number" id="r-num" min="${o.minTo}" max="${o.maxTo}" value="${o.minTo}">
        <button class="btn primary big" id="r-go">${label} ${fmt(o.minTo)}</button>
      </div></div>`;
  }
  box.innerHTML = html;
  box.querySelectorAll('[data-a]').forEach(b => b.onclick = () => send({ type: 'act', action: b.dataset.a }));
  if (o.canRaise) {
    const label = o.isBet ? 'Bet' : 'Raise to';
    const set = v => {
      v = Math.max(o.minTo, Math.min(o.maxTo, Math.floor(Number(v) || o.minTo)));
      $('#r-range').value = v; $('#r-num').value = v;
      $('#r-go').textContent = v === o.maxTo ? `All-in ${fmt(v)}` : `${label} ${fmt(v)}`;
    };
    $('#r-range').oninput = e => set(e.target.value);
    $('#r-num').onchange = e => set(e.target.value);
    box.querySelectorAll('[data-p]').forEach(b => b.onclick = () => set(b.dataset.p));
    $('#r-go').onclick = () => send({ type: 'act', action: 'raise', amount: Number($('#r-num').value) });
  }
}

function tickTimers() {
  const H = S && S.hand;
  document.querySelectorAll('[data-timer]').forEach(el => {
    if (!H) return;
    const left = Math.max(0, H.timeLeft - (Date.now() - receivedAt));
    const pct = left / (S.settings.timer * 1000) * 100;
    el.firstChild.style.width = pct + '%';
    el.classList.toggle('low', left < 10000);
  });
}
setInterval(tickTimers, 250);

$('#btn-stand').onclick = () => send({ type: 'stand' });
$('#btn-sitout').onclick = () => send({ type: 'sitout', value: !S.you.sittingOut });
$('#btn-rebuy').onclick = () => send({ type: 'rebuy' });
$('#btn-straddle').onclick = () => send({ type: 'straddle', value: !S.you.straddle });

// keyboard shortcuts: F fold, C check/call, R raise
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || !S || !S.options) return;
  const k = e.key.toLowerCase();
  if (k === 'f') send({ type: 'act', action: 'fold' });
  if (k === 'c') send({ type: 'act', action: S.options.canCheck ? 'check' : 'call' });
  if (k === 'r' && $('#r-go')) $('#r-go').click();
});

// ---------------- side tabs ----------------
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + t.dataset.tab));
});

// ---------------- chat ----------------
function addChat(m) {
  const log = $('#chat-log');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const d = document.createElement('div');
  if (m.from === null) { d.className = 'sys'; d.textContent = m.text; }
  else { d.className = 'm'; const b = document.createElement('b'); b.textContent = m.from + ': '; d.append(b, document.createTextNode(m.text)); }
  log.append(d);
  if (atBottom) log.scrollTop = log.scrollHeight;
}
$('#chat-form').onsubmit = e => {
  e.preventDefault();
  const v = $('#chat-input').value.trim();
  if (v) send({ type: 'chat', text: v });
  $('#chat-input').value = '';
};

// ---------------- hand history ----------------
const STREET_NAME = { preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River' };
function renderHistory() {
  const open = new Set([...document.querySelectorAll('.hh[open]')].map(d => d.dataset.no));
  if (!history.length) { $('#history').innerHTML = '<p class="sys" style="color:var(--muted)">No hands played yet.</p>'; return; }
  $('#history').innerHTML = history.map(h => {
    const time = new Date(h.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const summary = h.results.map(r => r.winners.map(w => `${esc(w.name)} +${fmt(w.won)}`).join(', ')).join(' · ');
    const seatName = s => (h.players.find(p => p.seat === s) || {}).name || '?';
    let body = `<h4>Players</h4>` + h.players.map(p =>
      `<div class="line">${esc(p.name)}${p.seat === h.button ? ' (D)' : ''}${p.seat === h.sbSeat ? ' (SB)' : ''}${p.seat === h.bbSeat ? ' (BB)' : ''}${p.seat === h.straddleSeat ? ' (STR)' : ''} · <span class="amt">${fmt(p.startChips)}</span> ${p.cards ? p.cards.map(c => cardHTML(c, 'mini')).join('') : ''}</div>`).join('');
    let street = null;
    for (const e of h.log) {
      if (e.board) { street = e.street; body += `<h4>${STREET_NAME[street]} ${e.board.map(c => cardHTML(c, 'mini')).join('')}</h4>`; continue; }
      if (e.street !== street) { street = e.street; body += `<h4>${STREET_NAME[street]}</h4>`; }
      body += `<div class="line">${esc(e.name)} ${e.action}${e.amount !== undefined && e.action !== 'folds' && e.action !== 'checks' ? ` <span class="amt">${fmt(e.amount)}</span>` : ''}${e.allIn ? ' and is all-in' : ''}</div>`;
    }
    if (h.showdown.length) body += `<h4>Showdown</h4>` + h.showdown.map(s => `<div class="line">${esc(s.name)} shows ${s.cards.map(c => cardHTML(c, 'mini')).join('')} ${esc(s.descr)}</div>`).join('');
    body += `<h4>Result</h4>` + h.results.map(r => r.winners.map(w =>
      `<div class="line win">${esc(w.name)} wins ${fmt(w.won)} from the ${r.pot.toLowerCase()}${w.descr !== 'uncontested' ? ' with ' + esc(w.descr) : ''}</div>`).join('')).join('');
    body += `<h4>Shuffle proof</h4><div class="mono">Commit: ${h.fair.commit}<br>Server seed: ${h.fair.serverSeed}<br>Player seeds: ${esc(h.fair.clientSeeds)}</div>
      <button class="btn small" style="margin-top:8px" data-verify="${h.no}">Verify this shuffle</button> <span id="vr-${h.no}"></span>`;
    return `<details class="hh" data-no="${h.no}" ${open.has(String(h.no)) ? 'open' : ''}><summary><span>#${h.no} · ${time} · ${fmt(h.sb)}/${fmt(h.bb)}</span><span class="w">${summary}</span></summary><div class="body">${body}</div></details>`;
  }).join('');
  document.querySelectorAll('[data-verify]').forEach(b => b.onclick = () => verify(history.find(h => h.no == b.dataset.verify)));
}

// ---------------- provably fair verification (runs in your browser) ----------------
const hex2bytes = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
const bytes2hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function reshuffle(serverSeed, clientSeeds, handNo) {
  const key = await crypto.subtle.importKey('raw', hex2bytes(serverSeed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  let counter = 0, buf = new DataView(new ArrayBuffer(0)), pos = 0;
  const enc = new TextEncoder();
  async function nextU32() {
    if (pos + 4 > buf.byteLength) { buf = new DataView(await crypto.subtle.sign('HMAC', key, enc.encode(`${clientSeeds}:${handNo}:${counter++}`))); pos = 0; }
    const v = buf.getUint32(pos); pos += 4; return v;
  }
  async function randInt(n) { const limit = Math.floor(0x100000000 / n) * n; let x; do { x = await nextU32(); } while (x >= limit); return x % n; }
  const deck = [];
  for (const s of 'shdc') for (const r of '23456789TJQKA') deck.push(r + s);
  for (let i = deck.length - 1; i > 0; i--) { const j = await randInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  return deck;
}
async function verify(h) {
  const out = $('#vr-' + h.no);
  out.textContent = 'Checking…';
  const hash = bytes2hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(h.fair.serverSeed)));
  const hashOk = hash === h.fair.commit;
  const deck = await reshuffle(h.fair.serverSeed, h.fair.clientSeeds, h.no);
  const deckOk = deck.join() === h.fair.deck.join();
  const dealt = new Set(deck);
  const cardsOk = h.board.every(c => dealt.has(c)) && h.players.every(p => !p.cards || p.cards.every(c => deck.indexOf(c) < 2 * h.players.length));
  const ok = hashOk && deckOk && cardsOk;
  out.innerHTML = ok ? '<span class="ok">✓ Fair: seed matches the commit shown before the hand, and the deck re-shuffles identically.</span>'
    : `<span class="bad">✗ Failed (${!hashOk ? 'seed does not match commit' : !deckOk ? 'deck mismatch' : 'cards mismatch'})</span>`;
}

function renderFair() {
  const H = S.hand;
  $('#fair').innerHTML = `<div class="fair">
    <p>Every deck is shuffled with a Fisher-Yates shuffle driven by a cryptographically secure random generator, the same approach the big poker sites use.</p>
    <p>On top of that, it is <b>provably fair</b>: before each hand the server locks in a secret seed and shows you its fingerprint (the commit). Your browser then adds its own random seed, so nobody, not even the host, can know or steer the deck in advance. After the hand the secret is revealed and you can re-shuffle the deck yourself from the hand history.</p>
    ${H ? `<div class="box"><div class="muted" style="color:var(--muted);font-size:12px">Hand #${H.no} commit</div><div class="mono">${H.commit}</div></div>` : ''}
    <div class="box"><div style="color:var(--muted);font-size:12px">Next hand commit (already locked)</div><div class="mono">${S.nextCommit}</div></div>
    <div class="box"><div style="color:var(--muted);font-size:12px">Your seed for the next hand</div><div class="mono">${mySeed}</div></div>
  </div>`;
}

// ---------------- admin ----------------
let adminKey = '';
function renderAdmin() {
  const st = S.settings;
  const key = JSON.stringify([st, S.players]);
  if (key === adminKey && document.activeElement && $('#admin').contains(document.activeElement)) return;
  adminKey = key;
  $('#admin').innerHTML = `<div class="admin">
    <h3>Table settings</h3>
    <div class="grid">
      <label>Small blind<input id="ad-sb" type="number" value="${st.sb}"></label>
      <label>Big blind<input id="ad-bb" type="number" value="${st.bb}"></label>
      <label>Action timer (s)<input id="ad-timer" type="number" value="${st.timer}"></label>
      <label>Buy-in / rebuy<input id="ad-stack" type="number" value="${st.startStack}"></label>
    </div>
    <label class="check"><input type="checkbox" id="ad-straddle" ${st.straddle ? 'checked' : ''}> Allow straddle (UTG posts 2× big blind)</label>
    <div class="row"><button class="btn primary small" id="ad-save">Save settings</button>
      <button class="btn small" id="ad-pause">${st.paused ? 'Resume game' : 'Pause game'}</button></div>
    <h3>Test bots</h3>
    <div class="row"><button class="btn small" id="ad-addbot">Add bot</button>
      <button class="btn small danger" id="ad-rmbots">Remove all bots</button></div>
    <h3>Players</h3>
    <table>${S.players.map(p => `<tr><td>${esc(p.name)}${p.connected ? '' : ' <span style="color:var(--muted)">(away)</span>'}<br><span style="color:var(--muted);font-size:11px">${p.seat === null ? 'watching' : 'seat ' + (p.seat + 1)} · rebuys ${p.rebuys}${p.pendingChips !== null ? ' · → ' + fmt(p.pendingChips) + ' after hand' : ''}</span></td>
      <td><input type="number" data-chips="${p.id}" value="${p.chips}"></td>
      <td><button class="btn small" data-setchips="${p.id}">Set</button></td>
      <td>${p.id === S.you.id ? '' : `<button class="btn small danger" data-kick="${p.id}">Kick</button>`}</td></tr>`).join('')}</table>
  </div>`;
  $('#ad-save').onclick = () => send({ type: 'admin', op: 'settings', settings: { sb: $('#ad-sb').value, bb: $('#ad-bb').value, timer: $('#ad-timer').value, startStack: $('#ad-stack').value, straddle: $('#ad-straddle').checked } });
  $('#ad-addbot').onclick = () => send({ type: 'admin', op: 'addbot' });
  $('#ad-rmbots').onclick = () => send({ type: 'admin', op: 'removebots' });
  $('#ad-pause').onclick = () => send({ type: 'admin', op: 'settings', settings: { paused: !st.paused } });
  document.querySelectorAll('[data-setchips]').forEach(b => b.onclick = () => send({ type: 'admin', op: 'chips', id: b.dataset.setchips, amount: document.querySelector(`[data-chips="${b.dataset.setchips}"]`).value }));
  document.querySelectorAll('[data-kick]').forEach(b => b.onclick = () => { if (confirm('Remove this player from the table?')) send({ type: 'admin', op: 'kick', id: b.dataset.kick }); });
}

let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2500); }

// ---------------- sound (synthesised in the browser) ----------------
const Sound = (() => {
  let ctx, master;
  let vol = Number(store.getItem('holdem-vol') ?? 0.7), muted = store.getItem('holdem-mute') === '1';
  function ac() {
    if (!ctx) { ctx = new (window.AudioContext || window.webkitAudioContext)(); master = ctx.createGain(); master.connect(ctx.destination); apply(); }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  function apply() { if (master) master.gain.value = muted ? 0 : vol; }
  function noise(dur) { const c = ac(), b = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const s = c.createBufferSource(); s.buffer = b; return s; }
  function env(g, t, a, peak, dec) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + dec); }
  function burst(t, { dur = 0.1, type = 'bandpass', freq = 1000, q = 1, peak = 0.5, att = 0.005, dec = 0.08, sweepTo = null }) {
    const c = ac(), n = noise(dur + 0.05), f = c.createBiquadFilter(), g = c.createGain();
    f.type = type; f.frequency.setValueAtTime(freq, t); if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur); f.Q.value = q;
    env(g, t, att, peak, dec); n.connect(f).connect(g).connect(master); n.start(t); n.stop(t + dur + 0.05);
  }
  function tone(t, freq, peak, dec, type = 'sine', att = 0.004, drop = 1) { const c = ac(), o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(freq, t); if (drop !== 1) o.frequency.exponentialRampToValueAtTime(freq * drop, t + dec); env(g, t, att, peak, dec); o.connect(g).connect(master); o.start(t); o.stop(t + att + dec + 0.05); }
  const ok = () => { if (muted) return false; try { ac(); return true; } catch { return false; } };
  const now = (d = 0) => ctx.currentTime + d;
  return {
    get muted() { return muted; }, get vol() { return vol; },
    setVol(v) { vol = v; store.setItem('holdem-vol', v); apply(); },
    toggleMute() { muted = !muted; store.setItem('holdem-mute', muted ? '1' : '0'); apply(); },
    unlock() { try { ac(); } catch {} },
    card(d = 0) { if (!ok()) return; const t = now(d); burst(t, { dur: 0.13, type: 'lowpass', freq: 1400, sweepTo: 700, q: 0.7, peak: 0.32, att: 0.02, dec: 0.11 }); tone(t + 0.1, 150, 0.12, 0.06, 'sine', 0.004, 0.6); },
    flip(d = 0) { if (!ok()) return; const t = now(d); burst(t, { dur: 0.05, type: 'bandpass', freq: 1300, q: 0.9, peak: 0.25, att: 0.004, dec: 0.04 }); },
    chip(d = 0) { if (!ok()) return; let t = now(d); const hits = 3 + Math.floor(Math.random() * 2);
      for (let i = 0; i < hits; i++) { const amp = 0.5 * Math.pow(0.75, i);
        burst(t, { dur: 0.012, type: 'highpass', freq: 2500, q: 0.7, peak: amp * 0.6, att: 0.0005, dec: 0.008 });
        tone(t, 2300 + Math.random() * 300, amp * 0.35, 0.035, 'sine', 0.0005); tone(t, 3600 + Math.random() * 400, amp * 0.17, 0.035, 'sine', 0.0005);
        t += 0.03 + Math.random() * 0.035; } },
    knock() { if (!ok()) return; for (const k of [0, 0.22]) { const t = now(k); tone(t, 140, 0.7, 0.16, 'sine', 0.002, 0.5); burst(t, { dur: 0.05, type: 'lowpass', freq: 600, q: 0.7, peak: 0.3, att: 0.002, dec: 0.05 }); } },
    fold() { if (!ok()) return; burst(now(), { dur: 0.28, type: 'bandpass', freq: 500, sweepTo: 1600, q: 0.8, peak: 0.3, att: 0.05, dec: 0.22 }); },
    ding() { if (!ok()) return; tone(now(), 659.25, 0.25, 0.7, 'sine', 0.02); tone(now(0.16), 987.77, 0.25, 0.7, 'sine', 0.02); },
    win() { if (!ok()) return; [392, 493.88, 587.33, 783.99].forEach((f, i) => tone(now(i * 0.1), f, 0.22, 0.6 + i * 0.1, 'sine', 0.02)); this.chip(0.4); this.chip(0.55); },
  };
})();
document.addEventListener('pointerdown', () => Sound.unlock(), { once: true });
$('#btn-mute').onclick = () => { Sound.toggleMute(); syncSoundUI(); };
$('#vol').oninput = e => { Sound.setVol(Number(e.target.value)); if (Sound.muted) Sound.toggleMute(); syncSoundUI(); };
function syncSoundUI() { $('#btn-mute').textContent = Sound.muted ? '🔇' : '🔊'; $('#vol').value = Sound.vol; }
syncSoundUI();

// ---------------- animations ----------------
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = ms => new Promise(r => setTimeout(r, ms));
const tableBox = () => $('#table').getBoundingClientRect();
function center(el) { const r = el.getBoundingClientRect(), t = tableBox(); return { x: r.left + r.width / 2 - t.left, y: r.top + r.height / 2 - t.top }; }
const DEALER = () => { const t = tableBox(); return { x: t.width * 0.5, y: t.height * 0.12 }; };
const POT = () => center($('#pot'));

function snapshotDOM() {
  const bets = {}, cards = {};
  document.querySelectorAll('.bet[data-seat]').forEach(el => bets[el.dataset.seat] = { pt: center(el), html: el.outerHTML });
  document.querySelectorAll('.seat[data-seat]').forEach(el => { const c = el.querySelector('.cards'); if (c && c.children.length) cards[el.dataset.seat] = { pt: center(c), html: c.innerHTML }; });
  return { bets, cards };
}
function ghost(html, pt, cls = '') {
  const d = document.createElement('div'); d.className = 'fxg ' + cls; d.innerHTML = html;
  d.style.left = pt.x + 'px'; d.style.top = pt.y + 'px'; $('#fx').append(d); return d;
}
function move(el, from, to, ms, more = {}) {
  return el.animate([{ transform: `translate(-50%,-50%) translate(${from.x - to.x}px,${from.y - to.y}px) ${more.r0 || ''}`, opacity: more.o0 ?? 1 },
                     { transform: `translate(-50%,-50%) ${more.r1 || ''}`, opacity: more.o1 ?? 1 }],
    { duration: ms, easing: more.ease || 'cubic-bezier(.2,.8,.25,1)', fill: 'forwards' }).finished;
}
// fly an element that's already in place in from `from` (table coords)
function flyIn(el, from, ms, delay = 0) {
  const c = center(el);
  return el.animate([{ transform: `translate(${from.x - c.x}px,${from.y - c.y}px) rotate(-20deg)`, opacity: 0.6 }, { transform: 'none', opacity: 1 }],
    { duration: ms, delay, easing: 'cubic-bezier(.2,.8,.25,1)', fill: 'backwards' }).finished;
}

async function animate(P, S, before) {
  if (reduce || !P || !S.hand) return;
  const H = S.hand, PH = P.hand;
  const newHand = !PH || PH.no !== H.no;
  const jobs = [];
  // Hide anything that is about to be animated in, straight away, so it never flashes up early.
  if (PH && !newHand && H.board.length > PH.board.length)
    [...document.querySelectorAll('#board .card')].slice(PH.board.length).forEach(c => c.style.visibility = 'hidden');
  if (PH && !newHand) S.seats.forEach((s, i) => {
    const old = P.seats[i];
    if (s && old && s.id === old.id && s.cards && old.cards && old.cards[0] === 'back' && s.cards[0] !== 'back')
      document.querySelectorAll(`.seat[data-seat="${i}"] .cards .card`).forEach(el => el.style.visibility = 'hidden');
  });
  if (newHand) document.querySelectorAll('.seat .cards .card').forEach(c => c.style.visibility = 'hidden');

  // bets swept into the pot when a street ends (or the hand ends)
  const streetChanged = PH && !newHand && (PH.board.length !== H.board.length || (PH.stage !== 'done' && H.stage === 'done'));
  if (streetChanged) {
    const pot = POT();
    const keys = Object.keys(before.bets);
    if (keys.length) {
      Sound.chip();
      await Promise.all(keys.map(k => { const g = ghost(before.bets[k].html, before.bets[k].pt); return move(g, before.bets[k].pt, pot, 380, { ease: 'ease-in', o1: 0 }).then(() => g.remove()); }));
    }
  }

  if (newHand) {
    // deal: two rounds, starting left of the button
    const order = [];
    for (let i = 1; i <= 9; i++) { const s = (H.button + i) % 9; if (S.seats[s] && S.seats[s].inHand) order.push(s); }
    const from = DEALER();
    document.querySelectorAll('.seat .cards .card').forEach(c => c.style.visibility = 'hidden');
    let k = 0;
    for (let r = 0; r < 2; r++) for (const s of order) {
      const el = document.querySelector(`.seat[data-seat="${s}"] .cards .card:nth-child(${r + 1})`);
      if (!el) continue;
      const d = k++ * 110;
      setTimeout(() => { el.style.visibility = ''; Sound.card(); flyIn(el, from, 360); }, d);
    }
    await wait(k * 110 + 380);
    return;
  }

  // a player acted
  if (PH && H.seq !== PH.seq && H.last) {
    const L = H.last, seatEl = document.querySelector(`.seat[data-seat="${L.seat}"]`);
    if (L.action === 'check') Sound.knock();
    else if (L.action === 'fold') {
      Sound.fold();
      const c = before.cards[L.seat];
      if (c) { const g = ghost(c.html, c.pt, 'cards-ghost'); jobs.push(move(g, c.pt, DEALER(), 420, { ease: 'ease-in', r1: 'rotate(30deg) scale(.6)', o1: 0 }).then(() => g.remove())); }
    } else {
      Sound.chip();
      const bet = document.querySelector(`.bet[data-seat="${L.seat}"]`);
      if (bet && seatEl) {
        const from = center(seatEl.querySelector('.plate')), to = center(bet);
        for (let i = 0; i < 3; i++) { const g = ghost('<span class="chip"></span>', from); jobs.push(move(g, from, to, 300 + i * 50).then(() => g.remove())); }
        bet.animate([{ transform: 'translate(-50%,-50%) scale(1.25)' }, { transform: 'translate(-50%,-50%) scale(1)' }], { duration: 220, delay: 300 });
      }
    }
  }

  // hole cards turned face up (showdown or all-in)
  if (PH && PH.no === H.no) {
    const reveal = [];
    S.seats.forEach((s, i) => {
      const old = P.seats[i];
      if (s && old && s.id === old.id && s.cards && old.cards && old.cards[0] === 'back' && s.cards[0] !== 'back') reveal.push(i);
    });
    for (const i of reveal) {
      const els = [...document.querySelectorAll(`.seat[data-seat="${i}"] .cards .card`)];
      els.forEach(el => el.style.visibility = 'hidden');
      const backs = els.map(el => { const g = ghost(cardHTML('back'), center(el), 'cards-ghost'); return g; });
      await Promise.all(backs.map(g => g.animate([{ transform: 'translate(-50%,-50%) scaleX(1)' }, { transform: 'translate(-50%,-50%) scaleX(0)' }], { duration: 120, fill: 'forwards' }).finished));
      backs.forEach(g => g.remove());
      Sound.flip();
      els.forEach(el => { el.style.visibility = ''; el.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 150 }); });
      await wait(260);
    }
    if (reveal.length) await wait(250);
  }

  // new board cards slide out face down and flip
  if (PH && H.board.length > PH.board.length) {
    const cards = [...document.querySelectorAll('#board .card')].slice(PH.board.length);
    cards.forEach(c => c.style.visibility = 'hidden');
    const from = DEALER();
    for (const c of cards) {
      const pt = center(c);
      const g = ghost(cardHTML('back'), pt, 'board-ghost');
      Sound.card();
      await move(g, from, pt, 320, { r0: 'rotate(-20deg)' });
      await wait(40);
      c._g = g;
    }
    await wait(100);
    for (const c of cards) {
      await c._g.animate([{ transform: 'translate(-50%,-50%) scaleX(1)' }, { transform: 'translate(-50%,-50%) scaleX(0)' }], { duration: 110, fill: 'forwards' }).finished;
      c._g.remove(); c.style.visibility = '';
      Sound.flip();
      await c.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 130 }).finished;
      await wait(60);
    }
  }

  // pot pushed to the winner(s)
  if (H.stage === 'done' && H.results && (!PH || PH.stage !== 'done')) {
    Sound.win();
    const pot = POT();
    for (const r of H.results) for (const w of r.winners) {
      const seatEl = document.querySelector(`.seat[data-seat="${w.seat}"] .plate`);
      if (!seatEl) continue;
      const to = center(seatEl);
      for (let i = 0; i < 6; i++) { const g = ghost('<span class="chip"></span>', pot); jobs.push(wait(i * 60).then(() => move(g, pot, to, 600, { o1: 0.3 })).then(() => g.remove())); }
    }
  }

  // your turn
  if (S.options && !P.options) Sound.ding();
  await Promise.all(jobs);
}
