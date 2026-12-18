(() => {
  const $ = s => document.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  let token = store.get('ld_token');
  if (!token) { token = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join(''); store.set('ld_token', token); }

  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const RANK = r => (r === 'T' ? '10' : r);
  const cardHTML = (c, cls = '') => c ? `<div class="card ${c[1] === 's' ? 's4' : c[1]} ${cls}"><span class="r">${RANK(c[0])}</span><span class="s">${SUIT[c[1]]}</span></div>` : `<div class="card back ${cls}"></div>`;

  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 2500); }

  // deck colors
  const deckStyle = store.get('ld_deck', 'four');
  document.body.classList.toggle('two-color', deckStyle === 'two');
  document.body.classList.toggle('four-fill', deckStyle === 'fill');

  // ---------- routing ----------
  const m = location.pathname.match(/^\/g\/([A-Za-z0-9]+)/);
  if (!m) return home();
  game(m[1]);

  function home() {
    $('#home').classList.remove('hidden');
    $('#createForm').addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const variant = f.get('variant');
      const r = await fetch('/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, variant: variant === 'mixed' ? 'badugi' : variant, mixed: variant === 'mixed', sb: f.get('sb'), bb: f.get('bb') }) });
      const j = await r.json();
      if (j.id) location.href = '/g/' + j.id;
    });
  }

  function game(id) {
    $('#game').classList.remove('hidden');
    const socket = io();
    let S = null, offset = 0, panel = null, selected = new Set(), selKey = '', checkFold = false, lastHandNum = -1;
    let chatSeen = 0, lastTurnKey = '';

    socket.on('connect', () => socket.emit('join', { gameId: id, token }));
    socket.on('nogame', () => { document.body.innerHTML = '<div style="padding:60px;text-align:center"><h2>This table no longer exists.</h2><p>Games are cleared after a day of inactivity or a server restart.</p><a class="btn primary" href="/">Create a new game</a></div>'; });
    socket.on('toast', toast);
    socket.on('state', st => { S = st; offset = st.now - Date.now(); render(); });

    const emit = (ev, data) => socket.emit(ev, data || {});

    $('#copyLink').onclick = () => {
      const url = location.origin + '/g/' + id;
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => toast('Invite link copied'), () => prompt('Copy this link:', url));
    };
    document.querySelectorAll('[data-panel]').forEach(b => b.onclick = () => { panel = panel === b.dataset.panel ? null : b.dataset.panel; render(); });
    $('#closePanel').onclick = () => { panel = null; render(); };
    $('#chatForm').onsubmit = e => { e.preventDefault(); const v = $('#chatInput').value.trim(); if (v) emit('chat', { text: v }); $('#chatInput').value = ''; };

    // keyboard shortcuts
    document.addEventListener('keydown', e => {
      if (!S || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
      const L = S.legal;
      if (L) {
        if (e.key === 'f' && L.fold) emit('action', { type: 'fold' });
        if (e.key === 'c') emit('action', { type: L.check ? 'check' : 'call' });
        if (e.key === 'r' && L.raise) emit('action', { type: 'raise' });
      } else if (isMyDraw() && e.key === 'Enter') sendDraw();
    });

    const isMyDraw = () => S && S.hand && S.hand.phase === 'draw' && S.hand.toAct === S.mySeat;
    function sendDraw() { emit('draw', { indices: [...selected] }); selected = new Set(); }

    let audioCtx = null;
    function ding() {
      try {
        audioCtx = audioCtx || new AudioContext();
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.frequency.value = 880; g.gain.setValueAtTime(.08, audioCtx.currentTime); g.gain.exponentialRampToValueAtTime(.0001, audioCtx.currentTime + .25);
        o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + .25);
      } catch {}
    }

    // seat positions around the oval, index 0 = bottom center
    function seatPos(k) {
      const a = Math.PI / 2 + (k * 2 * Math.PI) / 8;
      return { x: 50 + 47 * Math.cos(a), y: 50 + 47 * Math.sin(a) };
    }

    function render() {
      if (!S) return;
      const h = S.hand, me = S.mySeat;
      const rot = me >= 0 ? me : 0;
      const st = S.settings;
      document.title = (h && h.toAct === me && me >= 0 ? '● Your turn — ' : '') + 'LowDraw';
      $('#gameTitle').textContent = `${st.mixed ? 'Mixed Badugi / 2-7 TD' : S.variants[st.variant]} · ${st.sb}/${st.bb} limit${S.hostName ? ` · host: ${S.hostName}` : ''}`;
      $('#hostBtn').classList.toggle('hidden', !S.isHost);
      const nReq = S.isHost ? S.requests.length : 0;
      $('#reqBadge').textContent = nReq; $('#reqBadge').classList.toggle('hidden', !nReq);
      if (panel === 'chat') chatSeen = S.chat.length;
      const unread = S.chat.length - chatSeen;
      $('#chatBadge').textContent = unread; $('#chatBadge').classList.toggle('hidden', unread <= 0);

      if (h && h.num !== lastHandNum) { lastHandNum = h.num; checkFold = false; }
      const turnKey = h ? `${h.num}-${h.street}-${h.phase}-${h.toAct}` : '';
      if (h && h.toAct === me && me >= 0 && turnKey !== lastTurnKey) ding();
      lastTurnKey = turnKey;

      // auto check/fold
      if (checkFold && S.legal) { emit('action', { type: S.legal.check ? 'check' : 'fold' }); checkFold = false; }

      // center
      if (h) {
        const phaseName = h.phase === 'done' ? `Hand #${h.num} · ${h.variantName}`
          : h.phase === 'draw' ? `${h.variantName} · Draw ${h.drawRound + 1} of 3`
          : `${h.variantName} · ${['Pre-draw', 'After 1st draw', 'After 2nd draw', 'After 3rd draw'][h.street]} betting`;
        $('#phase').textContent = phaseName;
        $('#pot').textContent = `Pot ${h.totalPot}`;
      } else { $('#phase').textContent = st.mixed ? 'Mixed Badugi / 2-7' : S.variants[st.variant]; $('#pot').textContent = ''; }
      let msg = '';
      const seatedCount = S.seats.filter(Boolean).length;
      if (!S.running) msg = S.isHost ? (seatedCount < 2 ? 'Take a seat and invite friends — you need two players' : 'Press Start game when everyone is seated') : 'Waiting for the host to start';
      else if (S.paused && (!h || h.phase === 'done')) msg = 'Game paused by host';
      else if (!h) msg = 'Waiting for at least two players with chips';
      else if (h.phase === 'done' && h.results) {
        const w = h.results.winners.map(s => `${S.seats[s] ? S.seats[s].name : 'Seat ' + (s + 1)}${h.results.names[s] ? ` — ${h.results.names[s]}` : ''}`);
        msg = 'Winner: ' + w.join(', ');
      }
      $('#centerMsg').textContent = msg;

      // seats
      let html = '';
      for (let i = 0; i < 8; i++) {
        const k = (i - rot + 8) % 8, p = seatPos(k), s = S.seats[i];
        if (!s) {
          const pending = S.requests.some(r => r.type === 'seat' && r.seat === i && !S.isHost);
          html += `<div class="seat" style="left:${p.x}%;top:${p.y}%"><div class="empty-seat">${me < 0 && !S.requests.some(r => r.type === 'seat' && !S.isHost) ? `<button data-sit="${i}">Sit</button>` : pending ? 'Requested…' : ''}</div></div>`;
          continue;
        }
        const turn = h && h.phase !== 'done' && h.toAct === i;
        const winner = h && h.phase === 'done' && h.results && h.results.winners.includes(i);
        let cards = '';
        if (s.inHand && !s.me) {
          if (Array.isArray(s.cards)) cards = s.cards.map(c => cardHTML(c)).join('');
          else if (s.cards) cards = Array(s.cards).fill(0).map(() => cardHTML(null)).join('');
        }
        const draws = s.draws && s.draws.length ? `Drew ${s.draws.map(d => d || 'pat').join(' · ')}` : (s.sittingOut ? 'Sitting out' : (!s.connected ? 'Away' : ''));
        let timer = '';
        if (turn && h.deadline) timer = `<div class="timer"><div data-deadline="${h.deadline}"></div></div>`;
        const shown = h && h.phase === 'done' && h.results && h.results.names[i] && Array.isArray(s.cards) ? `<div class="handname">${esc(h.results.names[i])}</div>` : '';
        html += `<div class="seat ${turn ? 'turn' : ''} ${winner ? 'winner' : ''} ${s.folded ? 'folded' : ''} ${!s.connected || s.sittingOut ? 'away' : ''}" style="left:${p.x}%;top:${p.y}%">
          <div class="cards">${cards}</div>
          <div class="plate"><div class="nm">${esc(s.name)}${s.host ? '<span class="host-tag">HOST</span>' : ''}</div>
          <div class="stk">${s.stack}${s.pendingAddon ? ` <span style="color:var(--muted);font-size:11px">+${s.pendingAddon}</span>` : ''}</div>
          <div class="sub">${esc(draws)}</div>${timer}</div>
          <div class="last">${esc(/^(Draws|Stands)/.test(s.last || '') ? '' : s.last || '')}</div>${shown}</div>`;
        // bet chip and dealer button toward center
        if (s.bet > 0) { const q = { x: 50 + (p.x - 50) * 0.58, y: 50 + (p.y - 50) * 0.5 }; html += `<div class="chip" style="left:${q.x}%;top:${q.y}%">${s.bet}</div>`; }
        if (h && h.button === i) { const q = { x: 50 + (p.x - 50) * 0.72 + 6, y: 50 + (p.y - 50) * 0.66 }; html += `<div class="dealer" style="left:${q.x}%;top:${q.y}%">D</div>`; }
      }
      $('#seats').innerHTML = html;
      document.querySelectorAll('[data-sit]').forEach(b => b.onclick = () => sitModal(+b.dataset.sit));

      renderMine();
      renderControls();
      renderPanel();
    }

    function renderMine() {
      const h = S.hand, me = S.mySeat, s = me >= 0 ? S.seats[me] : null;
      const el = $('#myCards');
      if (!s || !s.inHand || !Array.isArray(s.cards)) { el.innerHTML = ''; el.className = 'mycards'; $('#myHandName').textContent = s && !s.inHand && S.running && h && h.phase !== 'done' ? 'Waiting for next hand' : ''; return; }
      const key = `${h.num}-${h.drawRound}-${s.cards.join('')}`;
      if (key !== selKey) { selected = new Set(); selKey = key; }
      const picking = isMyDraw();
      el.className = 'mycards' + (picking ? ' pick' : '');
      el.innerHTML = s.cards.map((c, i) => cardHTML(c, `${selected.has(i) ? 'sel' : ''} ${s.justDrew.includes(c) && h.phase !== 'draw' ? 'new' : ''} ${s.folded ? 'dim' : ''}`).replace('<div class="card', `<div data-i="${i}" class="card`)).join('');
      if (picking) el.querySelectorAll('[data-i]').forEach(c => c.onclick = () => { const i = +c.dataset.i; selected.has(i) ? selected.delete(i) : selected.add(i); renderMine(); renderControls(); });
      $('#myHandName').textContent = s.folded ? 'Folded' : (S.myHandName || '');
    }

    function renderControls() {
      const c = $('#controls'), h = S.hand, me = S.mySeat, s = me >= 0 ? S.seats[me] : null, L = S.legal;
      let html = '';
      if (S.isHost && !S.running) html += `<button class="btn primary act" id="startBtn">Start game</button>`;
      if (L) {
        html += `<div class="btns">
          ${L.fold ? `<button class="btn act fold" data-a="fold">Fold</button>` : ''}
          ${L.check ? `<button class="btn act call" data-a="check">Check</button>` : `<button class="btn act call" data-a="call">Call ${L.call}${L.allInCall ? ' (all in)' : ''}</button>`}
          ${L.raise ? `<button class="btn act raise" data-a="raise">${L.raiseLabel} ${L.raiseTo}${L.allInRaise ? ' (all in)' : ''}</button>` : ''}
        </div><div class="info">Shortcuts: F fold · C check/call · R ${L.raiseLabel.toLowerCase()}</div>`;
      } else if (isMyDraw()) {
        const n = selected.size;
        html += `<div class="info">Click the cards you want to throw away</div><div class="btns">
          <button class="btn act ${n ? 'raise' : 'call'}" id="drawBtn">${n ? `Discard ${n}` : 'Stand pat'}</button></div>`;
      } else if (s && s.inHand && !s.folded && h && h.phase === 'bet') {
        html += `<div class="pre"><label><input type="checkbox" id="cfBox" ${checkFold ? 'checked' : ''}> Check / fold</label></div>`;
        html += `<div class="info">Waiting for ${esc(S.seats[h.toAct] ? S.seats[h.toAct].name : '…')}</div>`;
      } else if (h && h.phase === 'draw' && S.seats[h.toAct]) {
        html += `<div class="info">${esc(S.seats[h.toAct].name)} is drawing…</div>`;
      } else if (me < 0) {
        html += `<div class="info">${S.requests.some(r => r.type === 'seat') && !S.isHost ? 'Seat requested. Waiting for the host to approve. <button class="btn small" id="cancelReq">Cancel</button>' : 'You are watching. Pick an empty seat to join.'}</div>`;
      }
      c.innerHTML = html;
      c.querySelectorAll('[data-a]').forEach(b => b.onclick = () => emit('action', { type: b.dataset.a }));
      if ($('#drawBtn')) $('#drawBtn').onclick = sendDraw;
      if ($('#startBtn')) $('#startBtn').onclick = () => emit('start');
      if ($('#cfBox')) $('#cfBox').onchange = e => { checkFold = e.target.checked; };
      if ($('#cancelReq')) $('#cancelReq').onclick = () => { const r = S.requests.find(r => r.type === 'seat'); if (r) emit('cancelRequest', { id: r.id }); };
    }

    function renderPanel() {
      const P = $('#panel');
      P.classList.toggle('hidden', !panel);
      $('#chatForm').classList.toggle('hidden', panel !== 'chat');
      if (!panel) return;
      const body = $('#panelBody');
      const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
      // don't clobber a form the user is typing in
      if (body.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName) && body.dataset.panel === panel) return;
      body.dataset.panel = panel;
      let html = '';
      if (panel === 'log') {
        $('#panelTitle').textContent = 'Hand log';
        html = S.log.map(l => `<div class="log-line ${l.text.startsWith('—') ? 'hand' : ''}">${esc(l.text)}</div>`).join('') || '<div class="log-line">Nothing yet.</div>';
      } else if (panel === 'chat') {
        $('#panelTitle').textContent = 'Chat';
        html = S.chat.map(m => `<div class="chat-line"><b>${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('') || '<div class="log-line">No messages yet.</div>';
      } else if (panel === 'ledger') {
        $('#panelTitle').textContent = 'Ledger';
        html = `<table class="ledger"><tr><th>Player</th><th>Buy-in</th><th>Out</th><th>Stack</th><th>Net</th></tr>${S.ledger.map(l => `<tr><td>${esc(l.name)}${l.seated ? '' : ' <span style="color:var(--muted)">(left)</span>'}</td><td>${l.buyIn}</td><td>${l.cashOut}</td><td>${l.stack}</td><td class="${l.net > 0 ? 'pos' : l.net < 0 ? 'neg' : ''}">${l.net > 0 ? '+' : ''}${l.net}</td></tr>`).join('')}</table>`;
        if (!S.ledger.length) html = '<div class="log-line">No buy-ins yet.</div>';
      } else if (panel === 'options') {
        $('#panelTitle').textContent = 'Options';
        const s = S.mySeat >= 0 ? S.seats[S.mySeat] : null;
        const deck = store.get('ld_deck', 'four');
        html = `<h4>Deck</h4>
          <label class="check"><input type="radio" name="deck" value="four" ${deck === 'four' ? 'checked' : ''}> Four-color suits</label>
          <label class="check"><input type="radio" name="deck" value="fill" ${deck === 'fill' ? 'checked' : ''}> Four-color filled cards</label>
          <label class="check"><input type="radio" name="deck" value="two" ${deck === 'two' ? 'checked' : ''}> Classic two-color</label>`;
        if (s) {
          html += `<h4>My seat</h4>
          <label class="check"><input type="checkbox" id="sitOutBox" ${s.sittingOut ? 'checked' : ''}> Sit out next hands</label>
          <div class="prow" style="margin-top:10px"><span class="pn">Add chips</span><input type="number" id="addAmt" min="1" placeholder="amount"><button class="btn small" id="addBtn">Request</button></div>
          <button class="btn danger small" id="leaveBtn" style="margin-top:10px">Stand up and leave seat</button>`;
        }
        html += `<h4>Rules at this table</h4><div class="log-line">${S.settings.mixed ? 'Badugi and 2-7 Triple Draw alternate each orbit of the button.' : esc(S.variants[S.settings.variant]) + '.'} Fixed limit ${S.settings.sb}/${S.settings.bb}: bets of ${S.settings.bb} before and after the first draw, ${S.settings.bb * 2} after the second and third. Four-bet cap, uncapped heads-up. Badugi: four cards, best hand has four different suits and ranks, aces low. 2-7: five cards, lowest hand wins, aces high, straights and flushes count against you.</div>`;
      } else if (panel === 'host') {
        $('#panelTitle').textContent = 'Host controls';
        const st = S.settings;
        html = `<h4>Seat and chip requests</h4>` + (S.requests.length ? S.requests.map(r => `<div class="req"><div><b>${esc(r.name)}</b><br><span style="color:var(--muted)">${r.type === 'seat' ? `Seat ${r.seat + 1}, buy-in ${r.amount}` : `Add-on ${r.amount}`}</span></div><div><button class="btn primary small" data-approve="${esc(r.id)}">Approve</button> <button class="btn small" data-deny="${esc(r.id)}">Deny</button></div></div>`).join('') : '<div class="log-line">No pending requests.</div>');
        html += `<h4>Game</h4>
          ${!S.running ? '<button class="btn primary small" id="hStart">Start game</button>' : `<button class="btn small" id="hPause">${S.paused ? 'Resume' : 'Pause after this hand'}</button>`}
          <h4>Settings (apply from next hand)</h4>
          <label>Game <select id="sVariant">${Object.entries(S.variants).map(([k, v]) => `<option value="${k}" ${st.variant === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
          <label class="check"><input type="checkbox" id="sMixed" ${st.mixed ? 'checked' : ''}> Rotate Badugi / 2-7 every orbit</label>
          <div class="row" style="margin-top:10px"><label>Small blind <input type="number" id="sSb" value="${st.sb}" min="1"></label><label>Big blind <input type="number" id="sBb" value="${st.bb}" min="1"></label></div>
          <label>Turn timer, seconds (0 = off) <input type="number" id="sTimer" value="${st.turnTime}" min="0" max="600"></label>
          <button class="btn primary small" id="sSave">Save settings</button>
          <h4>Players</h4>` +
          (S.seats.map((s, i) => s ? `<div class="prow"><span class="pn">${i + 1}. ${esc(s.name)}</span><input type="number" min="0" data-stackin="${i}" value="${s.stack}"><button class="btn small" data-setstack="${i}">Set</button><button class="btn small" data-kick="${i}">Remove</button></div>` : '').join('') || '<div class="log-line">Nobody seated.</div>');
      }
      body.innerHTML = html;
      if (panel === 'log' || panel === 'chat') { if (atBottom || !renderPanel.scrolled) body.scrollTop = body.scrollHeight; renderPanel.scrolled = true; }

      body.querySelectorAll('input[name=deck]').forEach(r => r.onchange = () => { store.set('ld_deck', r.value); document.body.classList.toggle('two-color', r.value === 'two'); document.body.classList.toggle('four-fill', r.value === 'fill'); });
      const q = s => body.querySelector(s);
      if (q('#sitOutBox')) q('#sitOutBox').onchange = e => emit('sitOut', { value: e.target.checked });
      if (q('#addBtn')) q('#addBtn').onclick = () => { const v = +q('#addAmt').value; if (v > 0) { emit('requestAddon', { amount: v }); toast(S.isHost ? 'Chips added' : 'Requested; waiting for the host'); } };
      if (q('#leaveBtn')) q('#leaveBtn').onclick = () => { if (confirm('Leave your seat? If you are in a hand, you will fold.')) emit('leave'); };
      if (q('#hStart')) q('#hStart').onclick = () => emit('start');
      if (q('#hPause')) q('#hPause').onclick = () => emit('pause', { value: !S.paused });
      if (q('#sSave')) q('#sSave').onclick = () => { emit('settings', { variant: q('#sVariant').value, mixed: q('#sMixed').checked, sb: q('#sSb').value, bb: q('#sBb').value, turnTime: q('#sTimer').value }); toast('Saved; applies from the next hand'); };
      body.querySelectorAll('[data-approve]').forEach(b => b.onclick = () => emit('approve', { id: b.dataset.approve }));
      body.querySelectorAll('[data-deny]').forEach(b => b.onclick = () => emit('deny', { id: b.dataset.deny }));
      body.querySelectorAll('[data-setstack]').forEach(b => b.onclick = () => emit('setStack', { seat: +b.dataset.setstack, amount: body.querySelector(`[data-stackin="${b.dataset.setstack}"]`).value }));
      body.querySelectorAll('[data-kick]').forEach(b => b.onclick = () => { if (confirm('Remove this player? Their stack is cashed out to the ledger.')) emit('kick', { seat: +b.dataset.kick }); });
    }

    function sitModal(seat) {
      const card = $('#modalCard');
      const lastName = store.get('ld_name', '');
      card.innerHTML = `<h3>Sit in seat ${seat + 1}</h3><form id="sitForm">
        <label>Your name <input name="name" maxlength="20" required value="${esc(lastName)}"></label>
        <label>Buy-in <input name="amount" type="number" min="1" required value="${S.settings.bb * 50}"></label>
        <p class="hint">${S.isHost ? 'You are the host, so this is approved right away.' : 'The host will approve your seat.'}</p>
        <div class="row"><button type="button" class="btn" id="sitCancel">Cancel</button><button class="btn primary">${S.isHost ? 'Sit down' : 'Request seat'}</button></div></form>`;
      $('#modal').classList.remove('hidden');
      card.querySelector('input').focus();
      $('#sitCancel').onclick = () => $('#modal').classList.add('hidden');
      $('#sitForm').onsubmit = e => {
        e.preventDefault();
        const f = new FormData(e.target);
        store.set('ld_name', f.get('name'));
        emit('requestSeat', { seat, name: f.get('name'), amount: f.get('amount') });
        $('#modal').classList.add('hidden');
      };
    }

    // timer bars
    (function tick() {
      document.querySelectorAll('[data-deadline]').forEach(el => {
        const left = +el.dataset.deadline - (Date.now() + offset);
        const total = (S && S.settings.turnTime * 1000) || 1;
        el.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
      });
      requestAnimationFrame(tick);
    })();
  }
})();
