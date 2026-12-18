// Simulates N players over many hands and checks chip conservation and hidden-card leaks.
// usage: node test/bots.js <players> <hands> <game|rotate|loser> [structure]
process.env.PORT = process.env.PORT || 3999;
const { games } = require('../server');
const E = require('../engine');
const { io } = require('socket.io-client');
const N = +process.argv[2] || 4, HANDS = +process.argv[3] || 150, MODE = process.argv[4] || 'badugi', STRUCT = process.argv[5];
const URL = 'http://localhost:' + process.env.PORT;
(async () => {
  await new Promise(r => setTimeout(r, 200));
  const tokens = Array.from({ length: N }, (_, i) => 'tok' + i + 'x'.repeat(20));
  const isGame = !!E.GAMES[MODE];
  const { id } = await (await fetch(URL + '/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokens[0], game: isGame ? MODE : 'badugi', structure: STRUCT, mode: isGame ? 'fixed' : MODE, sb: 5, bb: 10 }) })).json();
  const g = games.get(id);
  if (MODE === 'rotate') g.settings.rotation = Object.keys(E.GAMES);
  if (STRUCT && !isGame) for (const k in g.settings.structures) g.settings.structures[k] = STRUCT;
  g.settings.chooseTime = 5;
  const stacks = [200, 500, 120, 1000, 300, 80, 400, 60];
  let errors = 0; const seen = new Set();
  const clients = tokens.map((t, i) => {
    const s = io(URL, { forceNew: true });
    s.on('connect', () => { s.emit('join', { gameId: id, token: t }); setTimeout(() => s.emit('requestSeat', { seat: i, name: 'P' + i, amount: stacks[i] }), 50 + i * 20); });
    s.on('state', st => {
      if (i === 0) for (const r of st.requests) s.emit('approve', { id: r.id });
      if (st.choosing && st.choosing.me && !s.chose) {
        s.chose = st.choosing.deadline;
        const ids = Object.keys(E.GAMES); const pick = ids[Math.floor(Math.random() * ids.length)];
        setTimeout(() => s.emit('chooseGame', { game: pick, structure: ['limit', 'pot', 'no', 'potcap', 'nocap'][Math.floor(Math.random() * 5)] }), 3);
      }
      if (!st.choosing) s.chose = null;
      const me = st.mySeat; if (me < 0 || !st.hand) return;
      if (st.hand.phase === 'done' && st.seats[me] && st.seats[me].inHand && !st.hand.revealed.includes(me) && s.shownFor !== st.hand.num && Math.random() < 0.3) { s.shownFor = st.hand.num; s.emit('showHand'); }
      const h = g.hand;
      // leak check: any visible card of another seat must be an up card or a showdown reveal
      st.seats.forEach((x, k) => {
        if (!x || k === me || !x.cards) return;
        const revealed = st.hand.phase === 'done' && st.hand.revealed.includes(k);
        x.cards.forEach((c, j) => { if (c && !x.up[j] && !revealed) { console.error('LEAK seat', k, st.hand.game); errors++; } });
      });
      seen.add(st.hand.game + ':' + st.hand.structure);
      const key = JSON.stringify([st.hand.num, st.hand.phase, st.hand.toAct, st.hand.actions.length, st.hand.actions.at(-1)?.items.length]);
      if (s.lastKey === key) return; s.lastKey = key;
      const L = st.legal;
      if (L) {
        const r = Math.random();
        let type = L.raise && r < 0.3 ? 'raise' : (L.fold && r > 0.85 ? 'fold' : (L.check ? 'check' : 'call'));
        if (L.callLabel === 'Bring in' && type !== 'raise') type = 'call';
        const amount = L.raise ? (Math.random() < 0.15 ? L.maxTo : L.minTo + Math.floor(Math.random() * (L.maxTo - L.minTo + 1))) : undefined;
        setTimeout(() => s.emit('action', { type, amount }), 1);
      } else if (st.hand.phase === 'draw' && st.hand.toAct === me) {
        const n = st.seats[me].cards.length, k = st.hand.drawExact || Math.floor(Math.random() * (n + 1));
        setTimeout(() => s.emit('draw', { indices: Array.from({ length: k }, (_, j) => j) }), 1);
      }
    });
    return s;
  });
  setTimeout(() => clients[0].emit('start'), 400);
  let lastNum = 0, stuckSince = Date.now(), lastSig = '';
  const check = setInterval(() => {
    const h = g.hand;
    if (!h) { g.seats.forEach((s, i) => { if (s && s.stack === 0 && !g.requests.length) clients[i].emit('requestAddon', { amount: 150 }); }); return; }
    const onTable = g.seats.reduce((a, s) => a + (s ? s.stack + (s.pendingAddon || 0) : 0), 0);
    const inPot = h.phase === 'done' ? 0 : h.order.reduce((a, s) => a + h.ps[s].total, 0);
    const out = Object.values(g.ledger).reduce((a, l) => a + l.cashOut, 0);
    const bought = Object.values(g.ledger).reduce((a, l) => a + l.buyIn, 0);
    if (onTable + inPot + out !== bought) { console.error('CHIP MISMATCH', onTable, inPot, out, bought, h.game, h.phase); errors++; }
    if (h.capChips && h.order.some(s => h.ps[s].total > h.capChips)) { console.error('CAP EXCEEDED', h.game, h.capChips); errors++; }
    // card integrity: no duplicate cards in play
    if (h.phase !== 'done') {
      const all = [...h.board, ...h.deck, ...h.muck, ...h.order.flatMap(s => h.ps[s].cards)];
      if (new Set(all).size !== all.length) { console.error('DUPLICATE CARDS', h.game); errors++; clearInterval(check); process.exit(1); }
    }
    g.seats.forEach((s, i) => { if (s && s.stack === 0 && !s.pendingAddon && h.phase === 'done' && !g.requests.length) clients[i].emit('requestAddon', { amount: 150 }); });
    const sig = h.num + h.phase + h.toAct + h.stepIdx + JSON.stringify(h.actions.at(-1));
    if (sig !== lastSig) { lastSig = sig; stuckSince = Date.now(); }
    else if (Date.now() - stuckSince > 8000) { console.error('STUCK', h.game, h.phase, h.toAct, g.choosing, h.bringInPending); errors++; finish(); }
    if (h.num >= HANDS) finish();
  }, 5);
  function finish() {
    clearInterval(check);
    console.log(`${MODE}${STRUCT ? '/' + STRUCT : ''} players=${N} hands=${g.handNum} errors=${errors} variants=${seen.size}`);
    if (process.env.VERBOSE) console.log(g.log.slice(-40).map(l => l.text).join('\n'));
    process.exit(errors ? 1 : 0);
  }
})();
