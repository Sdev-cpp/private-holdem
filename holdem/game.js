// No Limit Hold'em table engine: one table, up to 9 seats.
const crypto = require('crypto');
const { Hand } = require('pokersolver');
const fair = require('./fair');

const MAX_SEATS = 9;
const STREETS = ['preflop', 'flop', 'turn', 'river'];

class Game {
  constructor(onChange) {
    this.onChange = onChange || (() => {});
    this.players = new Map(); // id -> player
    this.seats = new Array(MAX_SEATS).fill(null);
    this.settings = { sb: 50, bb: 100, timer: 45, startStack: 10000, paused: false, straddle: true };
    this.button = -1;
    this.handNo = 0;
    this.hand = null;
    this.history = [];
    this.next = fair.newServerSeed();
    this.timer = null;
    this.nextHandTimer = null;
    this.delays = { start: 1500, nextHand: 4000, runout: 1500 };
  }

  // ---------- players ----------
  addPlayer(name, isAdmin) {
    const id = crypto.randomBytes(8).toString('hex');
    const token = crypto.randomBytes(16).toString('hex');
    const p = { id, token, name, isAdmin: !!isAdmin, seat: null, chips: 0, hasStack: false,
      sittingOut: false, connected: true, timeouts: 0, clientSeed: '', rebuys: 0,
      pendingChips: null, leaveAfterHand: false, straddle: false };
    this.players.set(id, p);
    return p;
  }

  // Save/restore chip counts so a server restart doesn't wipe everyone's stack.
  snapshot() {
    return { settings: { ...this.settings, paused: false }, players: [...this.players.values()].filter(p => !p.isBot).map(p => ({
      id: p.id, token: p.token, name: p.name, isAdmin: p.isAdmin, hasStack: p.hasStack, rebuys: p.rebuys,
      chips: p.chips + (this.hand && this.hand.stage !== 'done' ? (this.hand.hp.find(h => h.pid === p.id) || { totalBet: 0 }).totalBet : 0),
    })) };
  }

  restore(data) {
    if (!data) return;
    Object.assign(this.settings, data.settings || {}, { paused: false });
    for (const q of data.players || []) {
      this.players.set(q.id, { ...q, seat: null, sittingOut: false, connected: false, timeouts: 0, clientSeed: '',
        pendingChips: null, leaveAfterHand: false });
    }
  }

  // ---------- test bots ----------
  addBot() {
    const seat = this.seats.findIndex(x => x === null);
    if (seat < 0) return 'Table is full';
    const names = ['Ace', 'Bluff', 'Chip', 'Dan', 'River', 'Nuts', 'Fishy', 'Shark', 'Lucky'];
    const used = new Set([...this.players.values()].map(p => p.name));
    const base = names.find(n => !used.has('Bot ' + n)) || 'X' + Math.floor(Math.random() * 1000);
    const p = this.addPlayer('Bot ' + base, false);
    p.isBot = true;
    p.clientSeed = crypto.randomBytes(16).toString('hex');
    this.chat(null, `${p.name} joined the table`);
    this.sit(p, seat);
  }

  removeBots() {
    for (const p of [...this.players.values()]) if (p.isBot) this.adminKick(p.id);
  }

  botStrength(h) {
    const H = this.hand;
    const val = c => '23456789TJQKA'.indexOf(c[0]) + 2;
    if (H.board.length === 0) {
      const [a, b] = h.cards.map(val).sort((x, y) => y - x);
      if (a === b) return Math.min(1, 0.5 + a / 28);
      let sc = (a + b) / 28 * 0.6;
      if (h.cards[0][1] === h.cards[1][1]) sc += 0.06;
      if (a - b <= 2) sc += 0.04;
      return sc;
    }
    const rank = Hand.solve([...h.cards, ...H.board]).rank;
    return [0.15, 0.45, 0.65, 0.75, 0.8, 0.85, 0.92, 0.97, 0.99][rank - 1] || 0.1;
  }

