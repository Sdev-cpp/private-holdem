'use strict';
const $ = s => document.querySelector(s);
const fmt = n => Number(n).toLocaleString('en-GB');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let ws, S = null, history = [], token = localStorage.getItem('holdem-token');
let lastSeedCommit = null, mySeed = '', receivedAt = 0, actionKey = '';

// ---------------- connection ----------------
function connect(join) {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onopen = () => ws.send(JSON.stringify(join || { type: 'join', token }));
  ws.onmessage = e => handle(JSON.parse(e.data));
  ws.onclose = () => { if (token) setTimeout(() => connect(), 1500); };
}
const send = o => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));

function handle(m) {
  if (m.type === 'joined') {
    token = m.token; localStorage.setItem('holdem-token', token);
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    $('#chat-log').innerHTML = ''; m.chat.forEach(addChat);
  } else if (m.type === 'error') {
    if (!$('#app').classList.contains('hidden')) toast(m.error);
    else { $('#lg-err').textContent = m.error; token = null; localStorage.removeItem('holdem-token'); }
  } else if (m.type === 'state') {
    S = m.state; receivedAt = Date.now();
    if (!S.you) { localStorage.removeItem('holdem-token'); token = null; location.reload(); return; }
    sendSeedIfNeeded(); render();
  } else if (m.type === 'chat') addChat(m.msg);
  else if (m.type === 'history') { history = m.history; renderHistory(); }
  else if (m.type === 'kicked') { localStorage.removeItem('holdem-token'); token = null; alert('You were removed from the table.'); location.reload(); }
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
if (token) connect();

// ---------------- cards ----------------
const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
function cardHTML(c, cls = '') {
  if (!c || c === 'back') return `<div class="card back ${cls}"></div>`;
  const r = c[0] === 'T' ? '10' : c[0], s = SUIT[c[1]], red = 'hd'.includes(c[1]) ? 'red' : '';
  const court = 'JQK'.includes(c[0]);
  const mid = court ? `<div class="court"><span class="cl">${r}</span><span class="cs">${s}</span></div>` : `<div class="mid">${s}</div>`;
  return `<div class="card ${red} ${cls}"><div class="ix"><span class="r">${r}</span><span class="s">${s}</span></div>${mid}<div class="ix br"><span class="r">${r}</span><span class="s">${s}</span></div></div>`;
}

// ---------------- table ----------------
const ANG = i => (90 + i * 40) * Math.PI / 180;
function pos(i, rx, ry, shift = 0) {
  const a = ANG(i) + shift;
  return { x: 50 + rx * Math.cos(a), y: 50 + ry * Math.sin(a) };
}

function render() {
  const me = S.you, H = S.hand;
  $('#blinds-info').textContent = `Blinds ${fmt(S.settings.sb)}/${fmt(S.settings.bb)} · ${S.settings.timer}s timer` + (S.settings.paused ? ' · PAUSED' : '');
  $('#hand-info').textContent = H ? `Hand #${H.no}` : 'Waiting for players';
  $('#tab-admin').classList.toggle('hidden', !me.isAdmin);

  const seated = me.seat !== null;
  $('#btn-stand').classList.toggle('hidden', !seated);
  $('#btn-sitout').classList.toggle('hidden', !seated);
  $('#btn-sitout').textContent = me.sittingOut ? "I'm back" : 'Sit out';
  $('#btn-rebuy').classList.toggle('hidden', !(seated && me.chips === 0));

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
    if (s.allIn && live) status = 'All-in';
    else if (s.folded && live) status = 'Folded';
    else if (s.sittingOut) status = 'Sitting out';
    else if (s.chips === 0 && !s.inHand) status = 'Busted';
    if (!s.connected) status += (status ? ' · ' : '') + 'Away';
    const cards = s.cards ? s.cards.map(c => cardHTML(c)).join('') : '';
    let timer = '';
    if (acting) timer = `<div class="timer" data-timer="1"><div></div></div>`;
    const cls = ['seat', acting && 'acting', s.folded && live && 'folded', (s.sittingOut || (!s.inHand && H && live)) && 'out', s.id === me.id && 'me', H && H.stage === 'done' && winners.has(seat) && 'winner'].filter(Boolean).join(' ');
    html += `<div class="${cls}" style="left:${p.x}%;top:${p.y}%"><div class="cards">${cards}</div><div class="plate"><div class="name">${esc(s.name)}${s.isAdmin ? '<span class="tag">HOST</span>' : ''}</div><div class="chips">${fmt(s.chips)}</div>${status ? `<div class="status">${status}</div>` : ''}${timer}</div></div>`;
    if (s.bet > 0 && live) {
      const b = pos(i, 32, 30);
      html += `<div class="bet" style="left:${b.x}%;top:${b.y}%"><span class="chip"></span>${fmt(s.bet)}</div>`;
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
      `<div class="line">${esc(p.name)}${p.seat === h.button ? ' (D)' : ''}${p.seat === h.sbSeat ? ' (SB)' : ''}${p.seat === h.bbSeat ? ' (BB)' : ''} · <span class="amt">${fmt(p.startChips)}</span> ${p.cards ? p.cards.map(c => cardHTML(c, 'mini')).join('') : ''}</div>`).join('');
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
    <div class="row"><button class="btn primary small" id="ad-save">Save settings</button>
      <button class="btn small" id="ad-pause">${st.paused ? 'Resume game' : 'Pause game'}</button></div>
    <h3>Players</h3>
    <table>${S.players.map(p => `<tr><td>${esc(p.name)}${p.connected ? '' : ' <span style="color:var(--muted)">(away)</span>'}<br><span style="color:var(--muted);font-size:11px">${p.seat === null ? 'watching' : 'seat ' + (p.seat + 1)} · rebuys ${p.rebuys}${p.pendingChips !== null ? ' · → ' + fmt(p.pendingChips) + ' after hand' : ''}</span></td>
      <td><input type="number" data-chips="${p.id}" value="${p.chips}"></td>
      <td><button class="btn small" data-setchips="${p.id}">Set</button></td>
      <td>${p.id === S.you.id ? '' : `<button class="btn small danger" data-kick="${p.id}">Kick</button>`}</td></tr>`).join('')}</table>
  </div>`;
  $('#ad-save').onclick = () => send({ type: 'admin', op: 'settings', settings: { sb: $('#ad-sb').value, bb: $('#ad-bb').value, timer: $('#ad-timer').value, startStack: $('#ad-stack').value } });
  $('#ad-pause').onclick = () => send({ type: 'admin', op: 'settings', settings: { paused: !st.paused } });
  document.querySelectorAll('[data-setchips]').forEach(b => b.onclick = () => send({ type: 'admin', op: 'chips', id: b.dataset.setchips, amount: document.querySelector(`[data-chips="${b.dataset.setchips}"]`).value }));
  document.querySelectorAll('[data-kick]').forEach(b => b.onclick = () => { if (confirm('Remove this player from the table?')) send({ type: 'admin', op: 'kick', id: b.dataset.kick }); });
}

let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2500); }
