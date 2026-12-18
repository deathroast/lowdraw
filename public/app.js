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
  const STRUCT_SHORT = { limit: 'Limit', pot: 'PL', no: 'NL', potcap: 'PL Cap', nocap: 'NL Cap' };
  const structLabel = (names, k, cap) => (k.endsWith('cap') ? `${names[k.replace('cap', '')]} (${cap} BB cap)` : names[k]);
  const cardHTML = (c, cls = '', attrs = '') => c
    ? `<div class="card ${c[1] === 's' ? 's4' : c[1]} ${cls}" ${attrs}><span class="r">${RANK(c[0])}</span><span class="s">${SUIT[c[1]]}</span></div>`
    : `<div class="card back ${cls}" ${attrs}></div>`;
  // value is "game" or, for 10-game presets, "game:structure"
  function groupedOptions(games, selected, structures, tenGame) {
    const ten = tenGame ? `<optgroup label="10-Game mix">${tenGame.map(t => `<option value="${t.game}:${t.structure}" ${selected === `${t.game}:${t.structure}` ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>` : '';
    const groups = {};
    for (const [k, v] of Object.entries(games)) (groups[v.group] = groups[v.group] || []).push([k, v]);
    const variants = Object.entries(groups).map(([gname, list]) => `<optgroup label="${esc(gname)}">${list.map(([k, v]) =>
      `<option value="${k}" ${k === selected ? 'selected' : ''}>${esc(v.name)}${structures ? ` (${STRUCT_SHORT[structures[k]]})` : ''}</option>`).join('')}</optgroup>`).join('');
    return ten + variants;
  }

  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 2500); }

  const deckStyle = store.get('ld_deck', 'four');
  document.body.classList.toggle('two-color', deckStyle === 'two');
  document.body.classList.toggle('four-fill', deckStyle === 'fill');

  const m = location.pathname.match(/^\/g\/([A-Za-z0-9]+)/);
  if (!m) return home();
  game(m[1]);

  async function home() {
    $('#home').classList.remove('hidden');
    const { games, structNames, tenGame } = await (await fetch('/api/games')).json();
    $('#cGame').innerHTML = groupedOptions(games, 'badugi', null, tenGame);
    const setStruct = () => {
      const [gid, preset] = $('#cGame').value.split(':');
      const def = preset || games[gid].def;
      $('#cStruct').innerHTML = Object.keys(structNames).map(k => `<option value="${k}" ${k === def ? 'selected' : ''}>${structLabel(structNames, k, 40)}</option>`).join('');
    };
    const desc = document.createElement('p'); desc.className = 'hint'; $('#cGame').closest('label').after(desc);
    const sync = () => { setStruct(); desc.textContent = games[$('#cGame').value.split(':')[0]].desc || ''; };
    $('#cGame').onchange = sync; sync();
    $('#createForm').addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const r = await fetch('/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, game: f.get('game').split(':')[0], structure: f.get('structure'), mode: f.get('mode'), sb: f.get('sb'), bb: f.get('bb') }) });
      const j = await r.json();
      if (j.id) location.href = '/g/' + j.id;
    });
  }

  function game(id) {
    $('#game').classList.remove('hidden');
    const socket = io();
    let S = null, offset = 0, panel = null, selected = new Set(), selKey = '', checkFold = false, lastHandNum = -1;
    let pickerOpen = false, pickerFor = null;
    let chatSeen = 0, lastTurnKey = '', raiseAmt = null, raiseKey = '', chooseSel = null, choosingShown = null;

    socket.on('connect', () => socket.emit('join', { gameId: id, token }));
    socket.on('nogame', () => { document.body.innerHTML = '<div style="padding:60px;text-align:center"><h2>This table no longer exists.</h2><p>Games are cleared after a day of inactivity or a server restart.</p><a class="btn primary" href="/">Create a new game</a></div>'; });
    socket.on('toast', toast);
    socket.on('state', st => { S = st; offset = st.now - Date.now(); render(); });
    const emit = (ev, data) => socket.emit(ev, data || {});
    // chips vs big blinds display (per viewer)
    let bbMode = store.get('ld_bb', '0') === '1';
    const bbUnit = () => (S && S.hand ? S.hand.bb : S ? S.settings.bb : 1) || 1;
    const fmt = n => { if (!bbMode) return String(n); const x = Math.round((n / bbUnit()) * 100) / 100; return `${x} BB`; };
    const fmtSigned = n => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
    // server text marks chip amounts as \u0001<n>\u0002
    const tx = str => esc(str).replace(/\u0001(\d+)\u0002/g, (_, n) => fmt(+n));
    const toChips = v => (bbMode ? Math.round(Number(v) * bbUnit()) : Math.round(Number(v)));
    const toShown = n => (bbMode ? Math.round((n / bbUnit()) * 100) / 100 : n);
    const syncBbBtn = () => { $('#bbToggle').textContent = bbMode ? 'Show chips' : 'Show BB'; };
    $('#bbToggle').onclick = () => { bbMode = !bbMode; store.set('ld_bb', bbMode ? '1' : '0'); syncBbBtn(); render(); };
    syncBbBtn();

    $('#copyLink').onclick = () => {
      const url = location.origin + '/g/' + id;
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => toast('Invite link copied'), () => prompt('Copy this link:', url));
    };
    document.querySelectorAll('[data-panel]').forEach(b => b.onclick = () => { panel = panel === b.dataset.panel ? null : b.dataset.panel; render(); });
    $('#closePanel').onclick = () => { panel = null; render(); };
    $('#chatForm').onsubmit = e => { e.preventDefault(); const v = $('#chatInput').value.trim(); if (v) emit('chat', { text: v }); $('#chatInput').value = ''; };

    document.addEventListener('keydown', e => {
      if (!S || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
      const L = S.legal;
      if (L) {
        if (e.key === 'f' && L.fold) emit('action', { type: 'fold' });
        if (e.key === 'c') emit('action', { type: L.check ? 'check' : 'call' });
        if (e.key === 'r' && L.raise) sendRaise();
      } else if (isMyDraw() && e.key === 'Enter' && (!S.hand.drawExact || selected.size === S.hand.drawExact)) sendDraw();
    });

    const isMyDraw = () => S && S.hand && S.hand.phase === 'draw' && S.hand.toAct === S.mySeat;
    function sendDraw() { emit('draw', { indices: [...selected] }); selected = new Set(); }
    function sendRaise() { const L = S.legal; emit('action', { type: 'raise', amount: L.structure === 'limit' ? L.minTo : clampRaise(raiseAmt) }); }
    const clampRaise = v => { const L = S.legal; v = Math.round(Number(v) || L.minTo); return Math.max(L.minTo, Math.min(L.maxTo, v)); };

    let audioCtx = null;
    function ding() {
      try {
        audioCtx = audioCtx || new AudioContext();
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.frequency.value = 880; g.gain.setValueAtTime(.08, audioCtx.currentTime); g.gain.exponentialRampToValueAtTime(.0001, audioCtx.currentTime + .25);
        o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + .25);
      } catch {}
    }
    function seatPos(k) {
      const a = Math.PI / 2 + (k * 2 * Math.PI) / 8;
      return { x: 50 + 47 * Math.cos(a), y: 50 + 47 * Math.sin(a) };
    }
    const sname = i => (S.seats[i] ? S.seats[i].name : `Seat ${i + 1}`);
    function modeText(st) {
      if (st.mode === 'rotate') return `Rotation (${st.rotation.length} games)`;
      if (st.mode === 'loser') return "Loser's choice";
      const sk = st.structures[st.game];
      return `${sk.endsWith('cap') ? `${STRUCT_SHORT[sk.replace('cap', '')]} ${st.capBB}BB cap` : STRUCT_SHORT[sk]} ${S.games[st.game].name}`;
    }

    function render() {
      if (!S) return;
      const h = S.hand, me = S.mySeat;
      const rot = me >= 0 ? me : 0;
      const st = S.settings;
      document.title = (h && h.toAct === me && me >= 0 && h.phase !== 'done' ? '● Your turn — ' : S.choosing && S.choosing.me ? '● Pick a game — ' : '') + 'LowDraw';
      const active = h && h.phase !== 'done';
      $('#gameTitle').textContent = `${active ? h.label : modeText(st)} · ${st.sb}/${st.bb}${active && st.mode !== 'fixed' ? ` · ${modeText(st)}` : ''}${S.hostName ? ` · host: ${S.hostName}` : ''}`;
      $('#hostBtn').classList.toggle('hidden', !S.isHost);
      const nReq = S.isHost ? S.requests.length : 0;
      $('#reqBadge').textContent = nReq; $('#reqBadge').classList.toggle('hidden', !nReq);
      if (panel === 'chat') chatSeen = S.chat.length;
      const unread = S.chat.length - chatSeen;
      $('#chatBadge').textContent = unread; $('#chatBadge').classList.toggle('hidden', unread <= 0);

      if (h && h.num !== lastHandNum) { lastHandNum = h.num; checkFold = false; }
      const turnKey = h ? `${h.num}-${h.betRound}-${h.phase}-${h.toAct}` : '';
      if (h && h.toAct === me && me >= 0 && h.phase !== 'done' && turnKey !== lastTurnKey) ding();
      lastTurnKey = turnKey;
      if (checkFold && S.legal && S.legal.callLabel !== 'Bring in') { emit('action', { type: S.legal.check ? 'check' : 'fold' }); checkFold = false; }

      // center
      if (h) {
        $('#phase').textContent = h.phase === 'done' ? `Hand #${h.num} · ${h.label}` : `${h.label} · ${h.roundName}`;
        $('#pot').textContent = `Pot ${fmt(h.totalPot)}`;
        const row = b => `<div class="board-row">${b.map(c => cardHTML(c)).join('')}</div>`;
        $('#board').innerHTML = (h.board && h.board.length ? row(h.board) : '') + (h.board2 && h.board2.length ? row(h.board2) : '');
      } else { $('#phase').textContent = modeText(st); $('#pot').textContent = ''; $('#board').innerHTML = ''; }
      let msg = '';
      const seatedCount = S.seats.filter(Boolean).length;
      if (S.choosing) {
        const left = Math.max(0, Math.ceil((S.choosing.deadline - (Date.now() + offset)) / 1000));
        msg = S.choosing.me ? `You lost the most: press Pick next game (${left}s)` : `${S.choosing.name} lost the most and is picking the next game (${left}s)…`;
      } else if (!S.running) msg = S.isHost ? (seatedCount < 2 ? 'Take a seat and invite friends — you need two players' : 'Press Start game when everyone is seated') : 'Waiting for the host to start';
      else if (S.paused && (!h || h.phase === 'done')) msg = 'Game paused by host';
      else if (!h) msg = 'Waiting for at least two players with chips';
      else if (h.phase === 'done' && h.results) {
        const w = h.results.winners.map(s => `${sname(s)} +${fmt(h.results.won[s])}`);
        msg = 'Winner: ' + w.join(', ');
      }
      $('#centerMsg').textContent = msg;
      renderHistory();

      // seats
      let html = '';
      const isStud = h && h.stud;
      for (let i = 0; i < 8; i++) {
        const k = (i - rot + 8) % 8, p = seatPos(k), s = S.seats[i];
        if (!s) {
          const myReq = S.requests.find(r => r.type === 'seat' && !S.isHost);
          html += `<div class="seat" style="left:${p.x}%;top:${p.y}%"><div class="empty-seat">${me < 0 && !myReq ? `<button data-sit="${i}">Sit</button>` : myReq && myReq.seat === i ? 'Requested…' : ''}</div></div>`;
          continue;
        }
        const turn = h && h.phase !== 'done' && h.toAct === i;
        const winner = h && h.phase === 'done' && h.results && h.results.winners.includes(i);
        let cards = '';
        if (s.inHand && s.cards && !s.me) {
          cards = s.cards.map((c, j) => cardHTML(c, isStud && !s.up[j] && c ? 'down-stud' : '')).join('');
        }
        const sub = s.draws && s.draws.length ? `Drew ${s.draws.map(d => d || 'pat').join(' · ')}` : (s.sittingOut ? 'Sitting out' : (!s.connected ? 'Away' : (s.allIn && h && h.phase !== 'done' ? (s.capped ? 'Capped' : 'All in') : '')));
        const timer = turn && h.deadline ? `<div class="timer"><div data-deadline="${h.deadline}"></div></div>` : '';
        const showName = h && h.phase === 'done' ? ((h.results && h.results.names[i]) || h.shownNames[i]) : null;
        const shown = showName ? `<div class="handname">${esc(showName)}</div>` : '';
        const many = s.cards && s.cards.length > 4;
        html += `<div class="seat ${turn ? 'turn' : ''} ${winner ? 'winner' : ''} ${s.folded ? 'folded' : ''} ${!s.connected || s.sittingOut ? 'away' : ''}" style="left:${p.x}%;top:${p.y}%">
          <div class="cards ${many ? 'many' : ''}">${cards}</div>
          <div class="plate"><div class="nm">${esc(s.name)}${s.host ? '<span class="host-tag">HOST</span>' : ''}</div>
          <div class="stk">${fmt(s.stack)}${s.pendingAddon ? ` <span style="color:var(--muted);font-size:11px">+${fmt(s.pendingAddon)}</span>` : ''}</div>
          <div class="sub">${esc(sub)}</div>${timer}</div>
          <div class="last">${tx(/^(Draws|Stands)/.test(s.last || '') ? '' : s.last || '')}</div>${shown}</div>`;
        if (s.bet > 0) { const q = { x: 50 + (p.x - 50) * 0.58, y: 50 + (p.y - 50) * 0.5 }; html += `<div class="chip" style="left:${q.x}%;top:${q.y}%">${fmt(s.bet)}</div>`; }
        if (h && h.button === i && !isStud) { const q = { x: 50 + (p.x - 50) * 0.72 + 6, y: 50 + (p.y - 50) * 0.66 }; html += `<div class="dealer" style="left:${q.x}%;top:${q.y}%">D</div>`; }
      }
      $('#seats').innerHTML = html;
      document.querySelectorAll('[data-sit]').forEach(b => b.onclick = () => sitModal(+b.dataset.sit));

      renderMine();
      renderControls();
      renderPanel();
      renderChooser();
    }

    // Action so far this hand, one line per street.
    function renderHistory() {
      const h = S.hand, el = $('#history');
      if (!h || !h.actions) { el.innerHTML = ''; return; }
      const short = n => (n.length > 10 ? n.slice(0, 9) + '…' : n);
      el.innerHTML = h.actions.map((a, i) => {
        const items = a.items.map(it => `${it.seat === null ? 'All' : esc(short(sname(it.seat)))} ${tx(it.text)}`).join(' · ');
        return `<div class="hl ${i === h.actions.length - 1 && h.phase !== 'done' ? 'cur' : ''}"><b>${esc(a.label)}</b>${items || '<span style="opacity:.6">—</span>'}</div>`;
      }).join('');
      el.scrollTop = el.scrollHeight;
    }

    function renderMine() {
      const h = S.hand, me = S.mySeat, s = me >= 0 ? S.seats[me] : null;
      const el = $('#myCards');
      if (!s || !s.inHand || !s.cards) { el.innerHTML = ''; el.className = 'mycards'; $('#myHandName').textContent = s && !s.inHand && S.running && h && h.phase !== 'done' ? 'Waiting for next hand' : ''; return; }
      const key = `${h.num}-${h.drawRound}-${s.cards.join('')}`;
      if (key !== selKey) { selected = new Set(); selKey = key; }
      const picking = isMyDraw();
      const isStud = h.stud;
      el.className = 'mycards' + (picking ? ' pick' : '');
      el.innerHTML = s.cards.map((c, i) => cardHTML(c, `${selected.has(i) ? 'sel' : ''} ${(s.justDrew || []).includes(c) && h.phase !== 'draw' ? 'new' : ''} ${s.folded ? 'dim' : ''} ${isStud && s.up[i] ? 'isup' : ''}`, `data-i="${i}"`)).join('');
      if (picking) el.querySelectorAll('[data-i]').forEach(c => c.onclick = () => { const i = +c.dataset.i; selected.has(i) ? selected.delete(i) : selected.add(i); renderMine(); renderControls(); });
      $('#myHandName').textContent = s.folded ? 'Folded' : (S.myHandName || '');
    }

    function renderControls() {
      const c = $('#controls'), h = S.hand, me = S.mySeat, s = me >= 0 ? S.seats[me] : null, L = S.legal;
      // keep a half-typed bet amount from being wiped by a re-render
      if (L && L.structure !== 'limit' && c.contains(document.activeElement) && document.activeElement.id === 'raiseNum') return;
      let html = '';
      if (S.isHost && !S.running) html += `<button class="btn primary act" id="startBtn">Start game</button>`;
      if (S.choosing && S.choosing.me) {
        const left = Math.max(0, Math.ceil((S.choosing.deadline - (Date.now() + offset)) / 1000));
        html += `<div class="info">You lost the most this hand</div><div class="btns"><button class="btn act raise" id="pickBtn">Pick next game (<span id="pickLeft">${left}</span>s)</button></div>`;
      }
      if (h && h.phase === 'done' && s && s.inHand) {
        html += `<div class="btns">${h.revealed.includes(me) ? '<button class="btn act" disabled>Hand shown</button>' : '<button class="btn act call" id="showBtn">Show hand</button>'}</div>`;
      }
      if (L) {
        const key = `${h.num}-${h.betRound}-${L.currentBet}-${L.minTo}-${L.maxTo}`;
        if (key !== raiseKey) { raiseKey = key; raiseAmt = L.minTo; }
        const amt = L.structure === 'limit' ? L.minTo : clampRaise(raiseAmt);
        const isAllIn = L.allIn !== undefined && amt >= L.allIn;
        if (L.raise && L.structure !== 'limit' && L.maxTo > L.minTo) {
          const potTo = Math.min(L.maxTo, Math.max(L.minTo, L.currentBet + L.pot + L.toCall));
          const frac = f => Math.min(L.maxTo, Math.max(L.minTo, Math.round(L.currentBet + f * (L.pot + L.toCall))));
          html += `<div class="sizer">
            <button class="btn" data-amt="${L.minTo}">Min</button>
            <button class="btn" data-amt="${frac(0.5)}">½ Pot</button>
            <button class="btn" data-amt="${frac(0.75)}">¾ Pot</button>
            <button class="btn" data-amt="${potTo}">Pot</button>
            ${L.structure === 'no' ? `<button class="btn" data-amt="${L.maxTo}">${L.capLimited ? 'Cap' : 'All in'}</button>` : ''}
            <input type="range" id="raiseRange" min="${L.minTo}" max="${L.maxTo}" value="${amt}">
            <input type="number" id="raiseNum" step="${bbMode ? 0.1 : 1}" min="${toShown(L.minTo)}" max="${toShown(L.maxTo)}" value="${toShown(amt)}">${bbMode ? '<span style="color:var(--muted)">BB</span>' : ''}
          </div>`;
        }
        html += `<div class="btns">
          ${L.fold ? `<button class="btn act fold" data-a="fold">Fold</button>` : ''}
          ${L.check ? `<button class="btn act call" data-a="check">Check</button>` : `<button class="btn act call" data-a="call">${L.callLabel} ${fmt(L.call)}${L.call >= L.eff ? (L.capLimited ? ' (cap)' : ' (all in)') : ''}</button>`}
          ${L.raise ? `<button class="btn act raise" id="raiseBtn">${L.raiseLabel} ${fmt(amt)}${isAllIn ? (L.capLimited ? ' (cap)' : ' (all in)') : ''}</button>` : ''}
        </div><div class="info">${L.structure === 'pot' ? `Pot-limit max ${fmt(L.maxTo)} · ` : ''}Shortcuts: F fold · C check/call · R ${L.raiseLabel.toLowerCase()}</div>`;
      } else if (isMyDraw()) {
        const n = selected.size, ex = h.drawExact;
        if (ex) html += `<div class="info">Pick exactly ${ex} card${ex > 1 ? 's' : ''} to throw away (${n}/${ex})</div><div class="btns">
          <button class="btn act raise" id="drawBtn" ${n === ex ? '' : 'disabled'}>Discard ${ex}</button></div>`;
        else html += `<div class="info">Click the cards you want to throw away</div><div class="btns">
          <button class="btn act ${n ? 'raise' : 'call'}" id="drawBtn">${n ? `Discard ${n}` : 'Stand pat'}</button></div>`;
      } else if (s && s.inHand && !s.folded && h && h.phase === 'bet' && !s.allIn) {
        html += `<div class="pre"><label><input type="checkbox" id="cfBox" ${checkFold ? 'checked' : ''}> Check / fold</label></div>`;
        html += `<div class="info">Waiting for ${esc(sname(h.toAct))}</div>`;
      } else if (h && h.phase === 'draw' && S.seats[h.toAct]) {
        html += `<div class="info">${esc(sname(h.toAct))} is ${h.drawExact ? 'discarding' : 'drawing'}…</div>`;
      } else if (me < 0) {
        html += `<div class="info">${S.requests.some(r => r.type === 'seat') && !S.isHost ? 'Seat requested. Waiting for the host to approve. <button class="btn small" id="cancelReq">Cancel</button>' : 'You are watching. Pick an empty seat to join.'}</div>`;
      }
      c.innerHTML = html;
      c.querySelectorAll('[data-a]').forEach(b => b.onclick = () => emit('action', { type: b.dataset.a }));
      const setAmt = v => {
        raiseAmt = clampRaise(v);
        const rb = $('#raiseBtn'); if (rb) rb.textContent = `${L.raiseLabel} ${fmt(raiseAmt)}${L.allIn !== undefined && raiseAmt >= L.allIn ? (L.capLimited ? ' (cap)' : ' (all in)') : ''}`;
        if ($('#raiseRange')) $('#raiseRange').value = raiseAmt;
        if ($('#raiseNum') && document.activeElement.id !== 'raiseNum') $('#raiseNum').value = toShown(raiseAmt);
      };
      c.querySelectorAll('[data-amt]').forEach(b => b.onclick = () => setAmt(+b.dataset.amt));
      if ($('#raiseRange')) $('#raiseRange').oninput = e => setAmt(+e.target.value);
      if ($('#raiseNum')) { $('#raiseNum').oninput = e => { raiseAmt = toChips(e.target.value); const rb = $('#raiseBtn'); if (rb) rb.textContent = `${L.raiseLabel} ${fmt(clampRaise(raiseAmt))}`; if ($('#raiseRange')) $('#raiseRange').value = clampRaise(raiseAmt); }; $('#raiseNum').onkeydown = e => { if (e.key === 'Enter') sendRaise(); }; }
      if ($('#raiseBtn')) $('#raiseBtn').onclick = sendRaise;
      if ($('#drawBtn')) $('#drawBtn').onclick = sendDraw;
      if ($('#startBtn')) $('#startBtn').onclick = () => emit('start');
      if ($('#showBtn')) $('#showBtn').onclick = () => emit('showHand');
      if ($('#pickBtn')) $('#pickBtn').onclick = () => { pickerOpen = true; renderChooser(); };
      if ($('#cfBox')) $('#cfBox').onchange = e => { checkFold = e.target.checked; };
      if ($('#cancelReq')) $('#cancelReq').onclick = () => { const r = S.requests.find(r => r.type === 'seat'); if (r) emit('cancelRequest', { id: r.id }); };
    }

    // Loser's choice picker: 10-game presets on top, then every game by variant, with search.
    function renderChooser() {
      const ch = S.choosing;
      if (ch && ch.me && pickerFor !== ch.deadline) { pickerFor = ch.deadline; pickerOpen = false; }
      if (!(ch && ch.me) || !pickerOpen) {
        if (choosingShown) { $('#modal').classList.add('hidden'); $('#modalCard').classList.remove('wide'); choosingShown = null; }
        return;
      }
      if (choosingShown === ch.deadline) return; // already open
      choosingShown = ch.deadline;
      const st = S.settings, h = S.hand;
      chooseSel = { game: h ? h.game : st.game, structure: h ? h.structure : st.structures[st.game] };
      const groups = {};
      for (const [k, v] of Object.entries(S.games)) (groups[v.group] = groups[v.group] || []).push([k, v]);
      const last = h && h.results ? `Last hand: ${h.results.winners.map(w => `${esc(sname(w))} won ${fmt(h.results.won[w])}${h.results.names[w] ? ` with ${esc(h.results.names[w])}` : ''}`).join('; ')}` : '';
      const card = $('#modalCard');
      card.classList.add('wide');
      card.innerHTML = `<h3>You lost the most. Pick the next game.</h3>
        ${last ? `<div class="hint" style="margin-bottom:8px">${last}</div>` : ''}
        <input id="chSearch" placeholder="Search games (e.g. razz, omaha, badugi, 2-7)" autocomplete="off">
        <div class="choose-grid" id="chGrid">
          <div class="grp">10-Game mix</div>
          ${S.tenGame.map(t => `<button type="button" class="g" data-g="${t.game}" data-st="${t.structure}" data-q="${esc((t.name + ' ' + S.games[t.game].name + ' 10-game ' + S.games[t.game].group).toLowerCase())}" title="${esc(S.games[t.game].desc || '')}">${esc(t.name)}</button>`).join('')}
          ${Object.entries(groups).map(([gn, list]) => `<div class="grp">${esc(gn)}</div>` + list.map(([k, v]) => `<button type="button" class="g" data-g="${k}" data-q="${esc((v.name + ' ' + gn + ' ' + (v.desc || '')).toLowerCase())}" title="${esc(v.desc || '')}">${esc(v.name)}</button>`).join('')).join('')}
          <div class="grp hidden" id="chNone">No games match.</div>
        </div>
        <div class="hint" id="chDesc" style="min-height:34px"></div>
        <label>Betting <select id="chStruct">${Object.keys(S.structNames).map(k => `<option value="${k}">${structLabel(S.structNames, k, st.capBB)}</option>`).join('')}</select></label>
        <div class="row"><button type="button" class="btn" id="chBack">Back to table</button><button class="btn primary" id="chGo">Deal it</button></div>`;
      const grid = $('#chGrid');
      const mark = () => {
        grid.querySelectorAll('[data-g]').forEach(x => x.classList.toggle('sel', x.dataset.g === chooseSel.game && (!x.dataset.st || x.dataset.st === chooseSel.structure) && (x.dataset.st || !grid.querySelector(`[data-g="${chooseSel.game}"][data-st="${chooseSel.structure}"]`))));
        $('#chStruct').value = chooseSel.structure;
        $('#chDesc').textContent = S.games[chooseSel.game].desc || '';
      };
      mark();
      grid.querySelectorAll('[data-g]').forEach(b => b.onclick = () => {
        chooseSel = { game: b.dataset.g, structure: b.dataset.st || st.structures[b.dataset.g] };
        mark();
      });
      $('#chStruct').onchange = e => { chooseSel.structure = e.target.value; mark(); };
      $('#chSearch').oninput = e => {
        const words = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
        let any = false;
        grid.querySelectorAll('[data-g]').forEach(b => { const hit = words.every(w => b.dataset.q.includes(w)); b.classList.toggle('hidden', !hit); any = any || hit; });
        grid.querySelectorAll('.grp:not(#chNone)').forEach(gEl => {
          let n = gEl.nextElementSibling, vis = false;
          while (n && !n.classList.contains('grp')) { if (!n.classList.contains('hidden')) vis = true; n = n.nextElementSibling; }
          gEl.classList.toggle('hidden', !vis);
        });
        $('#chNone').classList.toggle('hidden', any);
      };
      $('#chSearch').onkeydown = e => { if (e.key === 'Enter') { const first = grid.querySelector('[data-g]:not(.hidden)'); if (first) first.click(); } };
      $('#chBack').onclick = () => { pickerOpen = false; renderChooser(); };
      $('#chGo').onclick = () => { pickerOpen = false; emit('chooseGame', { game: chooseSel.game, structure: $('#chStruct').value }); $('#modal').classList.add('hidden'); card.classList.remove('wide'); };
      $('#modal').classList.remove('hidden');
      setTimeout(() => $('#chSearch').focus(), 50);
    }

    function renderPanel() {
      const P = $('#panel');
      P.classList.toggle('hidden', !panel);
      $('#chatForm').classList.toggle('hidden', panel !== 'chat');
      if (!panel) return;
      const body = $('#panelBody');
      const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
      if (body.dataset.panel === panel && (panel === 'host' || panel === 'options') && body.dataset.dirty === '1') return;
      if (body.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName) && body.dataset.panel === panel) return;
      const keepScroll = body.dataset.panel === panel ? body.scrollTop : 0;
      body.dataset.panel = panel; body.dataset.dirty = '';
      let html = '';
      if (panel === 'log') {
        $('#panelTitle').textContent = 'Hand log';
        html = S.log.map(l => `<div class="log-line ${l.text.startsWith('—') ? 'hand' : ''}">${tx(l.text)}</div>`).join('') || '<div class="log-line">Nothing yet.</div>';
      } else if (panel === 'chat') {
        $('#panelTitle').textContent = 'Chat';
        html = S.chat.map(m => `<div class="chat-line"><b>${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('') || '<div class="log-line">No messages yet.</div>';
      } else if (panel === 'ledger') {
        $('#panelTitle').textContent = 'Ledger';
        html = S.ledger.length ? `<table class="ledger"><tr><th>Player</th><th>Buy-in</th><th>Out</th><th>Stack</th><th>Net</th></tr>${S.ledger.map(l => `<tr><td>${esc(l.name)}${l.seated ? '' : ' <span style="color:var(--muted)">(left)</span>'}</td><td>${fmt(l.buyIn)}</td><td>${fmt(l.cashOut)}</td><td>${fmt(l.stack)}</td><td class="${l.net > 0 ? 'pos' : l.net < 0 ? 'neg' : ''}">${fmtSigned(l.net)}</td></tr>`).join('')}</table>` : '<div class="log-line">No buy-ins yet.</div>';
      } else if (panel === 'options') {
        $('#panelTitle').textContent = 'Options';
        const s = S.mySeat >= 0 ? S.seats[S.mySeat] : null;
        const deck = store.get('ld_deck', 'four');
        html = `<h4>Deck</h4>
          <label class="check"><input type="radio" name="deck" value="four" ${deck === 'four' ? 'checked' : ''}> Four-color suits</label>
          <label class="check"><input type="radio" name="deck" value="fill" ${deck === 'fill' ? 'checked' : ''}> Four-color filled cards</label>
          <label class="check"><input type="radio" name="deck" value="two" ${deck === 'two' ? 'checked' : ''}> Classic two-color</label>`;
        html += `<h4>Amounts</h4><label class="check"><input type="checkbox" id="bbBox" ${bbMode ? 'checked' : ''}> Show stacks, bets and pots in big blinds</label>`;
        if (s) html += `<h4>My seat</h4>
          <label class="check"><input type="checkbox" id="sitOutBox" ${s.sittingOut ? 'checked' : ''}> Sit out next hands</label>
          <div class="prow" style="margin-top:10px"><span class="pn">Add chips</span><input type="number" id="addAmt" min="1" placeholder="amount"><button class="btn small" id="addBtn">Request</button></div>
          <button class="btn danger small" id="leaveBtn" style="margin-top:10px">Stand up and leave seat</button>`;
        const cg = S.hand ? S.hand.game : S.settings.game;
        html += `<h4>${esc(S.games[cg].name)}</h4><div class="log-line">${esc(S.games[cg].desc || '')}</div>`;
        html += `<h4>This table</h4><div class="log-line">${esc(modeText(S.settings))}. Blinds ${S.settings.sb}/${S.settings.bb}; stud ante ${S.settings.ante}, bring-in ${S.settings.bringIn}. Limit games bet ${S.settings.bb} on early streets and ${S.settings.bb * 2} on later ones, capped at four bets (uncapped heads-up).</div>`;
      } else if (panel === 'host') {
        $('#panelTitle').textContent = 'Host controls';
        const st = S.settings;
        html = `<h4>Seat and chip requests</h4>` + (S.requests.length ? S.requests.map(r => `<div class="req"><div><b>${esc(r.name)}</b><br><span style="color:var(--muted)">${r.type === 'seat' ? `Seat ${r.seat + 1}, buy-in ${r.amount}` : `Add-on ${r.amount}`}</span></div><div><button class="btn primary small" data-approve="${esc(r.id)}">Approve</button> <button class="btn small" data-deny="${esc(r.id)}">Deny</button></div></div>`).join('') : '<div class="log-line">No pending requests.</div>');
        html += `<h4>Game</h4>
          ${!S.running ? '<button class="btn primary small" id="hStart">Start game</button>' : `<button class="btn small" id="hPause">${S.paused ? 'Resume' : 'Pause after this hand'}</button>`}
          <h4>Settings (apply from next hand)</h4>
          <label>Game selection <select id="sMode">
            <option value="fixed" ${st.mode === 'fixed' ? 'selected' : ''}>Same game every hand</option>
            <option value="loser" ${st.mode === 'loser' ? 'selected' : ''}>Loser's choice</option>
            <option value="rotate" ${st.mode === 'rotate' ? 'selected' : ''}>Rotate each orbit</option></select></label>
          <label id="gameLbl">${st.mode === 'loser' ? 'Starting game' : 'Game'} <select id="sGame">${groupedOptions(S.games, st.game, st.structures, S.tenGame)}</select></label>
          <div class="row"><label>Small blind <input type="number" id="sSb" value="${st.sb}" min="1"></label><label>Big blind <input type="number" id="sBb" value="${st.bb}" min="1"></label></div>
          <div class="row"><label>Stud ante <input type="number" id="sAnte" value="${st.ante}" min="0"></label><label>Stud bring-in <input type="number" id="sBring" value="${st.bringIn}" min="1"></label></div>
          <label>Cap for capped pot-limit / no-limit, in big blinds <input type="number" id="sCap" value="${st.capBB}" min="1"></label>
          <div class="row"><label>Turn timer, s (0 = off) <input type="number" id="sTimer" value="${st.turnTime}" min="0" max="600"></label><label>Pick timer, s <input type="number" id="sChoose" value="${st.chooseTime}" min="5" max="300"></label></div>
          <h4>Betting structure per game${st.mode === 'rotate' ? ' · tick games to rotate' : ''}</h4>
          ${st.mode === 'rotate' ? `<div style="margin-bottom:6px"><button class="btn small" id="rotTen">10-Game</button> <button class="btn small" id="rotAll">All</button> <button class="btn small" id="rotNone">None</button></div>
            <div class="grp-h">10-Game mix</div>
            ${S.tenGame.map(t => `<div class="struct-row"><input type="checkbox" data-rot="${t.game}:${t.structure}" ${st.rotation.includes(`${t.game}:${t.structure}`) ? 'checked' : ''}><span>${esc(t.name)}</span></div>`).join('')}
            <div class="grp-h">All games</div>` : ''}
          ${Object.entries(S.games).map(([k, v]) => `<div class="struct-row">${st.mode === 'rotate' ? `<input type="checkbox" data-rot="${k}" ${st.rotation.includes(k) ? 'checked' : ''}>` : ''}<span title="${esc(v.desc || '')}">${esc(v.name)}</span><select data-struct="${k}">${Object.keys(S.structNames).map(sk => `<option value="${sk}" ${st.structures[k] === sk ? 'selected' : ''}>${structLabel(S.structNames, sk, st.capBB)}</option>`).join('')}</select></div>`).join('')}
          <button class="btn primary small" id="sSave" style="margin-top:8px">Save settings</button>
          <h4>Players</h4>` +
          (S.seats.map((s, i) => s ? `<div class="prow"><span class="pn">${i + 1}. ${esc(s.name)}</span><input type="number" min="0" data-stackin="${i}" value="${s.stack}"><button class="btn small" data-setstack="${i}">Set</button><button class="btn small" data-kick="${i}">Remove</button></div>` : '').join('') || '<div class="log-line">Nobody seated.</div>');
      }
      body.innerHTML = html;
      if (panel === 'log' || panel === 'chat') { if (atBottom || !renderPanel.scrolled) body.scrollTop = body.scrollHeight; renderPanel.scrolled = true; }
      else body.scrollTop = keepScroll;

      const q = s => body.querySelector(s);
      // once the host starts editing settings, stop re-rendering the panel until saved/closed
      if (panel === 'host') body.querySelectorAll('select, input').forEach(el => el.addEventListener('change', () => { if (!el.dataset.stackin) body.dataset.dirty = '1'; }));
      if (q('#sMode')) q('#sMode').onchange = () => { body.dataset.dirty = ''; emitSettings(); };
      body.querySelectorAll('input[name=deck]').forEach(r => r.onchange = () => { store.set('ld_deck', r.value); document.body.classList.toggle('two-color', r.value === 'two'); document.body.classList.toggle('four-fill', r.value === 'fill'); });
      if (q('#bbBox')) q('#bbBox').onchange = e => { bbMode = e.target.checked; store.set('ld_bb', bbMode ? '1' : '0'); syncBbBtn(); render(); };
      if (q('#sitOutBox')) q('#sitOutBox').onchange = e => emit('sitOut', { value: e.target.checked });
      if (q('#addBtn')) q('#addBtn').onclick = () => { const v = +q('#addAmt').value; if (v > 0) { emit('requestAddon', { amount: v }); toast(S.isHost ? 'Chips added' : 'Requested; waiting for the host'); } };
      if (q('#leaveBtn')) q('#leaveBtn').onclick = () => { if (confirm('Leave your seat? If you are in a hand, you will fold.')) emit('leave'); };
      if (q('#hStart')) q('#hStart').onclick = () => emit('start');
      if (q('#hPause')) q('#hPause').onclick = () => emit('pause', { value: !S.paused });
      function emitSettings() {
        const structures = {}; body.querySelectorAll('[data-struct]').forEach(s => structures[s.dataset.struct] = s.value);
        const rotEls = body.querySelectorAll('[data-rot]');
        const rotation = rotEls.length ? [...rotEls].filter(x => x.checked).map(x => x.dataset.rot) : undefined;
        const [gsel, gpreset] = q('#sGame').value.split(':');
        if (gpreset) structures[gsel] = gpreset;
        emit('settings', { mode: q('#sMode').value, game: gsel, structures, rotation, capBB: q('#sCap').value, sb: q('#sSb').value, bb: q('#sBb').value,
          ante: q('#sAnte').value, bringIn: q('#sBring').value, turnTime: q('#sTimer').value, chooseTime: q('#sChoose').value });
      }
      if (q('#rotTen')) q('#rotTen').onclick = () => { body.querySelectorAll('[data-rot]').forEach(x => x.checked = x.dataset.rot.includes(':')); body.dataset.dirty = '1'; };
      if (q('#rotAll')) q('#rotAll').onclick = () => { body.querySelectorAll('[data-rot]').forEach(x => x.checked = true); body.dataset.dirty = '1'; };
      if (q('#rotNone')) q('#rotNone').onclick = () => { body.querySelectorAll('[data-rot]').forEach(x => x.checked = false); body.dataset.dirty = '1'; };
      if (q('#sSave')) q('#sSave').onclick = () => { emitSettings(); body.dataset.dirty = ''; toast('Saved; applies from the next hand'); };
      body.querySelectorAll('[data-approve]').forEach(b => b.onclick = () => emit('approve', { id: b.dataset.approve }));
      body.querySelectorAll('[data-deny]').forEach(b => b.onclick = () => emit('deny', { id: b.dataset.deny }));
      body.querySelectorAll('[data-setstack]').forEach(b => b.onclick = () => emit('setStack', { seat: +b.dataset.setstack, amount: body.querySelector(`[data-stackin="${b.dataset.setstack}"]`).value }));
      body.querySelectorAll('[data-kick]').forEach(b => b.onclick = () => { if (confirm('Remove this player? Their stack is cashed out to the ledger.')) emit('kick', { seat: +b.dataset.kick }); });
    }

    function sitModal(seat) {
      const card = $('#modalCard');
      card.classList.remove('wide');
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

    (function tick() {
      document.querySelectorAll('[data-deadline]').forEach(el => {
        const left = +el.dataset.deadline - (Date.now() + offset);
        const total = (S && S.settings.turnTime * 1000) || 1;
        el.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
      });
      requestAnimationFrame(tick);
    })();
    setInterval(() => { if (S && S.choosing) { const msgEl = $('#centerMsg'); const left = Math.max(0, Math.ceil((S.choosing.deadline - (Date.now() + offset)) / 1000)); msgEl.textContent = msgEl.textContent.replace(/\(\d+s\)/, `(${left}s)`); if ($('#pickLeft')) $('#pickLeft').textContent = left; } }, 500);
  }
})();