  botAct(p, no) {
    const H = this.hand;
    if (!H || H.no !== no || !this.players.has(p.id)) return;
    const o = this.options(p);
    if (!o) return;
    const h = H.hp.find(x => x.pid === p.id);
    const pot = H.hp.reduce((a, x) => a + x.totalBet, 0);
    const s = this.botStrength(h) + (Math.random() - 0.5) * 0.15;
    const r = Math.random();
    const raiseTo = f => Math.max(o.minTo, Math.min(o.maxTo, Math.round(H.currentBet + f * pot)));
    if (o.canRaise && s > 0.75 && r < 0.6) return this.act(p, 'raise', raiseTo(0.5 + Math.random()));
    if (o.toCall === 0) {
      if (o.canRaise && s > 0.5 && r < 0.4) return this.act(p, 'raise', raiseTo(0.5));
      return this.act(p, 'check');
    }
    const odds = o.toCall / (pot + o.toCall);
    if (s > odds + 0.15 || (s > 0.35 && r < 0.3)) return this.act(p, 'call');
    return this.act(p, 'fold');
  }

  byName(name) {
    for (const p of this.players.values()) if (p.name.toLowerCase() === name.toLowerCase()) return p;
    return null;
  }

  byToken(token) {
    for (const p of this.players.values()) if (p.token === token) return p;
    return null;
  }

  inHand(p) {
    return this.hand && this.hand.hp.find(h => h.pid === p.id && !h.folded && this.hand.stage !== 'done');
  }

  sit(p, seat) {
    if (!(seat >= 0 && seat < MAX_SEATS) || this.seats[seat]) return 'Seat taken';
    if (p.seat !== null) {
      if (this.inHand(p)) return 'Finish the hand first';
      this.seats[p.seat] = null;
    }
    if (!p.hasStack) { p.chips = this.settings.startStack; p.hasStack = true; }
    p.seat = seat;
    p.sittingOut = false;
    p.timeouts = 0;
    this.seats[seat] = p.id;
    this.changed();
    this.maybeStart();
  }

  stand(p) {
    if (p.seat === null) return;
    if (this.inHand(p)) { p.leaveAfterHand = true; p.sittingOut = true; this.changed(); return; }
    this.seats[p.seat] = null;
    p.seat = null;
    this.changed();
  }

  setStraddle(p, v) {
    p.straddle = !!v;
    this.changed();
  }

  setSitOut(p, v) {
    p.sittingOut = !!v;
    if (!v) p.timeouts = 0;
    this.changed();
    this.maybeStart();
  }

  rebuy(p) {
    if (p.chips > 0) return 'You still have chips';
    if (this.inHand(p)) return 'Wait for the hand to end';
    p.chips = this.settings.startStack;
    p.rebuys++;
    this.chat(null, `${p.name} rebought for ${p.chips.toLocaleString()}`);
    this.changed();
    this.maybeStart();
  }

  // ---------- admin ----------
  adminSetChips(targetId, amount) {
    const t = this.players.get(targetId);
    amount = Math.floor(Number(amount));
    if (!t || !(amount >= 0) || amount > 1e9) return 'Bad amount';
    t.hasStack = true;
    if (this.hand && this.hand.stage !== 'done' && this.hand.hp.some(h => h.pid === t.id)) {
      t.pendingChips = amount;
      this.chat(null, `Admin set ${t.name}'s chips to ${amount.toLocaleString()} (after this hand)`);
    } else {
      t.chips = amount;
      this.chat(null, `Admin set ${t.name}'s chips to ${amount.toLocaleString()}`);
    }
    this.changed();
    this.maybeStart();
  }

