const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const E = require('./engine');
const { GAMES, FAMILIES, DIMS, STRUCT_NAMES, STRUCT_SHORT, TEN_GAME } = E;

const PORT = process.env.PORT || 3000;
const MAX_SEATS = 8;
const CAP = 4; // limit games: bet + 3 raises per round (uncapped heads-up)
const SHOWDOWN_MS = +process.env.SHOWDOWN_MS || 6000;
const FOLD_MS = +process.env.FOLD_MS || 3000;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const io = new Server(server);
const games = new Map();

const rid = n => crypto.randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n);
const int = (v, lo, hi) => { v = Math.floor(Number(v)); return Number.isFinite(v) && v >= lo && v <= hi ? v : null; };
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
const defaultStructures = () => Object.fromEntries(Object.entries(GAMES).map(([k, v]) => [k, v.def]));
const capOf = st => (st.endsWith('cap') ? st : null);
const structName = (st, capBB) => (capOf(st) ? `${STRUCT_NAMES[st.replace('cap', '')]}, ${capBB} BB cap` : STRUCT_NAMES[st]);
const gameLabel = (id, st, capBB) => `${capOf(st) ? `${STRUCT_SHORT[st.replace('cap', '')]} ${capBB}BB cap` : STRUCT_SHORT[st]} ${GAMES[id].name}`;
// rotation entries are "game" (use the table's structure for it) or "game:structure"
const parseEntry = (e, structures) => { const [game, st] = String(e).split(':'); return GAMES[game] ? { game, structure: STRUCT_NAMES[st] ? st : structures[game] } : null; };

