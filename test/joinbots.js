const { io } = require('socket.io-client');
const [id, n] = [process.argv[2], +process.argv[3] || 3];
const names = ['Maya', 'Devon', 'Priya', 'Jonah', 'Lena'];
for (let i = 0; i < n; i++) {
  const s = io('http://localhost:3000', { forceNew: true }), t = 'bot' + i + 'y'.repeat(20);
  s.on('connect', () => { s.emit('join', { gameId: id, token: t }); setTimeout(() => s.emit('requestSeat', { seat: [2, 4, 6, 5][i], name: names[i], amount: 1000 }), 200 * i); });
  s.on('state', st => {
    const me = st.mySeat; if (me < 0 || !st.hand) return;
    const key = JSON.stringify([st.hand.num, st.hand.street, st.hand.phase, st.hand.toAct, st.seats.map(x => x && x.bet)]);
    if (s.k === key) return; s.k = key;
    if (st.legal) setTimeout(() => s.emit('action', { type: st.legal.check ? (Math.random() < .3 && st.legal.raise ? 'raise' : 'check') : 'call' }), 600);
    else if (st.hand.phase === 'draw' && st.hand.toAct === me) setTimeout(() => s.emit('draw', { indices: [0, 1].slice(0, 1 + (i % 2)) }), 600);
  });
}
