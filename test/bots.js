// Simulates N players over many hands and checks chip conservation.
process.env.PORT = 3999;
const { games } = require('../server');
const { io } = require('socket.io-client');
const N = +process.argv[2] || 4, HANDS = +process.argv[3] || 150, VARIANT = process.argv[4] || 'badugi';
const URL = 'http://localhost:3999';
(async () => {
  await new Promise(r => setTimeout(r, 300));
  const tokens = Array.from({ length: N }, (_, i) => 'tok' + i + 'x'.repeat(20));
  const { id } = await (await fetch(URL + '/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tokens[0], variant: VARIANT, mixed: VARIANT === 'mixed', sb: 5, bb: 10 }) })).json();
  const g = games.get(id);
  const stacks = [200, 500, 120, 1000, 300, 80, 400, 60];
  let errors = 0, lastHand = 0;
  const clients = tokens.map((t, i) => {
    const s = io(URL, { forceNew: true });
    s.on('connect', () => {
      s.emit('join', { gameId: id, token: t });
      setTimeout(() => s.emit('requestSeat', { seat: i, name: 'P' + i, amount: stacks[i] }), 100 + i * 30);
    });
    s.on('state', st => {
      if (i === 0) for (const r of st.requests) s.emit('approve', { id: r.id });
      const me = st.mySeat; if (me < 0 || !st.hand) return;
      // leakage check: I must never see others' cards before showdown
      st.seats.forEach((x, k) => { if (x && k !== me && Array.isArray(x.cards) && st.hand.phase !== 'done') { console.error('LEAK', k); errors++; } });
      const key = st.hand.num + ':' + st.hand.street + ':' + st.hand.phase + ':' + st.hand.toAct + ':' + JSON.stringify(st.seats.map(x => x && x.bet));
      if (s.lastKey === key) return; s.lastKey = key;
      if (st.legal) {
        const r = Math.random(), L = st.legal;
        const type = L.raise && r < 0.3 ? 'raise' : (L.fold && r > 0.85 ? 'fold' : (L.check ? 'check' : 'call'));
        setTimeout(() => s.emit('action', { type }), 2);
      } else if (st.hand.phase === 'draw' && st.hand.toAct === me) {
        const n = st.seats[me].cards.length, k = Math.floor(Math.random() * (n + 1));
        setTimeout(() => s.emit('draw', { indices: Array.from({ length: k }, (_, j) => j) }), 2);
      }
    });
    return s;
  });
  setTimeout(() => clients[0].emit('start'), 800);
  // speed: shorten between-hand delay by monkeypatching setTimeout delays >= 3000
  const total = stacks.slice(0, N).reduce((a, b) => a + b, 0);
  const check = setInterval(() => {
    const h = g.hand;
    if (!h) return;
    const onTable = g.seats.reduce((a, s) => a + (s ? s.stack + (s.pendingAddon || 0) : 0), 0);
    const inPot = h.phase === 'done' ? 0 : h.order.reduce((a, s) => a + h.ps[s].total, 0);
    const out = Object.values(g.ledger).reduce((a, l) => a + l.cashOut, 0);
    const bought = Object.values(g.ledger).reduce((a, l) => a + l.buyIn, 0);
    if (onTable + inPot + out !== bought) { console.error('CHIP MISMATCH', onTable, inPot, out, bought, h.phase); errors++; }
    // rebuy busted players so the game continues
    g.seats.forEach((s, i) => { if (s && s.stack === 0 && !s.pendingAddon && (h.phase === 'done')) clients[i].emit('requestAddon', { amount: 100 }); });
    if (h.num !== lastHand) lastHand = h.num;
    if (h.num >= HANDS) {
      clearInterval(check);
      const shows = g.log.filter(l => / shows /.test(l.text)).length;
      const side = g.log.filter(l => /side pot/.test(l.text)).length;
      console.log(`hands=${h.num} showdowns=${shows} sidepot-lines=${side} errors=${errors} bought=${bought}`);
      console.log(g.log.slice(-25).map(l => l.text).join('\n'));
      process.exit(errors ? 1 : 0);
    }
  }, 5);
})();
