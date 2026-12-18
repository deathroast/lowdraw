const { io } = require('socket.io-client');
const [id, n] = [process.argv[2], +process.argv[3] || 3];
const names = ['Maya', 'Devon', 'Priya', 'Jonah', 'Lena'];
const picks = ['plo8', 'razz', 'drawmaha27', 'badeucy'];
for (let i = 0; i < n; i++) {
  const s = io('http://localhost:3000', { forceNew: true }), t = 'bot' + i + 'y'.repeat(20);
  s.on('connect', () => { s.emit('join', { gameId: id, token: t }); setTimeout(() => s.emit('requestSeat', { seat: [2, 4, 6, 5][i], name: names[i], amount: 1000 }), 200 * i); });
  s.on('state', st => {
    if (st.choosing && st.choosing.me && s.c !== st.choosing.deadline) { s.c = st.choosing.deadline; setTimeout(() => s.emit('chooseGame', { game: picks[i % 4] }), 1200); }
    const me = st.mySeat; if (me < 0 || !st.hand) return;
    const key = JSON.stringify([st.hand.num, st.hand.phase, st.hand.toAct, st.hand.actions.at(-1)?.items.length]);
    if (s.k === key) return; s.k = key;
    const L = st.legal;
    if (L) setTimeout(() => s.emit('action', L.callLabel === 'Bring in' ? { type: 'call' } : { type: L.check ? (Math.random() < .35 && L.raise ? 'raise' : 'check') : 'call', amount: L.minTo }), 500);
    else if (st.hand.phase === 'draw' && st.hand.toAct === me) setTimeout(() => s.emit('draw', { indices: st.hand.drawExact ? [...Array(st.hand.drawExact).keys()] : [0, 1].slice(0, 1 + (i % 2)) }), 500);
  });
}