  adminSettings(s) {
    const st = this.settings;
    const n = v => Math.floor(Number(v));
    if (s.bb !== undefined || s.sb !== undefined) {
      const sb = n(s.sb ?? st.sb), bb = n(s.bb ?? st.bb);
      if (!(sb >= 1 && bb >= sb && bb <= 1e8)) return 'Blinds must be numbers with SB ≤ BB';
      if (sb !== st.sb || bb !== st.bb) this.chat(null, `Blinds set to ${sb}/${bb} from next hand`);
      st.sb = sb; st.bb = bb;
    }
    if (s.timer !== undefined) {
      const t = n(s.timer);
      if (!(t >= 5 && t <= 600)) return 'Timer must be 5 to 600 seconds';
      if (t !== st.timer) this.chat(null, `Action timer set to ${t}s`);
      st.timer = t;
    }
    if (s.startStack !== undefined) {
      const v = n(s.startStack);
      if (!(v >= 1 && v <= 1e9)) return 'Bad starting stack';
      st.startStack = v;
    }
    if (s.straddle !== undefined && !!s.straddle !== st.straddle) {
      st.straddle = !!s.straddle;
      this.chat(null, st.straddle ? 'Straddles are now allowed' : 'Straddles are now off');
    }
    if (s.paused !== undefined) {
      st.paused = !!s.paused;
      this.chat(null, st.paused ? 'Game paused by admin (after this hand)' : 'Game resumed');
    }
    this.changed();
    this.maybeStart();
  }

  adminKick(targetId) {
    const t = this.players.get(targetId);
    if (!t || t.isAdmin) return 'Cannot kick';
    if (this.inHand(t)) {
      const h = this.hand.hp.find(x => x.pid === t.id);
      if (this.hand.actor === h.seat) this.act(t, 'fold');
      else h.folded = true;
    }
    if (t.seat !== null && this.seats[t.seat] === t.id) this.seats[t.seat] = null;
    t.seat = null;
    this.players.delete(t.id);
    this.chat(null, `${t.name} was removed by admin`);
    this.changed();
    return 'kicked';
  }

  // ---------- chat ----------
  chat(p, text) {
    this.onChange({ chat: { from: p ? p.name : null, text: String(text).slice(0, 300), t: Date.now() } });
  }

  changed() { this.onChange({}); }

  // ---------- hand flow ----------
  readySeats() {
    const out = [];
    for (let s = 0; s < MAX_SEATS; s++) {
      const p = this.players.get(this.seats[s]);
      if (p && p.chips > 0 && !p.sittingOut && p.connected) out.push(s);
    }
    return out;
  }

  maybeStart(delay = this.delays.start) {
    if (this.settings.paused || this.nextHandTimer) return;
    if (this.hand && this.hand.stage !== 'done') return;
    if (this.readySeats().length < 2) return;
    this.nextHandTimer = setTimeout(() => { this.nextHandTimer = null; this.startHand(); }, delay);
  }

  nextSeat(from, pred) {
    for (let i = 1; i <= MAX_SEATS; i++) {
      const s = (from + i) % MAX_SEATS;
      if (pred(s)) return s;
    }
    return -1;
  }