// ---------- HTTP ----------
app.post('/api/create', (req, res) => {
  const b = req.body || {};
  const token = clean(b.token, 64);
  if (token.length < 16) return res.status(400).json({ error: 'bad token' });
  const game = GAMES[b.game] ? b.game : 'badugi';
  const sb = int(b.sb, 1, 1e7) || 1;
  const bb = int(b.bb, sb, 1e7) || sb * 2;
  const structures = defaultStructures();
  if (STRUCT_NAMES[b.structure]) structures[game] = b.structure;
  const mode = ['fixed', 'rotate', 'loser'].includes(b.mode) ? b.mode : 'fixed';
  const id = rid(10);
  games.set(id, {
    id, hostToken: token, created: Date.now(), touched: Date.now(),
    settings: {
      game, mode, structures, sb, bb,
      ante: Math.max(1, Math.round(bb / 10)), bringIn: Math.max(1, Math.round(bb / 4)),
      turnTime: 0, chooseTime: 30, capBB: 40, rotation: TEN_GAME.map(t => `${t.game}:${t.structure}`),
    },
    seats: Array(MAX_SEATS).fill(null),
    requests: [], ledger: {}, log: [], chat: [],
    button: null, hand: null, handNum: 0, running: false, paused: false,
    rot: { idx: 0, left: null }, choice: null, choosing: null,
    conns: new Set(), timer: null, nextTimer: null, chooseTimer: null,
  });
  res.json({ id });
});
app.get('/api/games', (req, res) => res.json({
  games: Object.fromEntries(Object.entries(GAMES).map(([k, v]) => [k, { name: v.name, group: v.group, def: v.def, desc: v.desc }])),
  structNames: STRUCT_NAMES, tenGame: TEN_GAME,
}));
app.get('/g/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ---------- helpers ----------
function log(g, text) {
  g.log.push({ t: Date.now(), hand: g.hand ? g.hand.num : g.handNum, text });
  if (g.log.length > 600) g.log.splice(0, g.log.length - 600);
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
const live = h => h.order.filter(s => !h.ps[s].folded);
const canAct = h => h.order.filter(s => !h.ps[s].folded && !h.ps[s].allIn);
const potTotal = h => h.order.reduce((a, s) => a + h.ps[s].total, 0);
const fam = h => FAMILIES[GAMES[h.game].family];
const stepsOf = h => GAMES[h.game].steps || fam(h).steps;
const isStudFam = h => !fam(h).blinds;
const betSize = h => (h.betRound < fam(h).bigFrom ? h.bb : h.bb * 2);

function put(g, h, seat, amt, isBet = true) {
  const st = g.seats[seat], p = h.ps[seat];
  const a = Math.max(0, Math.min(amt, effStack(g, h, seat)));
  st.stack -= a; p.total += a;
  if (isBet) p.bet += a;
  if (st.stack === 0 || (h.capChips && p.total >= h.capChips)) { p.allIn = true; p.capped = st.stack > 0; }
  return a;
}
// Chips a player can still put in this hand: stack, limited by the cap in capped big-bet games.
function effStack(g, h, seat) {
  const st = g.seats[seat], p = h.ps[seat];
  return h.capChips ? Math.max(0, Math.min(st.stack, h.capChips - p.total)) : st.stack;
}
function drawCard(h) {
  if (!h.deck.length && h.muck.length) { h.deck = E.shuffle(h.muck); h.muck = []; h.reshuffled = true; }
  return h.deck.pop() || null;
}
const C = n => `\u0001${n}\u0002`; // tags a chip amount for client-side chips/BB display
function hist(h, seat, text) {
  const cur = h.actions[h.actions.length - 1];
  if (cur) cur.items.push({ seat, text });
}

// ---------- choosing the game for a hand ----------
function pickGame(g, eligCount) {
  const s = g.settings;
  if (g.choice) { const c = g.choice; g.choice = null; return c; }
  if (s.mode === 'rotate' && s.rotation.length) {
    const r = g.rot;
    if (r.left === null) { r.idx = r.idx % s.rotation.length; r.left = eligCount; }
    else if (r.left <= 0) { r.idx = (r.idx + 1) % s.rotation.length; r.left = eligCount; }
    r.left--;
    return parseEntry(s.rotation[r.idx], s.structures) || { game: s.game, structure: s.structures[s.game] };
  }
  if (s.mode === 'loser' && g.lastGame) return g.lastGame;
  return { game: s.game, structure: s.structures[s.game] };
}

// ---------- hand flow ----------
function startHand(g) {
  clearTimeout(g.nextTimer); g.nextTimer = null;
  clearTimeout(g.chooseTimer); g.choosing = null;
  if (!g.running || g.paused) { broadcast(g); return; }
  const elig = [];
  g.seats.forEach((s, i) => { if (s && !s.sittingOut && !s.leaving && s.stack > 0) elig.push(i); });
  if (elig.length < 2) { g.hand = null; broadcast(g); return; }
  let { game, structure } = pickGame(g, elig.length);
  let G = GAMES[game];
  if (G.cards && FAMILIES[G.family].blinds && G.cards * elig.length + 5 * (G.boards || 1) > (G.short ? 36 : 52) && G.fallback) {
    log(g, `Not enough cards for ${G.name} with ${elig.length} players; dealing ${GAMES[G.fallback].name} instead`);
    game = G.fallback; G = GAMES[game];
  }
  g.lastGame = { game, structure };
  const F = FAMILIES[G.family];
  g.button = g.button === null ? elig[crypto.randomInt(elig.length)] : (elig.find(s => s > g.button) ?? elig[0]);
  const bi = elig.indexOf(g.button);
  const order = [...elig.slice(bi + 1), ...elig.slice(0, bi + 1)]; // left of button ... button
  const st = g.settings;
  const h = {
    num: ++g.handNum, game, structure, betType: structure.replace('cap', ''), capChips: capOf(structure) ? st.capBB * st.bb : 0, capBB: st.capBB, sb: st.sb, bb: st.bb, ante: st.ante, bringIn: Math.min(st.bringIn, st.bb),
    deck: E.newDeck(!!G.short), muck: [], board: [], board2: G.boards === 2 ? [] : null, ps: {}, order, button: g.button, drawMode: null,
    stepIdx: 0, betRound: 0, drawRound: 0, phase: 'bet', currentBet: 0, lastRaise: st.bb, betsCount: 0,
    toAct: null, bringInPending: false, deadline: null, results: null, reveal: {}, actions: [],
  };
  g.hand = h;
  for (const s of order) h.ps[s] = { cards: [], up: [], folded: false, allIn: false, bet: 0, total: 0, acted: false, raiseClosed: false, draws: [], last: '', justDrew: [], doneStep: -1 };
  const deal = (s, up) => { h.ps[s].cards.push(h.deck.pop()); h.ps[s].up.push(up); };
  log(g, `— Hand #${h.num}: ${structName(structure, st.capBB)} ${G.name}, ${F.blinds ? `blinds ${C(h.sb)}/${C(h.bb)}` : `ante ${C(h.ante)}, bring-in ${C(h.bringIn)}, bets ${C(h.bb)}/${C(h.bb * 2)}`}`);
  h.actions.push({ label: F.rounds[0], items: [] });
  for (const step of G.pre || []) dealStep(g, h, step);

  if (F.blinds) {
    for (let k = 0; k < G.cards; k++) for (const s of order) deal(s, false);
    const headsUp = order.length === 2;
    const sbSeat = headsUp ? g.button : order[0];
    const bbSeat = headsUp ? order[0] : order[1];
    h.sbSeat = sbSeat; h.bbSeat = bbSeat;
    put(g, h, sbSeat, h.sb); h.ps[sbSeat].last = `SB ${C(h.ps[sbSeat].bet)}`;
    put(g, h, bbSeat, h.bb); h.ps[bbSeat].last = `BB ${C(h.ps[bbSeat].bet)}`;
    hist(h, sbSeat, `SB ${C(h.ps[sbSeat].bet)}`); hist(h, bbSeat, `BB ${C(h.ps[bbSeat].bet)}`);
    log(g, `${nameOf(g, sbSeat)} posts small blind ${C(h.ps[sbSeat].bet)}; ${nameOf(g, bbSeat)} posts big blind ${C(h.ps[bbSeat].bet)}`);
    h.currentBet = h.bb; h.betsCount = 1;
    h.toAct = nextActor(h, bbSeat);
  } else { // stud
    for (const kind of F.deal) for (const s of order) deal(s, kind === 'up');
    for (const s of order) put(g, h, s, h.ante, false);
    log(g, `Everyone antes ${C(h.ante)}`);
    hist(h, null, `antes ${C(h.ante)}`);
    const bis = bringInSeat(h);
    if (bis !== null) { h.bringInPending = true; h.toAct = bis; }
    else h.toAct = nextActor(h, order[order.length - 1]);
  }
  for (const s of order) if (h.ps[s].cards.some((c, k) => h.ps[s].up[k])) log(g, `${nameOf(g, s)} shows ${h.ps[s].cards.filter((c, k) => h.ps[s].up[k]).join(' ')}`);
  if (h.toAct === null || (!h.bringInPending && roundDone(h))) finishRound(g);
  afterChange(g);
}

// Stud bring-in: lowest upcard in Seven Card Stud (suits low to high c,d,h,s),
// highest upcard in Razz (aces low) and Stud 2-7 (aces high).
function bringInSeat(h) {
  const G = GAMES[h.game];
  const suitIdx = c => 'cdhs'.indexOf(c[1]);
  let best = null, seat = null;
  for (const s of canAct(h)) {
    const p = h.ps[s], c = p.cards[p.up.indexOf(true)];
    let r = E.rv(c);
    if (G.bring === 'highA5' && r === 14) r = 1;
    const score = r * 4 + suitIdx(c);
    const pick = G.bring === 'low' ? (best === null || score < best) : (best === null || score > best);
    if (pick) { best = score; seat = s; }
  }
  return seat;
}
// Stud: best showing hand acts first after 3rd street.
function bestShowing(h) {
  const G = GAMES[h.game];
  const dim = DIMS[G.show || G.dims[0]];
  let best = null, seat = null;
  for (const s of canAct(h)) {
    const p = h.ps[s];
    const upc = p.cards.filter((c, k) => p.up[k]);
    const e = dim.fn({ cards: upc }, [], h);
    if (!best || E.cmpKey(e.key, best) < 0) { best = e.key; seat = s; }
  }
  return seat;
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
function firstToAct(h) {
  if (isStudFam(h)) {
    const s = bestShowing(h);
    return s === null ? null : s;
  }
  return nextActor(h, h.button);
}

function legal(g, seat) {
  const h = g.hand;
  if (!h || h.phase !== 'bet' || h.toAct !== seat) return null;
  const p = h.ps[seat], st = g.seats[seat];
  const S = h.betType, bs = betSize(h);
  const eff = effStack(g, h, seat);
  const maxAll = p.bet + eff;
  const capLimited = eff < st.stack;
  const pot = potTotal(h);
  const others = canAct(h).filter(s => s !== seat).length > 0;
  if (h.bringInPending) {
    const minTo = Math.min(S === 'limit' ? bs : h.bb, maxAll);
    const maxTo = S === 'limit' ? minTo : S === 'no' ? maxAll : Math.min(maxAll, Math.max(minTo, pot + h.bb));
    return {
      structure: S, fold: false, check: false, call: Math.min(h.bringIn, eff), callLabel: 'Bring in', capLimited, eff,
      raise: eff > h.bringIn, minTo, maxTo, raiseLabel: 'Complete', pot, toCall: 0, currentBet: 0, myBet: p.bet,
    };
  }
  const toCallFull = h.currentBet - p.bet;
  const toCall = Math.min(toCallFull, eff);
  const base = S === 'limit' ? bs : h.bb;
  const fullMin = h.currentBet < base ? base : h.currentBet + (S === 'limit' ? bs : h.lastRaise);
  const capped = S === 'limit' && live(h).length > 2 && h.betsCount >= CAP;
  const canRaise = !p.raiseClosed && !capped && eff > toCallFull && others;
  const minTo = Math.min(fullMin, maxAll);
  let maxTo = maxAll;
  if (S === 'limit') maxTo = minTo;
  else if (S === 'pot') maxTo = Math.min(maxAll, Math.max(minTo, h.currentBet + pot + toCallFull));
  const isStudComplete = isStudFam(h) && h.betRound === 0 && h.currentBet < h.bb;
  return {
    structure: S, fold: toCall > 0, check: toCall === 0, call: toCall > 0 ? toCall : 0, callLabel: 'Call', capLimited, eff,
    raise: canRaise, minTo, maxTo, fullMin, pot, toCall: toCallFull, currentBet: h.currentBet, myBet: p.bet,
    raiseLabel: isStudComplete ? 'Complete' : h.currentBet === 0 ? 'Bet' : 'Raise to',
    allIn: maxAll,
  };
}

function doAction(g, seat, type, amount) {
  const h = g.hand, L = legal(g, seat);
  if (!L) return;
  const p = h.ps[seat], who = nameOf(g, seat);
  const ai = () => (p.allIn ? (p.capped ? ' (capped)' : ' (all in)') : '');
  if (h.bringInPending) {
    if (type === 'call') {
      put(g, h, seat, L.call);
      h.currentBet = p.bet;
      p.last = `Bring-in ${C(p.bet)}${ai()}`; hist(h, seat, `bring-in ${C(p.bet)}`);
      log(g, `${who} brings in for ${C(p.bet)}${ai()}`);
    } else if (type === 'raise' && L.raise) {
      let to = L.structure === 'limit' ? L.minTo : int(amount, L.minTo, L.maxTo);
      if (to === null) return;
      put(g, h, seat, to - p.bet);
      h.currentBet = p.bet; h.betsCount = 1; h.lastRaise = Math.max(h.bb, p.bet);
      p.last = `Complete ${C(p.bet)}${ai()}`; hist(h, seat, `completes ${C(p.bet)}${ai()}`);
      log(g, `${who} completes to ${C(p.bet)}${ai()}`);
    } else return;
    h.bringInPending = false;
    p.acted = true;
    return afterAction(g, seat);
  }
  if (type === 'fold' && !L.fold) type = 'check'; // never fold when checking is free
  if (type === 'fold') { p.folded = true; p.last = 'Fold'; hist(h, seat, 'fold'); log(g, `${who} folds`); }
  else if (type === 'check') {
    if (!L.check) return;
    p.last = 'Check'; hist(h, seat, 'check'); log(g, `${who} checks`);
  } else if (type === 'call') {
    if (!L.call) return;
    put(g, h, seat, L.call);
    p.last = `Call ${C(p.bet)}${ai()}`; hist(h, seat, `call ${C(p.bet)}${ai()}`);
    log(g, `${who} calls ${C(L.call)}${ai()}`);
  } else if (type === 'raise') {
    if (!L.raise) return;
    let to = L.structure === 'limit' ? L.minTo : int(amount, 0, 1e12);
    if (to === null) return;
    if (to >= L.allIn) to = L.allIn;
    if (to < L.minTo || to > L.maxTo) return;
    const old = h.currentBet, word = L.raiseLabel;
    put(g, h, seat, to - p.bet);
    if (p.bet >= L.fullMin) {
      h.betsCount++;
      if (L.structure !== 'limit') h.lastRaise = Math.max(h.bb, p.bet - old);
      for (const s of canAct(h)) if (s !== seat) { h.ps[s].acted = false; h.ps[s].raiseClosed = false; }
    } else { // all-in for less than a full raise: doesn't reopen raising for those who already acted
      for (const s of canAct(h)) if (s !== seat) { if (h.ps[s].acted) h.ps[s].raiseClosed = true; h.ps[s].acted = false; }
    }
    h.currentBet = Math.max(old, p.bet);
    const verb = word === 'Bet' ? 'bet' : word === 'Complete' ? 'complete' : 'raise';
    p.last = `${word} ${C(p.bet)}${ai()}`; hist(h, seat, `${verb} ${C(p.bet)}${ai()}`);
    log(g, `${who} ${word === 'Bet' ? 'bets' : word === 'Complete' ? 'completes to' : 'raises to'} ${C(p.bet)}${ai()}`);
  } else return;
  p.acted = true;
  afterAction(g, seat);
}
function afterAction(g, seat) {
  const h = g.hand;
  if (live(h).length === 1) return endUncontested(g);
  if (roundDone(h)) finishRound(g);
  else h.toAct = nextActor(h, seat);
  afterChange(g);
}

// Close the betting round and run dealing steps until someone must act.
function finishRound(g) {
  const h = g.hand;
  for (const s of h.order) { const p = h.ps[s]; p.bet = 0; p.acted = false; p.raiseClosed = false; }
  h.currentBet = 0; h.betsCount = 0; h.lastRaise = h.bb; h.bringInPending = false;
  runSteps(g);
}
function runSteps(g) {
  const h = g.hand, F = fam(h), steps = stepsOf(h);
  while (true) {
    h.stepIdx++;
    if (h.stepIdx >= steps.length) return showdown(g);
    const step = steps[h.stepIdx];
    if (step === 'bet') {
      h.betRound++; h.phase = 'bet'; h.drawMode = null;
      h.actions.push({ label: F.rounds[h.betRound], items: [] });
      for (const s of live(h)) if (!/^(Draws|Stands|Fold|Discards)/.test(h.ps[s].last)) h.ps[s].last = '';
      h.toAct = firstToAct(h);
      if (h.toAct !== null && !roundDone(h)) {
        log(g, `${F.rounds[h.betRound]} — pot ${C(potTotal(h))}${h.betType === 'limit' ? ` (${C(betSize(h))} bets)` : ''}`);
        return;
      }
      continue; // nobody can bet; keep dealing
    }
    if (step === 'draw' || step.startsWith('discard')) {
      const exact = step === 'draw' ? null : +step.slice(7);
      h.phase = 'draw';
      h.drawMode = { replace: !exact, exact };
      const label = exact ? `Discard ${exact}` : F.draws[h.drawRound];
      h.actions.push({ label, items: [] });
      h.toAct = nextInOrder(h, h.button, s => !h.ps[s].folded);
      for (const s of live(h)) h.ps[s].last = '';
      log(g, `${label} — pot ${C(potTotal(h))}`);
      return;
    }
    dealStep(g, h, step);
  }
}
// Non-interactive dealing: board cards and stud streets.
function dealStep(g, h, step) {
  if (step.startsWith('board')) {
    const n = +step.slice(5);
    const boards = h.board2 ? [h.board, h.board2] : [h.board];
    boards.forEach((b, bi) => {
      const before = b.length, cards = [];
      for (let i = 0; i < n; i++) { const c = drawCard(h); if (c) { b.push(c); cards.push(c); } }
      const name = b.length === 3 && before < 3 ? 'Flop' : b.length === 4 ? 'Turn' : b.length === 5 ? 'River' : 'Board';
      log(g, `${boards.length > 1 ? `Board ${bi + 1} ` : ''}${name}: ${cards.join(' ')}`);
    });
    return;
  }
  if (step === 'up' || step === 'down') {
    const players = live(h);
    if (h.deck.length < players.length) {
      const c = h.deck.pop();
      h.board.push(c);
      log(g, `Not enough cards left: ${c} is dealt face up as a community card`);
    } else {
      for (const s of players) { h.ps[s].cards.push(h.deck.pop()); h.ps[s].up.push(step === 'up'); h.ps[s].last = ''; }
      if (step === 'up') log(g, players.map(s => `${nameOf(g, s)} ${h.ps[s].cards[h.ps[s].cards.length - 1]}`).join(', '));
    }
  }
}

function doDraw(g, seat, indices) {
  const h = g.hand;
  if (!h || h.phase !== 'draw' || h.toAct !== seat) return;
  const p = h.ps[seat], mode = h.drawMode || { replace: true };
  if (!Array.isArray(indices)) return;
  const idx = [...new Set(indices.map(Number))].filter(i => Number.isInteger(i) && i >= 0 && i < p.cards.length);
  if (mode.exact && idx.length !== mode.exact) return;
  const discards = idx.sort((a, b) => b - a).map(i => { p.up.splice(i, 1); return p.cards.splice(i, 1)[0]; });
  const k = discards.length;
  p.doneStep = h.stepIdx;
  if (mode.replace) {
    const newCards = [];
    for (let i = 0; i < k; i++) {
      const c = drawCard(h);
      if (h.reshuffled) { log(g, 'Discards reshuffled into the deck'); h.reshuffled = false; }
      newCards.push(c || discards.pop());
    }
    for (const c of newCards) { p.cards.push(c); p.up.push(false); }
    p.draws.push(k);
    p.justDrew = newCards;
    p.last = k ? `Draws ${k}` : 'Stands pat';
    hist(h, seat, k ? `draws ${k}` : 'pat');
    log(g, `${nameOf(g, seat)} ${k ? `draws ${k}` : 'stands pat'}`);
  } else {
    p.last = `Discards ${k}`;
    hist(h, seat, `discards ${k}`);
    log(g, `${nameOf(g, seat)} discards ${k}`);
  }
  h.muck.push(...discards);
  nextDrawer(g, seat);
}
function nextDrawer(g, seat) {
  const h = g.hand;
  const nxt = nextInOrder(h, seat, s => !h.ps[s].folded && h.ps[s].doneStep !== h.stepIdx);
  if (nxt !== null && nxt !== seat) { h.toAct = nxt; return afterChange(g); }
  if (h.drawMode && h.drawMode.replace) h.drawRound++;
  runSteps(g);
  afterChange(g);
}

function describe(h, seat) {
  const G = GAMES[h.game], p = h.ps[seat];
  const parts = [];
  for (const d of G.dims) {
    try {
      const boardLen = d === 'highB2' ? (h.board2 || []).length : h.board.length;
      if (E.FIVE_CARD_DIMS.has(d) && !isStudFam(h) && p.cards.length + boardLen < 5) continue;
      const e = DIMS[d].fn(p, h.board, h);
      if (e) parts.push(G.dims.length > 1 ? `${DIMS[d].label}: ${e.name}` : e.name);
    } catch { /* not enough cards yet */ }
  }
  return parts.join(' · ') || null;
}

function showdown(g) {
  const h = g.hand, G = GAMES[h.game];
  h.phase = 'done'; h.toAct = null;
  const contenders = live(h);
  const evals = {}, names = {};
  for (const s of contenders) {
    evals[s] = G.dims.map(d => DIMS[d].fn(h.ps[s], h.board, h));
    names[s] = evals[s].map((e, i) => {
      const lbl = DIMS[G.dims[i]].label;
      if (G.dims.length === 1) return e ? e.name : '';
      return e ? `${lbl}: ${e.name.replace(/ low$/, '')}` : `no ${lbl.toLowerCase()}`;
    }).filter(Boolean).join(' · ');
    h.reveal[s] = true;
    log(g, `${nameOf(g, s)} shows ${h.ps[s].cards.join(' ')} (${names[s]})`);
  }
  const contrib = {};
  for (const s of h.order) contrib[s] = h.ps[s].total;
  let fallback = null;
  if (G.fallbackDim) { fallback = {}; for (const s of contenders) fallback[s] = DIMS[G.fallbackDim].fn(h.ps[s], h.board, h); }
  const pots = E.splitPots(contrib, contenders, evals, h.order, G.dims.length, fallback);
  const won = {};
  pots.forEach((pt, i) => {
    const label = pots.length > 1 ? (i === 0 ? 'the main pot' : `side pot ${i}`) : 'the pot';
    for (const part of pt.parts) {
      for (const w in part.shares) {
        g.seats[w].stack += part.shares[w]; won[w] = (won[w] || 0) + part.shares[w];
        const dimLabel = part.dim < 0 ? ' (nobody qualified)' : G.dims.length > 1 ? ` (${DIMS[G.dims[part.dim]].label.toLowerCase()})` : '';
        const e = part.dim < 0 ? fallback[w] : evals[w][part.dim];
        log(g, `${nameOf(g, +w)} wins ${C(part.shares[w])} from ${label}${dimLabel}${pt.eligible.length > 1 && e ? ` with ${e.name}` : ''}`);
      }
    }
  });
  h.results = { winners: Object.keys(won).map(Number), won, names };
  for (const s of h.order) h.ps[s].last = won[s] ? `Wins ${C(won[s])}` : (h.ps[s].folded ? h.ps[s].last : '');
  endHand(g, SHOWDOWN_MS, won);
}

function endUncontested(g) {
  const h = g.hand;
  const w = live(h)[0];
  const amt = potTotal(h);
  g.seats[w].stack += amt;
  h.phase = 'done'; h.toAct = null;
  h.results = { winners: [w], won: { [w]: amt }, names: {} };
  h.ps[w].last = `Wins ${C(amt)}`;
  log(g, `${nameOf(g, w)} wins ${C(amt)} uncontested`);
  endHand(g, FOLD_MS, { [w]: amt });
}

function endHand(g, delay, won) {
  const h = g.hand;
  clearTimeout(g.timer); h.deadline = null;
  // Loser = biggest net loss this hand (ties: whoever put in more, then first to the button's left).
  let loser = null, worst = 0;
  for (const s of h.order) {
    const net = (won[s] || 0) - h.ps[s].total;
    if (net < worst || (net === worst && loser !== null && h.ps[s].total > h.ps[loser].total)) { worst = net; loser = s; }
  }
  h.loser = loser;
  for (const s of h.order) {
    const st = g.seats[s];
    if (st && st.pendingAddon) { st.stack += st.pendingAddon; st.pendingAddon = 0; }
  }
  g.seats.forEach((st, i) => { if (st && st.leaving) removeSeat(g, i); });
  const earliest = Date.now() + delay;
  if (g.settings.mode === 'loser' && loser !== null && g.seats[loser] && g.running && !g.paused) {
    // the loser opens the picker with a button, so the finished hand stays on screen
    beginChoosing(g, loser, earliest);
  } else {
    g.nextTimer = setTimeout(() => startHand(g), delay);
  }
  afterChange(g);
}

function beginChoosing(g, loser, earliest) {
  const ms = g.settings.chooseTime * 1000;
  g.choosing = { seat: loser, token: g.seats[loser].token, deadline: Date.now() + ms, earliest };
  log(g, `${nameOf(g, loser)} lost the most and picks the next game`);
  g.chooseTimer = setTimeout(() => {
    if (!g.choosing) return;
    log(g, `${nameOf(g, loser)} didn't choose in time; same game again`);
    g.choosing = null;
    startHand(g);
  }, ms);
}

function removeSeat(g, i) {
  const st = g.seats[i];
  if (!st) return;
  ledgerEntry(g, st.token, st.name).cashOut += st.stack + (st.pendingAddon || 0);
  log(g, `${st.name} leaves the table with ${C(st.stack + (st.pendingAddon || 0))}`);
  g.seats[i] = null;
}

// Fold a seat out of turn (leaving/kicked).
function forceOut(g, i) {
  const h = g.hand;
  if (h && h.phase !== 'done' && h.ps[i] && !h.ps[i].folded) {
    h.ps[i].folded = true; h.ps[i].last = 'Fold';
    hist(h, i, 'fold');
    log(g, `${nameOf(g, i)} folds`);
    if (live(h).length === 1) return endUncontested(g);
    if (h.phase === 'bet') {
      if (h.toAct === i && h.bringInPending) { h.bringInPending = false; h.toAct = nextActor(h, i); }
      if (roundDone(h)) finishRound(g);
      else if (h.toAct === i) h.toAct = nextActor(h, i);
    } else if (h.toAct === i) return nextDrawer(g, i);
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
    const seat = h.toAct, phase = h.phase, step = h.stepIdx;
    g.timer = setTimeout(() => {
      if (g.hand !== h || h.toAct !== seat || h.phase !== phase || h.stepIdx !== step) return;
      log(g, `${nameOf(g, seat)} ran out of time`);
      if (phase === 'draw') doDraw(g, seat, h.drawMode && h.drawMode.exact ? [...Array(h.drawMode.exact).keys()] : []);
      else if (h.bringInPending) doAction(g, seat, 'call');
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
    let cards = null, up = null;
    if (p && (!p.folded || i === me || h.reveal[i])) {
      const visible = i === me || h.reveal[i];
      cards = p.cards.map((c, k) => (visible || p.up[k] ? c : null));
      up = p.up.slice();
    }
    return {
      name: st.name, stack: st.stack, sittingOut: st.sittingOut, leaving: st.leaving,
      connected: [...g.conns].some(c => c.data.token === st.token),
      host: st.token === g.hostToken, me: i === me,
      inHand: !!p, folded: p ? p.folded : false, allIn: p ? p.allIn : false, capped: p ? !!p.capped : false,
      bet: p ? p.bet : 0, cards, up, draws: p ? p.draws : [], last: p ? p.last : '',
      justDrew: i === me && p ? p.justDrew : [], pendingAddon: st.pendingAddon || 0,
    };
  });
  let hand = null;
  if (h) {
    const G = GAMES[h.game], F = FAMILIES[G.family];
    hand = {
      num: h.num, game: h.game, gameName: G.name, structure: h.structure, label: gameLabel(h.game, h.structure, h.capBB), capChips: h.capChips,
      family: G.family, phase: h.phase, betRound: h.betRound, drawRound: h.drawRound,
      roundName: h.phase === 'draw' ? (h.drawMode && h.drawMode.exact ? `Discard ${h.drawMode.exact}` : F.draws[h.drawRound]) : F.rounds[h.betRound],
      drawExact: h.phase === 'draw' && h.drawMode ? h.drawMode.exact : null, board2: h.board2, stud: !F.blinds,
      toAct: h.toAct, button: h.button, board: h.board, totalPot: potTotal(h),
      deadline: h.deadline, results: h.results, actions: h.actions, loser: h.loser ?? null,
      revealed: Object.keys(h.reveal).map(Number), shownNames: h.shownNames || {},
      sb: h.sb, bb: h.bb, betSize: betSize(h), bringInPending: h.bringInPending,
    };
  }
  const ledger = Object.values(g.ledger).map(l => {
    const seated = g.seats.find(s => s && g.ledger[s.token] === l);
    const stack = seated ? seated.stack + (seated.pendingAddon || 0) : 0;
    return { name: l.name, buyIn: l.buyIn, cashOut: l.cashOut, stack, net: stack + l.cashOut - l.buyIn, seated: !!seated };
  });
  const ch = g.choosing;
  return {
    id: g.id, isHost, mySeat: me, settings: g.settings, running: g.running, paused: g.paused,
    seats, hand, legal: me >= 0 ? legal(g, me) : null,
    myHandName: h && me >= 0 && h.ps[me] && !h.ps[me].folded ? describe(h, me) : null, now: Date.now(),
    choosing: ch ? { seat: ch.seat, name: nameOf(g, ch.seat), deadline: ch.deadline, me: ch.token === token } : null,
    requests: isHost ? g.requests.map(r => ({ id: r.id, type: r.type, name: r.name, seat: r.seat, amount: r.amount }))
      : g.requests.filter(r => r.token === token).map(r => ({ id: r.id, type: r.type, seat: r.seat, amount: r.amount })),
    ledger, log: g.log.slice(-250), chat: g.chat.slice(-100),
    hostName: (g.seats.find(s => s && s.token === g.hostToken) || {}).name || null,
    games: Object.fromEntries(Object.entries(GAMES).map(([k, v]) => [k, { name: v.name, group: v.group, family: v.family, desc: v.desc }])),
    structNames: STRUCT_NAMES, tenGame: TEN_GAME,
  };
}
function broadcast(g) { for (const c of g.conns) c.emit('state', view(g, c.data.token)); }

// ---------- sockets ----------
io.on('connection', socket => {
  let g = null;
  const token = () => socket.data.token;
  const host = () => g && token() === g.hostToken;

  socket.on('join', ({ gameId, token: t } = {}) => {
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
    if (host()) approve(r); else g.requests.push(r);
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
      log(g, `${r.name} sits in seat ${r.seat + 1} with ${C(r.amount)}`);
    } else {
      const s = seatOf(g, r.token);
      if (s < 0) return;
      const st = g.seats[s];
      ledgerEntry(g, r.token, st.name).buyIn += r.amount;
      const inHand = g.hand && g.hand.phase !== 'done' && g.hand.ps[s];
      if (inHand) st.pendingAddon += r.amount; else st.stack += r.amount;
      log(g, `${st.name} adds ${C(r.amount)}${inHand ? ' (after this hand)' : ''}`);
    }
    if (g.running && !g.hand && !g.nextTimer && !g.choosing) startHand(g);
  }
  on('approve', ({ id }) => {
    if (!host()) return;
    const r = g.requests.find(x => x.id === id);
    g.requests = g.requests.filter(x => x.id !== id);
    if (r) approve(r);
    broadcast(g);
  });
  on('deny', ({ id }) => { if (!host()) return; g.requests = g.requests.filter(x => x.id !== id); broadcast(g); });

  on('action', ({ type, amount }) => { const s = seatOf(g, token()); if (s >= 0) doAction(g, s, String(type), amount); });
  on('draw', ({ indices }) => { const s = seatOf(g, token()); if (s >= 0) doDraw(g, s, indices); });

  on('chooseGame', ({ game, structure }) => {
    const ch = g.choosing;
    if (!ch || ch.token !== token() || !GAMES[game]) return;
    const st = STRUCT_NAMES[structure] ? structure : g.settings.structures[game];
    g.choice = { game, structure: st };
    g.choosing = null; clearTimeout(g.chooseTimer);
    log(g, `${nameOf(g, ch.seat)} chooses ${structName(st, g.settings.capBB)} ${GAMES[game].name}`);
    g.nextTimer = setTimeout(() => startHand(g), Math.max(800, ch.earliest - Date.now()));
    broadcast(g);
  });

  // After a hand is over, anyone who was dealt in (folded, lost or won) may turn their cards face up.
  on('showHand', () => {
    const s = seatOf(g, token()), h = g.hand;
    if (s < 0 || !h || h.phase !== 'done' || !h.ps[s] || h.reveal[s]) return;
    h.reveal[s] = true;
    h.shownNames = h.shownNames || {};
    h.shownNames[s] = describe(h, s) || '';
    log(g, `${nameOf(g, s)} shows ${h.ps[s].cards.join(' ')}${h.shownNames[s] ? ` (${h.shownNames[s]})` : ''}`);
    broadcast(g);
  });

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
    log(g, `Host set ${st.name}'s stack to ${C(amount)}`);
    st.stack = amount;
    if (g.running && !g.hand) startHand(g);
    broadcast(g);
  });
  on('settings', d => {
    if (!host()) return;
    const s = g.settings;
    if (GAMES[d.game]) s.game = d.game;
    if (['fixed', 'rotate', 'loser'].includes(d.mode)) { if (s.mode !== d.mode) g.rot = { idx: 0, left: null }; s.mode = d.mode; }
    if (d.structures && typeof d.structures === 'object') for (const k in GAMES) if (STRUCT_NAMES[d.structures[k]]) s.structures[k] = d.structures[k];
    if (Array.isArray(d.rotation)) { const r = d.rotation.map(String).filter(x => parseEntry(x, s.structures)); if (r.length) { s.rotation = r; g.rot = { idx: 0, left: null }; } }
    const cap = int(d.capBB, 1, 10000); if (cap !== null) s.capBB = cap;
    const nsb = int(d.sb, 1, 1e7), nbb = int(d.bb, 1, 1e7);
    if (nsb && nbb && nbb >= nsb) { s.sb = nsb; s.bb = nbb; }
    const an = int(d.ante, 0, 1e7); if (an !== null) s.ante = an;
    const br = int(d.bringIn, 1, 1e7); if (br !== null) s.bringIn = br;
    const tt = int(d.turnTime, 0, 600); if (tt !== null) s.turnTime = tt;
    const ct = int(d.chooseTime, 5, 300); if (ct !== null) s.chooseTime = ct;
    if (s.mode === 'fixed') g.lastGame = null;
    const modeText = s.mode === 'rotate' ? `rotation: ${s.rotation.map(x => { const e = parseEntry(x, s.structures); return gameLabel(e.game, e.structure, s.capBB); }).join(', ')}` : s.mode === 'loser' ? "loser's choice" : gameLabel(s.game, s.structures[s.game], s.capBB);
    log(g, `Host updated settings — ${modeText}; blinds ${s.sb}/${s.bb}, ante ${s.ante}, bring-in ${s.bringIn} (from next hand)`);
    broadcast(g);
  });
  on('start', () => {
    if (!host()) return;
    g.running = true; g.paused = false; log(g, 'Host started the game');
    if ((!g.hand || g.hand.phase === 'done') && !g.nextTimer && !g.choosing) startHand(g); else broadcast(g);
  });
  on('pause', ({ value }) => {
    if (!host()) return;
    g.paused = !!value;
    log(g, value ? 'Host paused the game (after this hand)' : 'Host resumed the game');
    if (!value && (!g.hand || g.hand.phase === 'done') && !g.nextTimer && !g.choosing) startHand(g);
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

setInterval(() => {
  for (const [id, g] of games) if (Date.now() - g.touched > 24 * 3600e3 && g.conns.size === 0) games.delete(id);
}, 3600e3);

server.listen(PORT, () => console.log(`LowDraw server on http://localhost:${PORT}`));
module.exports = { server, games };
