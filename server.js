const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const { newDeck, shuffle, splitPots, VARIANTS } = require('./engine');

const PORT = process.env.PORT || 3000;
const MAX_SEATS = 8;
const CAP = 4; // bet + 3 raises per round (uncapped heads-up)

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const io = new Server(server);
const games = new Map();

const rid = n => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, '').slice(0, n);
const int = (v, lo, hi) => { v = Math.floor(Number(v)); return Number.isFinite(v) && v >= lo && v <= hi ? v : null; };
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);

// ---------- HTTP ----------
app.post('/api/create', (req, res) => {
  const token = clean(req.body.token, 64);
  const variant = VARIANTS[req.body.variant] ? req.body.variant : 'badugi';
  const sb = int(req.body.sb, 1, 1e7) || 1;
  const bb = int(req.body.bb, sb, 1e7) || sb * 2;
  if (token.length < 16) return res.status(400).json({ error: 'bad token' });
  const id = rid(10);
  games.set(id, {
    id, hostToken: token, created: Date.now(), touched: Date.now(),
    settings: { variant, sb, bb, turnTime: 0, mixed: !!req.body.mixed },
    seats: Array(MAX_SEATS).fill(null),
    requests: [], ledger: {}, log: [], chat: [],
    button: null, hand: null, handNum: 0, running: false, paused: false,
    conns: new Set(), timer: null, nextTimer: null,
  });
  res.json({ id });
});
app.get('/g/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ---------- helpers ----------
function log(g, text) {
  g.log.push({ t: Date.now(), hand: g.hand ? g.hand.num : g.handNum, text });
  if (g.log.length > 500) g.log.splice(0, g.log.length - 500);
}
const seatOf = (g, token) => g.seats.findIndex(s => s && s.token === token);
const nameOf = (g, seat) => (g.seats[seat] ? g.seats[seat].name : `Seat ${seat + 1}`);
function ledgerEntry(g, token, name) {
  if (!g.ledger[token]) g.ledger[token] = { name, buyIn: 0, cashOut: 0 };
  g.ledger[token].name = name;
  return g.ledger[token];
}
function nextInOrder(h, from, pred) {
  const idx = h.order.indexOf(from);
  for (let i = 1; i <= h.order.length; i++) {
    const s = h.order[(idx + i + h.order.length) % h.order.length];
    if (pred(s)) return s;
  }
  return null;
}
function nextSeatCircular(from, seats) { // next element of seats (sorted) after `from`
  for (const s of seats) if (s > from) return s;
  return seats[0];
}
const live = h => h.order.filter(s => !h.ps[s].folded);
const canAct = h => h.order.filter(s => !h.ps[s].folded && !h.ps[s].allIn);
const betSize = h => (h.street < 2 ? h.bb : h.bb * 2);

function put(g, h, seat, amt) {
  const st = g.seats[seat], p = h.ps[seat];
  const a = Math.min(amt, st.stack);
  st.stack -= a; p.bet += a; p.total += a;
  if (st.stack === 0) p.allIn = true;
  return a;
}

// ---------- hand flow ----------
function startHand(g) {
  clearTimeout(g.nextTimer); g.nextTimer = null;
  if (!g.running || g.paused) { broadcast(g); return; }
  const elig = [];
  g.seats.forEach((s, i) => { if (s && !s.sittingOut && !s.leaving && s.stack > 0) elig.push(i); });
  if (elig.length < 2) { g.hand = null; broadcast(g); return; }
  const prevButton = g.button;
  g.button = g.button === null ? elig[crypto.randomInt(elig.length)] : nextSeatCircular(g.button, elig);
  if (g.settings.mixed && prevButton !== null && g.button <= prevButton) {
    g.settings.variant = g.settings.variant === 'badugi' ? 'td27' : 'badugi';
  }
  const bi = elig.indexOf(g.button);
  const order = [...elig.slice(bi + 1), ...elig.slice(0, bi + 1)]; // left of button ... button
  const V = VARIANTS[g.settings.variant];
  const h = {
    num: ++g.handNum, variant: g.settings.variant, sb: g.settings.sb, bb: g.settings.bb,
    deck: newDeck(), muck: [], ps: {}, order, button: g.button,
    street: 0, drawRound: 0, phase: 'bet', currentBet: 0, betsCount: 0, toAct: null,
    deadline: null, results: null, reveal: {},
  };
  g.hand = h;
  for (const s of order) h.ps[s] = { cards: [], folded: false, allIn: false, bet: 0, total: 0, acted: false, raiseClosed: false, draws: [], last: '' };
  for (let k = 0; k < V.cards; k++) for (const s of order) h.ps[s].cards.push(h.deck.pop());
  const headsUp = order.length === 2;
  const sbSeat = headsUp ? g.button : order[0];
  const bbSeat = headsUp ? order[0] : order[1];
  h.sbSeat = sbSeat; h.bbSeat = bbSeat;
  log(g, `— Hand #${h.num}: ${V.name}, ${h.sb}/${h.bb} limit. Button: ${nameOf(g, g.button)}`);
  put(g, h, sbSeat, h.sb); h.ps[sbSeat].last = `SB ${h.ps[sbSeat].bet}`;
  put(g, h, bbSeat, h.bb); h.ps[bbSeat].last = `BB ${h.ps[bbSeat].bet}`;
  log(g, `${nameOf(g, sbSeat)} posts small blind ${h.ps[sbSeat].bet}`);
  log(g, `${nameOf(g, bbSeat)} posts big blind ${h.ps[bbSeat].bet}`);
  h.currentBet = h.bb; h.betsCount = 1;
  h.toAct = nextActor(h, bbSeat);
  if (h.toAct === null || roundDone(h)) advanceStreet(g);
  afterChange(g);
}

function roundDone(h) {
  const acts = canAct(h);
  const maxBet = Math.max(...live(h).map(s => h.ps[s].bet));
  if (acts.length === 0) return true;
  if (acts.length === 1 && h.ps[acts[0]].bet >= maxBet) return true;
  return acts.every(s => h.ps[s].acted && h.ps[s].bet === h.currentBet);
}
function nextActor(h, from) {
  return nextInOrder(h, from, s => {
    const p = h.ps[s];
    return !p.folded && !p.allIn && (!p.acted || p.bet < h.currentBet);
  });
}

function legal(g, seat) {
  const h = g.hand;
  if (!h || h.phase !== 'bet' || h.toAct !== seat) return null;
  const p = h.ps[seat], st = g.seats[seat];
  const toCall = Math.min(h.currentBet - p.bet, st.stack);
  const uncapped = live(h).length === 2;
  const canRaise = !p.raiseClosed && (uncapped || h.betsCount < CAP) && st.stack > h.currentBet - p.bet
    && canAct(h).filter(s => s !== seat).length > 0;
  const raiseTo = Math.min(h.currentBet + betSize(h), p.bet + st.stack);
  return {
    fold: toCall > 0, check: toCall === 0, call: toCall > 0 ? toCall : 0,
    raise: canRaise, raiseTo, raiseLabel: h.currentBet === 0 ? 'Bet' : 'Raise',
    allInCall: toCall > 0 && toCall >= st.stack, allInRaise: canRaise && raiseTo - p.bet >= st.stack,
  };
}

function doAction(g, seat, type) {
  const h = g.hand, L = legal(g, seat);
  if (!L) return;
  const p = h.ps[seat], who = nameOf(g, seat);
  if (type === 'fold') {
    if (!L.fold) type = 'check'; // never let someone fold when checking is free
  }
  if (type === 'fold') { p.folded = true; p.last = 'Fold'; log(g, `${who} folds`); }
  else if (type === 'check') {
    if (!L.check) return;
    p.last = 'Check'; log(g, `${who} checks`);
  } else if (type === 'call') {
    if (!L.call) return;
    put(g, h, seat, L.call);
    p.last = p.allIn ? `Call ${p.bet} (all in)` : `Call ${p.bet}`;
    log(g, `${who} calls ${L.call}${p.allIn ? ' and is all in' : ''}`);
  } else if (type === 'raise') {
    if (!L.raise) return;
    const wasBet = h.currentBet === 0;
    put(g, h, seat, L.raiseTo - p.bet);
    const inc = p.bet - h.currentBet;
    if (inc >= betSize(h)) {
      h.betsCount++;
      for (const s of canAct(h)) if (s !== seat) { h.ps[s].acted = false; h.ps[s].raiseClosed = false; }
    } else {
      for (const s of canAct(h)) if (s !== seat) { if (h.ps[s].acted) h.ps[s].raiseClosed = true; h.ps[s].acted = false; }
    }
    h.currentBet = Math.max(h.currentBet, p.bet);
    const word = wasBet ? 'Bet' : 'Raise to';
    p.last = `${word} ${p.bet}${p.allIn ? ' (all in)' : ''}`;
    log(g, `${who} ${wasBet ? 'bets' : 'raises to'} ${p.bet}${p.allIn ? ' and is all in' : ''}`);
  } else return;
  p.acted = true;
  if (live(h).length === 1) return endUncontested(g);
  if (roundDone(h)) advanceStreet(g);
  else h.toAct = nextActor(h, seat);
  afterChange(g);
}

function advanceStreet(g) {
  const h = g.hand;
  for (const s of h.order) { const p = h.ps[s]; p.bet = 0; p.acted = false; p.raiseClosed = false; }
  h.currentBet = 0; h.betsCount = 0;
  if (h.street === 3) return showdown(g);
  h.phase = 'draw';
  h.toAct = nextInOrder(h, h.button, s => !h.ps[s].folded);
  log(g, `Draw ${h.drawRound + 1} of 3 — pot ${pot(h)}`);
}

function doDraw(g, seat, indices) {
  const h = g.hand;
  if (!h || h.phase !== 'draw' || h.toAct !== seat) return;
  const p = h.ps[seat];
  if (!Array.isArray(indices)) return;
  const idx = [...new Set(indices.map(Number))].filter(i => Number.isInteger(i) && i >= 0 && i < p.cards.length);
  const discards = idx.sort((a, b) => b - a).map(i => p.cards.splice(i, 1)[0]);
  const k = discards.length;
  if (h.deck.length < k) { h.deck = shuffle(h.muck).concat(h.deck); h.muck = []; log(g, 'Discards reshuffled into the deck'); }
  if (h.deck.length < k) { h.deck = shuffle(discards.splice(0)).concat(h.deck); } // extreme edge case
  for (let i = 0; i < k; i++) p.cards.push(h.deck.pop());
  h.muck.push(...discards);
  p.draws.push(k);
  p.last = k ? `Draws ${k}` : 'Stands pat';
  p.justDrew = k ? p.cards.slice(-k) : [];
  log(g, `${nameOf(g, seat)} ${k ? `draws ${k}` : 'stands pat'}`);
  const nxt = nextInOrder(h, seat, s => !h.ps[s].folded && h.ps[s].draws.length <= h.drawRound);
  if (nxt !== null && nxt !== seat) { h.toAct = nxt; return afterChange(g); }
  // betting round after the draw
  h.drawRound++; h.street++; h.phase = 'bet';
  log(g, `Betting round ${h.street + 1} (${betSize(h)} limit)`);
  h.toAct = nextActor(h, h.button);
  if (h.toAct === null || roundDone(h)) advanceStreet(g);
  afterChange(g);
}

const pot = h => h.order.reduce((a, s) => a + h.ps[s].total, 0);

function showdown(g) {
  const h = g.hand, V = VARIANTS[h.variant];
  h.phase = 'done'; h.toAct = null;
  const contenders = live(h);
  const evals = {}, names = {};
  for (const s of contenders) {
    const e = V.evaluate(h.ps[s].cards);
    evals[s] = e.key; names[s] = e.name; h.reveal[s] = h.ps[s].cards;
    log(g, `${nameOf(g, s)} shows ${h.ps[s].cards.join(' ')} (${e.name})`);
  }
  const contrib = {};
  for (const s of h.order) contrib[s] = h.ps[s].total;
  const pots = splitPots(contrib, contenders, evals, h.order);
  const won = {};
  pots.forEach((pt, i) => {
    for (const w in pt.shares) {
      g.seats[w].stack += pt.shares[w]; won[w] = (won[w] || 0) + pt.shares[w];
      const label = pots.length > 1 ? (i === 0 ? 'main pot' : `side pot ${i}`) : 'the pot';
      log(g, `${nameOf(g, +w)} wins ${pt.shares[w]} from ${label}${pt.eligible.length > 1 ? ` with ${names[w]}` : ''}`);
    }
  });
  h.results = { winners: Object.keys(won).map(Number), won, names };
  for (const s of h.order) h.ps[s].last = won[s] ? `Wins ${won[s]}` : (h.ps[s].folded ? h.ps[s].last : '');
  endHand(g, +process.env.SHOWDOWN_MS || 6000);
}

function endUncontested(g) {
  const h = g.hand;
  const w = live(h)[0];
  const amt = pot(h);
  g.seats[w].stack += amt;
  h.phase = 'done'; h.toAct = null;
  h.results = { winners: [w], won: { [w]: amt }, names: {} };
  h.ps[w].last = `Wins ${amt}`;
  log(g, `${nameOf(g, w)} wins ${amt} uncontested`);
  endHand(g, +process.env.FOLD_MS || 3000);
}

function endHand(g, delay) {
  const h = g.hand;
  clearTimeout(g.timer); h.deadline = null;
  for (const s of h.order) {
    const st = g.seats[s];
    if (st && st.pendingAddon) { st.stack += st.pendingAddon; st.pendingAddon = 0; }
  }
  g.seats.forEach((st, i) => { if (st && st.leaving) removeSeat(g, i); });
  g.nextTimer = setTimeout(() => startHand(g), delay);
  afterChange(g);
}

function removeSeat(g, i) {
  const st = g.seats[i];
  if (!st) return;
  ledgerEntry(g, st.token, st.name).cashOut += st.stack + (st.pendingAddon || 0);
  log(g, `${st.name} leaves the table with ${st.stack + (st.pendingAddon || 0)}`);
  g.seats[i] = null;
}

// Fold a seat out of turn (leaving/kicked).
function forceOut(g, i) {
  const h = g.hand;
  if (h && h.phase !== 'done' && h.ps[i] && !h.ps[i].folded) {
    h.ps[i].folded = true; h.ps[i].last = 'Fold';
    log(g, `${nameOf(g, i)} folds`);
    if (live(h).length === 1) return endUncontested(g);
    if (h.phase === 'bet') {
      if (roundDone(h)) advanceStreet(g);
      else if (h.toAct === i) h.toAct = nextActor(h, i);
    } else if (h.toAct === i) {
      const nxt = nextInOrder(h, i, s => !h.ps[s].folded && h.ps[s].draws.length <= h.drawRound);
      if (nxt !== null && nxt !== i) h.toAct = nxt;
      else {
        h.drawRound++; h.street++; h.phase = 'bet';
        h.toAct = nextActor(h, h.button);
        if (h.toAct === null || roundDone(h)) advanceStreet(g);
      }
    }
  }
  afterChange(g);
}

function afterChange(g) {
  g.touched = Date.now();
  const h = g.hand;
  clearTimeout(g.timer);
  if (h && h.phase !== 'done' && h.toAct !== null && g.settings.turnTime > 0) {
    const ms = g.settings.turnTime * 1000;
    h.deadline = Date.now() + ms;
    const seat = h.toAct, phase = h.phase, street = h.street;
    g.timer = setTimeout(() => {
      if (g.hand !== h || h.toAct !== seat || h.phase !== phase || h.street !== street) return;
      log(g, `${nameOf(g, seat)} ran out of time`);
      if (phase === 'draw') doDraw(g, seat, []);
      else doAction(g, seat, legal(g, seat)?.check ? 'check' : 'fold');
    }, ms);
  } else if (h) h.deadline = null;
  broadcast(g);
}

// ---------- views ----------
function view(g, token) {
  const h = g.hand;
  const me = seatOf(g, token);
  const isHost = token === g.hostToken;
  const seats = g.seats.map((st, i) => {
    if (!st) return null;
    const p = h && h.ps[i];
    let cards = null;
    if (p) {
      if (i === me || h.reveal[i]) cards = p.cards;
      else if (!p.folded) cards = p.cards.length; // count only
    }
    return {
      name: st.name, stack: st.stack, sittingOut: st.sittingOut, leaving: st.leaving,
      connected: [...g.conns].some(c => c.data.token === st.token),
      host: st.token === g.hostToken, me: i === me,
      inHand: !!p, folded: p ? p.folded : false, allIn: p ? p.allIn : false,
      bet: p ? p.bet : 0, cards, draws: p ? p.draws : [], last: p ? p.last : '',
      justDrew: i === me && p && p.justDrew ? p.justDrew : [],
      pendingAddon: st.pendingAddon || 0,
    };
  });
  let hand = null;
  if (h) {
    const bets = h.order.reduce((a, s) => a + h.ps[s].bet, 0);
    hand = {
      num: h.num, variant: h.variant, variantName: VARIANTS[h.variant].name, phase: h.phase,
      street: h.street, drawRound: h.drawRound, toAct: h.toAct, button: h.button,
      sbSeat: h.sbSeat, bbSeat: h.bbSeat, sb: h.sb, bb: h.bb, betSize: betSize(h),
      pot: pot(h) - bets, totalPot: pot(h), deadline: h.deadline, results: h.results,
      deckLeft: h.deck.length,
    };
  }
  let myHandName = null;
  if (h && me >= 0 && h.ps[me]) myHandName = VARIANTS[h.variant].evaluate(h.ps[me].cards).name;
  const ledger = Object.values(g.ledger).map(l => {
    const seated = g.seats.find(s => s && g.ledger[s.token] === l);
    const stack = seated ? seated.stack + (seated.pendingAddon || 0) : 0;
    return { name: l.name, buyIn: l.buyIn, cashOut: l.cashOut, stack, net: stack + l.cashOut - l.buyIn, seated: !!seated };
  });
  return {
    id: g.id, isHost, mySeat: me, settings: g.settings, running: g.running, paused: g.paused,
    seats, hand, legal: me >= 0 ? legal(g, me) : null, myHandName, now: Date.now(),
    requests: isHost ? g.requests.map(r => ({ id: r.id, type: r.type, name: r.name, seat: r.seat, amount: r.amount }))
      : g.requests.filter(r => r.token === token).map(r => ({ id: r.id, type: r.type, seat: r.seat, amount: r.amount })),
    ledger, log: g.log.slice(-200), chat: g.chat.slice(-100),
    hostName: (g.seats.find(s => s && s.token === g.hostToken) || {}).name || null,
    variants: Object.fromEntries(Object.entries(VARIANTS).map(([k, v]) => [k, v.name])),
  };
}
function broadcast(g) { for (const c of g.conns) c.emit('state', view(g, c.data.token)); }

// ---------- sockets ----------
io.on('connection', socket => {
  let g = null;
  const token = () => socket.data.token;
  const host = () => g && token() === g.hostToken;

  socket.on('join', ({ gameId, token: t }) => {
    const game = games.get(String(gameId));
    if (!game) return socket.emit('nogame');
    t = clean(t, 64);
    if (t.length < 16) return;
    g = game; socket.data.token = t;
    g.conns.add(socket);
    broadcast(g);
  });
  socket.on('disconnect', () => { if (g) { g.conns.delete(socket); broadcast(g); } });

  const on = (ev, fn) => socket.on(ev, data => { if (!g) return; try { fn(data || {}); } catch (e) { console.error(ev, e); } });

  on('requestSeat', ({ seat, name, amount }) => {
    seat = int(seat, 0, MAX_SEATS - 1); amount = int(amount, 1, 1e9); name = clean(name, 20);
    if (seat === null || !amount || !name) return;
    if (seatOf(g, token()) >= 0 || g.seats[seat]) return;
    g.requests = g.requests.filter(r => !(r.token === token() && r.type === 'seat'));
    const r = { id: rid(8), type: 'seat', token: token(), seat, name, amount };
    if (host()) approve(r); else { g.requests.push(r); }
    broadcast(g);
  });
  on('requestAddon', ({ amount }) => {
    amount = int(amount, 1, 1e9);
    const s = seatOf(g, token());
    if (!amount || s < 0) return;
    const r = { id: rid(8), type: 'addon', token: token(), seat: s, name: g.seats[s].name, amount };
    if (host()) approve(r); else g.requests.push(r);
    broadcast(g);
  });
  on('cancelRequest', ({ id }) => { g.requests = g.requests.filter(r => !(r.id === id && r.token === token())); broadcast(g); });

  function approve(r) {
    if (r.type === 'seat') {
      if (g.seats[r.seat] || seatOf(g, r.token) >= 0) return;
      if (g.seats.some(s => s && s.name.toLowerCase() === r.name.toLowerCase())) r.name += ` (${r.seat + 1})`;
      g.seats[r.seat] = { token: r.token, name: r.name, stack: r.amount, sittingOut: false, leaving: false, pendingAddon: 0 };
      ledgerEntry(g, r.token, r.name).buyIn += r.amount;
      log(g, `${r.name} sits in seat ${r.seat + 1} with ${r.amount}`);
      if (g.running && !g.hand) startHand(g);
    } else {
      const s = seatOf(g, r.token);
      if (s < 0) return;
      const st = g.seats[s];
      ledgerEntry(g, r.token, st.name).buyIn += r.amount;
      const inHand = g.hand && g.hand.phase !== 'done' && g.hand.ps[s];
      if (inHand) st.pendingAddon += r.amount; else st.stack += r.amount;
      log(g, `${st.name} adds ${r.amount}${inHand ? ' (after this hand)' : ''}`);
      if (g.running && !g.hand) startHand(g);
    }
  }
  on('approve', ({ id }) => {
    if (!host()) return;
    const r = g.requests.find(x => x.id === id);
    g.requests = g.requests.filter(x => x.id !== id);
    if (r) approve(r);
    broadcast(g);
  });
  on('deny', ({ id }) => { if (!host()) return; g.requests = g.requests.filter(x => x.id !== id); broadcast(g); });

  on('action', ({ type }) => { const s = seatOf(g, token()); if (s >= 0) doAction(g, s, String(type)); });
  on('draw', ({ indices }) => { const s = seatOf(g, token()); if (s >= 0) doDraw(g, s, indices); });

  on('sitOut', ({ value }) => {
    const s = seatOf(g, token()); if (s < 0) return;
    g.seats[s].sittingOut = !!value;
    log(g, `${g.seats[s].name} ${value ? 'sits out' : 'is back'}`);
    if (!value && g.running && !g.hand) startHand(g);
    broadcast(g);
  });
  function leave(s) {
    const h = g.hand;
    if (h && h.phase !== 'done' && h.ps[s]) { g.seats[s].leaving = true; forceOut(g, s); }
    else { removeSeat(g, s); broadcast(g); }
  }
  on('leave', () => { const s = seatOf(g, token()); if (s >= 0) leave(s); });
  on('kick', ({ seat }) => { if (!host()) return; seat = int(seat, 0, MAX_SEATS - 1); if (seat !== null && g.seats[seat]) { log(g, `Host removed ${g.seats[seat].name}`); leave(seat); } });
  on('setStack', ({ seat, amount }) => {
    if (!host()) return;
    seat = int(seat, 0, MAX_SEATS - 1); amount = int(amount, 0, 1e9);
    const st = seat !== null && g.seats[seat];
    if (!st || amount === null) return;
    if (g.hand && g.hand.phase !== 'done' && g.hand.ps[seat]) return socket.emit('toast', 'Wait until the hand ends to change that stack.');
    ledgerEntry(g, st.token, st.name).buyIn += amount - st.stack;
    log(g, `Host set ${st.name}'s stack to ${amount}`);
    st.stack = amount;
    if (g.running && !g.hand) startHand(g);
    broadcast(g);
  });
  on('settings', ({ variant, sb, bb, turnTime, mixed }) => {
    if (!host()) return;
    const s = g.settings;
    if (VARIANTS[variant]) s.variant = variant;
    const nsb = int(sb, 1, 1e7), nbb = int(bb, 1, 1e7);
    if (nsb && nbb && nbb >= nsb) { s.sb = nsb; s.bb = nbb; }
    const tt = int(turnTime, 0, 600); if (tt !== null) s.turnTime = tt;
    if (mixed !== undefined) s.mixed = !!mixed;
    log(g, `Host updated settings: ${s.mixed ? 'Badugi / 2-7 TD rotating each orbit' : VARIANTS[s.variant].name}, ${s.sb}/${s.bb}${s.turnTime ? `, ${s.turnTime}s timer` : ''} (from next hand)`);
    broadcast(g);
  });
  on('start', () => { if (!host()) return; g.running = true; g.paused = false; log(g, 'Host started the game'); if (!g.hand || g.hand.phase === 'done') { if (!g.nextTimer) startHand(g); } else broadcast(g); });
  on('pause', ({ value }) => {
    if (!host()) return;
    g.paused = !!value;
    log(g, value ? 'Host paused the game (after this hand)' : 'Host resumed the game');
    if (!value && (!g.hand || g.hand.phase === 'done') && !g.nextTimer) startHand(g);
    broadcast(g);
  });
  on('chat', ({ text }) => {
    text = clean(text, 300); if (!text) return;
    const s = seatOf(g, token());
    const name = s >= 0 ? g.seats[s].name : (g.ledger[token()]?.name || 'Spectator');
    g.chat.push({ t: Date.now(), name, text });
    if (g.chat.length > 200) g.chat.shift();
    broadcast(g);
  });
});

// Drop games idle for 24 hours.
setInterval(() => {
  for (const [id, g] of games) if (Date.now() - g.touched > 24 * 3600e3 && g.conns.size === 0) games.delete(id);
}, 3600e3);

server.listen(PORT, () => console.log(`Draw poker server on http://localhost:${PORT}`));
module.exports = { server, games };