  startHand() {
    if (this.settings.paused || (this.hand && this.hand.stage !== 'done')) return;
    const ready = this.readySeats();
    if (ready.length < 2) return;
    const isReady = s => ready.includes(s);
    this.button = this.nextSeat(this.button < 0 ? MAX_SEATS - 1 : this.button, isReady);
    this.handNo++;

    const { seed: serverSeed, commit } = this.next;
    const clientSeeds = ready.map(s => {
      const p = this.players.get(this.seats[s]);
      return `${s}=${(p.clientSeed || '').replace(/[^0-9a-f]/gi, '').slice(0, 64)}`;
    }).join(',');
    const deck = fair.shuffle(serverSeed, clientSeeds, this.handNo);
    this.next = fair.newServerSeed(); // commit for the following hand, published now

    const { sb, bb } = this.settings;
    const hp = ready.map(s => {
      const p = this.players.get(this.seats[s]);
      return { pid: p.id, seat: s, name: p.name, cards: [], streetBet: 0, totalBet: 0,
        folded: false, allIn: false, acted: false, canRaise: true, startChips: p.chips, shown: false };
    });
    const H = this.hand = {
      no: this.handNo, stage: 'preflop', hp, deck, deckPos: 0, board: [],
      button: this.button, sb, bb, currentBet: 0, minRaise: bb, actor: -1, deadline: 0,
      log: [], results: null,
      fair: { commit, serverSeed, clientSeeds, nextCommit: this.next.commit },
      startedAt: Date.now(),
    };
    const hpAt = s => hp.find(h => h.seat === s);
    const inHandSeat = s => !!hpAt(s);
    let sbSeat, bbSeat;
    if (hp.length === 2) { sbSeat = this.button; bbSeat = this.nextSeat(sbSeat, inHandSeat); }
    else { sbSeat = this.nextSeat(this.button, inHandSeat); bbSeat = this.nextSeat(sbSeat, inHandSeat); }
    H.sbSeat = sbSeat; H.bbSeat = bbSeat;
    this.post(hpAt(sbSeat), sb, 'posts SB');
    this.post(hpAt(bbSeat), bb, 'posts BB');
    H.currentBet = bb;
    // Optional UTG straddle: the player left of the big blind puts in 2x the big blind before the cards.
    let lastBlind = bbSeat;
    H.straddleSeat = -1;
    if (this.settings.straddle && hp.length >= 3) {
      const utg = this.nextSeat(bbSeat, inHandSeat);
      const up = this.players.get(this.seats[utg]);
      const wants = up && (up.isBot ? Math.random() < 0.3 : up.straddle);
      if (wants && up.chips > 0) {
        this.post(hpAt(utg), bb * 2, 'posts straddle');
        H.currentBet = bb * 2; H.minRaise = bb * 2;
        H.straddleSeat = utg; lastBlind = utg;
      }
    }

    // Deal two cards each, one at a time, starting left of the button.
    const order = [];
    let s = this.button;
    for (let i = 0; i < hp.length; i++) { s = this.nextSeat(s, inHandSeat); order.push(hpAt(s)); }
    for (let r = 0; r < 2; r++) for (const h of order) h.cards.push(this.draw());

    const first = this.nextSeat(lastBlind, x => inHandSeat(x) && !hpAt(x).allIn);
    this.afterAction(first, true);
  }

  draw() { return this.hand.deck[this.hand.deckPos++]; }

  post(h, amount, label) {
    const p = this.players.get(h.pid);
    const a = Math.min(amount, p.chips);
    p.chips -= a; h.streetBet += a; h.totalBet += a;
    if (p.chips === 0) h.allIn = true;
    this.hand.log.push({ street: 'preflop', name: h.name, action: label, amount: a, allIn: h.allIn });
    this.hand.seq = (this.hand.seq || 0) + 1;
    this.hand.last = { seat: h.seat, action: label, amount: a };
  }

  options(p) {
    const H = this.hand;
    if (!H || H.stage === 'done') return null;
    const h = H.hp.find(x => x.pid === p.id);
    if (!h || H.actor !== h.seat) return null;
    const toCall = Math.min(H.currentBet - h.streetBet, p.chips);
    const maxTo = h.streetBet + p.chips;
    const minTo = Math.min(H.currentBet + H.minRaise, maxTo);
    const canRaise = h.canRaise && maxTo > H.currentBet && this.othersCanAct(h);
    return { toCall, canCheck: toCall === 0, canRaise, minTo, maxTo, isBet: H.currentBet === 0 };
  }

  othersCanAct(h) {
    return this.hand.hp.some(x => x !== h && !x.folded && !x.allIn);
  }

  act(p, type, amount) {
    const H = this.hand;
    const o = this.options(p);
    if (!o) return 'Not your turn';
    const h = H.hp.find(x => x.pid === p.id);
    const street = H.stage;
    const log = (action, amt) => H.log.push({ street, name: h.name, action, amount: amt, allIn: h.allIn });
    const pay = a => { p.chips -= a; h.streetBet += a; h.totalBet += a; if (p.chips === 0) h.allIn = true; };

    if (type === 'fold') {
      h.folded = true; log('folds');
    } else if (type === 'check') {
      if (!o.canCheck) return 'Cannot check';
      log('checks');
    } else if (type === 'call') {
      if (o.toCall === 0) { log('checks'); }
      else { pay(o.toCall); log('calls', o.toCall); }
    } else if (type === 'raise') {
      if (!o.canRaise) return 'Cannot raise';
      let to = Math.floor(Number(amount));
      if (!(to > 0)) return 'Bad amount';
      if (to > o.maxTo) to = o.maxTo;
      if (to < o.minTo) return `Minimum is ${o.minTo}`;
      const raiseSize = to - H.currentBet;
      pay(to - h.streetBet);
      log(o.isBet ? 'bets' : 'raises to', to);
      if (raiseSize >= H.minRaise) {
        H.minRaise = raiseSize;
        for (const x of H.hp) if (x !== h && !x.folded && !x.allIn) { x.acted = false; x.canRaise = true; }
      } else {
        // Short all-in raise: action is not reopened for players who already acted.
        for (const x of H.hp) if (x !== h && !x.folded && !x.allIn) { if (x.acted) x.canRaise = false; x.acted = false; }
      }
      H.currentBet = to;
    } else return 'Bad action';

    h.acted = true;
    H.seq = (H.seq || 0) + 1;
    H.last = { seat: h.seat, action: type === 'call' && o.toCall === 0 ? 'check' : type, amount: h.streetBet };
    if (type !== 'fold') p.timeouts = 0;
    clearTimeout(this.timer);
    this.afterAction(this.nextSeat(h.seat, s => this.needsAction(s)), false);
  }

  needsAction(s) {
    const h = this.hand.hp.find(x => x.seat === s);
    return h && !h.folded && !h.allIn && (!h.acted || h.streetBet < this.hand.currentBet);
  }

  afterAction(candidate, isFirst) {
    const H = this.hand;
    const live = H.hp.filter(x => !x.folded);
    if (live.length === 1) return this.finish();
    const canAct = live.filter(x => !x.allIn);
    let done;
    if (canAct.length === 0) done = true;
    else if (canAct.length === 1 && canAct[0].streetBet >= H.currentBet) done = true;
    else done = canAct.every(x => x.acted && x.streetBet === H.currentBet);
    if (!done && candidate >= 0 && this.needsAction(candidate)) return this.setActor(candidate);
    if (!done) {
      const s = this.nextSeat(candidate < 0 ? H.button : candidate, x => this.needsAction(x));
      if (s >= 0) return this.setActor(s);
    }
    this.endStreet();
  }

  setActor(seat) {
    const H = this.hand;
    H.actor = seat;
    H.deadline = Date.now() + this.settings.timer * 1000;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.onTimeout(seat, H.no), this.settings.timer * 1000);
    const bp = this.players.get(this.seats[seat]);
    if (bp && bp.isBot) setTimeout(() => this.botAct(bp, H.no), this.delays.bot ?? (600 + Math.random() * 900 + ((H.seq || 0) <= 3 && H.stage === 'preflop' ? 1500 : 0)));
    this.changed();
  }

  onTimeout(seat, no) {
    const H = this.hand;
    if (!H || H.no !== no || H.actor !== seat || H.stage === 'done') return;
    const h = H.hp.find(x => x.seat === seat);
    const p = this.players.get(h.pid);
    if (!p) return;
    const o = this.options(p);
    p.timeouts++;
    if (p.timeouts >= 2) { p.sittingOut = true; this.chat(null, `${p.name} timed out and is sitting out`); }
    this.act(p, o && o.canCheck ? 'check' : 'fold');
  }

  returnUncalled() {
    const H = this.hand;
    const bets = H.hp.map(x => x.streetBet).sort((a, b) => b - a);
    if (bets.length < 2 || bets[0] === bets[1]) return;
    const top = H.hp.find(x => x.streetBet === bets[0]);
    const diff = bets[0] - bets[1];
    top.streetBet -= diff; top.totalBet -= diff;
    const tp = this.players.get(top.pid);
    if (tp) { tp.chips += diff; top.allIn = tp.chips === 0; }
    H.log.push({ street: H.stage, name: top.name, action: 'uncalled bet returned', amount: diff });
  }

  endStreet() {
    const H = this.hand;
    clearTimeout(this.timer);
    this.returnUncalled();
    if (H.hp.filter(x => !x.folded).length === 1) return this.finish();
    for (const x of H.hp) { x.streetBet = 0; x.acted = false; x.canRaise = true; }
    H.currentBet = 0; H.minRaise = H.bb; H.actor = -1;
    if (H.stage === 'river') return this.finish();
    const idx = STREETS.indexOf(H.stage);
    H.stage = STREETS[idx + 1];
    this.draw(); // burn
    if (H.stage === 'flop') H.board.push(this.draw(), this.draw(), this.draw());
    else H.board.push(this.draw());
    H.log.push({ street: H.stage, board: H.board.slice() });
    const canAct = H.hp.filter(x => !x.folded && !x.allIn);
    if (canAct.length <= 1) {
      // Everyone is all-in: show hands and run the board out.
      for (const x of H.hp) if (!x.folded) x.shown = true;
      this.changed();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.endStreet(), this.delays.runout);
      return;
    }
    const first = this.nextSeat(H.button, s => this.needsAction(s));
    this.setActor(first);
  }

  buildPots() {
    const H = this.hand;
    const levels = [...new Set(H.hp.filter(x => !x.folded).map(x => x.totalBet))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const lv of levels) {
      let amount = 0;
      for (const x of H.hp) amount += Math.max(0, Math.min(x.totalBet, lv) - Math.min(x.totalBet, prev));
      const eligible = H.hp.filter(x => !x.folded && x.totalBet >= lv);
      const last = pots[pots.length - 1];
      if (last && last.eligible.length === eligible.length) last.amount += amount;
      else if (amount > 0) pots.push({ amount, eligible });
      prev = lv;
    }
    // Folded chips above the highest live level (rare) go to the last pot.
    const total = H.hp.reduce((a, x) => a + x.totalBet, 0);
    const counted = pots.reduce((a, x) => a + x.amount, 0);
    if (pots.length && total > counted) pots[pots.length - 1].amount += total - counted;
    return pots;
  }

  finish() {
    const H = this.hand;
    clearTimeout(this.timer);
    H.actor = -1;
    const live = H.hp.filter(x => !x.folded);
    const results = [];
    if (live.length === 1) {
      const total = H.hp.reduce((a, x) => a + x.totalBet, 0);
      this.players.get(live[0].pid) && (this.players.get(live[0].pid).chips += total);
      results.push({ pot: 'Pot', amount: total, winners: [{ name: live[0].name, seat: live[0].seat, won: total, descr: 'uncontested' }] });
    } else {
      for (const x of live) x.shown = true;
      const solved = new Map();
      for (const x of live) {
        const hand = Hand.solve([...x.cards, ...H.board]);
        hand._hp = x;
        solved.set(x, hand);
      }
      const pots = this.buildPots();
      pots.forEach((pot, i) => {
        const hands = pot.eligible.map(x => solved.get(x));
        const wins = Hand.winners(hands).map(w => w._hp);
        // Order winners clockwise from the button for odd chips.
        wins.sort((a, b) => ((a.seat - H.button + MAX_SEATS - 1) % MAX_SEATS) - ((b.seat - H.button + MAX_SEATS - 1) % MAX_SEATS));
        const share = Math.floor(pot.amount / wins.length);
        let odd = pot.amount - share * wins.length;
        const winners = wins.map(w => {
          const won = share + (odd-- > 0 ? 1 : 0);
          const p = this.players.get(w.pid);
          if (p) p.chips += won;
          return { name: w.name, seat: w.seat, won, descr: solved.get(w).descr };
        });
        results.push({ pot: pots.length === 1 ? 'Pot' : (i === 0 ? 'Main pot' : `Side pot ${i}`), amount: pot.amount, winners });
      });
      H.showdown = live.map(x => ({ name: x.name, seat: x.seat, cards: x.cards, descr: solved.get(x).descr }));
    }
    H.results = results;
    H.stage = 'done';
    this.record();

    for (const x of H.hp) {
      const p = this.players.get(x.pid);
      if (!p) continue;
      if (p.pendingChips !== null) { p.chips = p.pendingChips; p.pendingChips = null; }
      if (p.isBot && p.chips === 0) { p.chips = this.settings.startStack; p.rebuys++; }
      if (p.leaveAfterHand) {
        p.leaveAfterHand = false;
        if (p.seat !== null && this.seats[p.seat] === p.id) this.seats[p.seat] = null;
        p.seat = null;
      }
    }
    this.changed();
    this.maybeStart(this.delays.nextHand);
  }

  record() {
    const H = this.hand;
    this.history.unshift({
      no: H.no, time: H.startedAt, sb: H.sb, bb: H.bb,
      button: H.button, sbSeat: H.sbSeat, bbSeat: H.bbSeat, straddleSeat: H.straddleSeat,
      players: H.hp.map(x => ({ name: x.name, seat: x.seat, startChips: x.startChips, cards: x.cards, shown: x.shown, pid: x.pid })),
      log: H.log, board: H.board, results: H.results, showdown: H.showdown || [],
      fair: { commit: H.fair.commit, serverSeed: H.fair.serverSeed, clientSeeds: H.fair.clientSeeds, deck: H.deck },
    });
    if (this.history.length > 100) this.history.pop();
  }

  // History filtered so you only see your own hole cards plus cards shown at showdown.
  historyFor(p) {
    return this.history.map(h => ({
      ...h,
      players: h.players.map(x => ({ name: x.name, seat: x.seat, startChips: x.startChips,
        cards: (x.shown || (p && x.pid === p.id)) ? x.cards : null, mine: !!(p && x.pid === p.id) })),
    }));
  }

  // ---------- view for one client ----------
  viewFor(p) {
    const H = this.hand;
    const seats = this.seats.map((id, s) => {
      const q = this.players.get(id);
      if (!q) return null;
      const h = H ? H.hp.find(x => x.pid === q.id) : null;
      let cards = null;
      if (h) {
        if (q === p || h.shown) cards = h.cards;
        else if (!h.folded) cards = ['back', 'back'];
      }
      return { seat: s, id: q.id, name: q.name, chips: q.chips, sittingOut: q.sittingOut, connected: q.connected,
        isAdmin: q.isAdmin, isBot: !!q.isBot, inHand: !!h, folded: h ? h.folded : false, allIn: h ? h.allIn : false,
        bet: h ? h.streetBet : 0, cards, rebuys: q.rebuys };
    });
    const pot = H ? H.hp.reduce((a, x) => a + x.totalBet - x.streetBet, 0) : 0;
    return {
      you: p ? { id: p.id, name: p.name, isAdmin: p.isAdmin, seat: p.seat, chips: p.chips, sittingOut: p.sittingOut, hasStack: p.hasStack, straddle: p.straddle } : null,
      settings: this.settings,
      seats,
      hand: H ? {
        no: H.no, stage: H.stage, board: H.board, pot, button: H.button, sbSeat: H.sbSeat, bbSeat: H.bbSeat,
        actor: H.actor, timeLeft: H.actor >= 0 ? Math.max(0, H.deadline - Date.now()) : 0,
        currentBet: H.currentBet, straddleSeat: H.straddleSeat, seq: H.seq || 0, last: H.last || null, results: H.results, showdown: H.showdown || null, commit: H.fair.commit,
      } : null,
      options: p ? this.options(p) : null,
      nextCommit: this.next.commit,
      players: p && p.isAdmin ? [...this.players.values()].map(q => ({ id: q.id, name: q.name, chips: q.chips, seat: q.seat, connected: q.connected, rebuys: q.rebuys, pendingChips: q.pendingChips })) : null,
    };
  }
}

module.exports = { Game, MAX_SEATS };
