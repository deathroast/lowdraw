// Pure rules: deck, game catalog, hand evaluators, pot splitting. No I/O.
// Every evaluator returns { key, name } where a LOWER key is a BETTER hand,
// or null when the hand doesn't qualify (e.g. no 8-or-better low).
const crypto = require('crypto');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const rv = c => RANKS.indexOf(c[0]) + 2; // 2..14
const RN = { 1: 'A', 10: 'T', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const rn = v => RN[v] || String(v);
const plural = v => rn(v) + (v === 6 ? 'es' : 's');

function newDeck(short = false) {
  const d = [];
  for (const r of short ? '6789TJQKA' : RANKS) for (const s of SUITS) d.push(r + s);
  return shuffle(d);
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function cmpKey(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? -99, y = b[i] ?? -99;
    if (x !== y) return x - y;
  }
  return 0;
}
function combos(arr, k) {
  const out = [];
  const rec = (start, acc) => {
    if (acc.length === k) { out.push(acc.slice()); return; }
    for (let i = start; i <= arr.length - (k - acc.length); i++) { acc.push(arr[i]); rec(i + 1, acc); acc.pop(); }
  };
  rec(0, []);
  return out;
}
function groupsOf(vals) {
  const counts = {};
  vals.forEach(v => (counts[v] = (counts[v] || 0) + 1));
  return Object.entries(counts).map(([v, c]) => [+v, c]).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
}
// Pair-structure category for hands without straights/flushes.
function pairCat(groups, fullHouseCat, quadsCat) {
  const [a, b] = [groups[0][1], groups[1] ? groups[1][1] : 0];
  if (a === 4) return quadsCat;
  if (a === 3 && b === 2) return fullHouseCat;
  if (a === 3) return 3;
  if (a === 2 && b === 2) return 2;
  if (a === 2) return 1;
  return 0;
}

// ---------- High (traditional poker) ----------
// score: higher = better. cat 0 high card .. 8 straight flush
// Short deck (Triton rules): A-6-7-8-9 is the low straight, flush beats full house, trips beat a straight.
const SHORT_CAT = [0, 1, 2, 4, 3, 6, 5, 7, 8];
function score5High(cards, short = false) {
  const vals = cards.map(rv);
  const groups = groupsOf(vals);
  const flush = new Set(cards.map(c => c[1])).size === 1;
  const sorted = [...vals].sort((a, b) => b - a);
  let straightTop = 0;
  if (groups.length === 5) {
    if (sorted[0] - sorted[4] === 4) straightTop = sorted[0];
    else if (!short && sorted.join() === '14,5,4,3,2') straightTop = 5;
    else if (short && sorted.join() === '14,9,8,7,6') straightTop = 9;
  }
  let cat = pairCat(groups, 6, 7);
  if (straightTop && flush) cat = 8;
  else if (flush && cat < 5) cat = 5;
  else if (straightTop && cat < 4) cat = 4;
  const tb = straightTop && (cat === 4 || cat === 8) ? [straightTop] : groups.map(g => g[0]);
  return { score: [short ? SHORT_CAT[cat] : cat, ...tb], cat, sorted };
}
function nameHigh(score, sorted, rawCat) {
  const [, a, b] = score;
  const cat = rawCat ?? score[0];
  switch (cat) {
    case 0: return `${rn(a)} high`;
    case 1: return `Pair of ${plural(a)}`;
    case 2: return `Two pair, ${plural(a)} and ${plural(b)}`;
    case 3: return `Three ${plural(a)}`;
    case 4: return `Straight, ${rn(a)} high`;
    case 5: return `Flush, ${rn(sorted[0])} high`;
    case 6: return `Full house, ${plural(a)} full of ${plural(b)}`;
    case 7: return `Four ${plural(a)}`;
    case 8: return a === 14 ? 'Royal flush' : `Straight flush, ${rn(a)} high`;
  }
}
function evalHigh(cards, short = false) {
  if (cards.length < 5) { // partial (stud upcards, hold'em preflop): pairs only
    const vals = cards.map(rv), groups = groupsOf(vals);
    const cat = pairCat(groups, 6, 7);
    const score = [cat, ...groups.map(g => g[0])];
    return { key: score.map(x => -x), score, cat, name: nameHigh(score, vals.sort((a, b) => b - a)) };
  }
  let best = null;
  for (const c5 of combos(cards, 5)) {
    const s = score5High(c5, short);
    if (!best || cmpKey(s.score, best.score) > 0) best = s;
  }
  return { key: best.score.map(x => -x), score: best.score, cat: best.cat, name: nameHigh(best.score, best.sorted, best.cat) };
}
// Archie high: needs a pair of nines or better.
function evalHigh99(cards) {
  const e = evalHigh(cards);
  if (cards.length < 5) return null;
  return e.cat >= 2 || (e.cat === 1 && e.score[1] >= 9) ? e : null;
}

// ---------- 2-7 lowball ----------
// Worst high hand wins: aces high, straights and flushes count, no wheel.
function score27(cards) {
  const vals = cards.map(rv), groups = groupsOf(vals);
  const sorted = [...vals].sort((a, b) => b - a);
  let cat = pairCat(groups, 6, 7);
  if (cards.length === 5) {
    const flush = new Set(cards.map(c => c[1])).size === 1;
    const straight = groups.length === 5 && sorted[0] - sorted[4] === 4;
    if (straight && flush) cat = 8; else if (flush && cat < 5) cat = 5; else if (straight && cat < 4) cat = 4;
  }
  const tb = groups.map(g => g[0]);
  return { key: [cat, ...tb], cat, tb, sorted };
}
function name27(s) {
  const { cat, tb, sorted } = s;
  if (cat === 0) return sorted.map(rn).join('-');
  if (cat === 4) return `Straight, ${rn(sorted[0])} high`;
  if (cat === 5) return `Flush, ${sorted.map(rn).join('-')}`;
  if (cat === 8) return `Straight flush, ${rn(sorted[0])} high`;
  return nameHigh([cat, ...tb], sorted);
}
function eval27(cards) {
  let best = null;
  for (const c of cards.length <= 5 ? [cards] : combos(cards, 5)) {
    const s = score27(c);
    if (!best || cmpKey(s.key, best.key) < 0) best = s;
  }
  return { key: best.key, name: name27(best) };
}

// ---------- A-5 lowball (Razz, Badacey, Omaha 8) ----------
function scoreA5(cards) {
  const vals = cards.map(c => (rv(c) === 14 ? 1 : rv(c)));
  const groups = groupsOf(vals);
  const cat = pairCat(groups, 4, 5);
  return { key: [cat, ...groups.map(g => g[0])], cat, sorted: [...vals].sort((a, b) => b - a), groups };
}
function nameA5(s) {
  const { cat, groups, sorted } = s;
  const g = groups.map(x => x[0]);
  if (cat === 0) return sorted.map(rn).join('-');
  return ['', `Pair of ${plural(g[0])}`, `Two pair, ${plural(g[0])} and ${plural(g[1])}`, `Three ${plural(g[0])}`,
    `Full house, ${plural(g[0])} full of ${plural(g[1])}`, `Four ${plural(g[0])}`][cat];
}
function evalA5(cards) {
  let best = null;
  for (const c of cards.length <= 5 ? [cards] : combos(cards, 5)) {
    const s = scoreA5(c);
    if (!best || cmpKey(s.key, best.key) < 0) best = s;
  }
  return { key: best.key, name: nameA5(best) };
}

// A-5 low with a qualifier (8-or-better for hi-lo games, 6-or-better for Archie).
function evalLowQ(cards, max) {
  if (cards.length < 5) return null;
  let best = null;
  for (const c of combos(cards, 5)) {
    const s = scoreA5(c);
    if (s.cat === 0 && s.sorted[0] <= max && (!best || cmpKey(s.key, best.key) < 0)) best = s;
  }
  return best ? { key: best.key, name: nameA5(best) } : null;
}

// ---------- Badugi ----------
function evalBadugi(cards) {
  let best = null;
  for (let m = 1; m < 1 << cards.length; m++) {
    const sub = cards.filter((_, i) => m & (1 << i));
    if (sub.length > 4) continue;
    if (new Set(sub.map(c => c[1])).size !== sub.length) continue;
    if (new Set(sub.map(c => c[0])).size !== sub.length) continue;
    const vals = sub.map(c => (rv(c) === 14 ? 1 : rv(c))).sort((a, b) => b - a);
    const key = [4 - sub.length, ...vals];
    if (!best || cmpKey(key, best.key) < 0) best = { key, vals };
  }
  const n = best.vals.length;
  return { key: best.key, name: `${n === 4 ? 'Badugi' : `${n}-card`} ${best.vals.map(rn).join('-')}` };
}

// Hidugi: the HIGHEST badugi wins (K-Q-J-T of four suits is the nuts, aces low).
function evalHidugi(cards) {
  let best = null;
  for (let m = 1; m < 1 << cards.length; m++) {
    const sub = cards.filter((_, i) => m & (1 << i));
    if (sub.length > 4) continue;
    if (new Set(sub.map(c => c[1])).size !== sub.length) continue;
    if (new Set(sub.map(c => c[0])).size !== sub.length) continue;
    const vals = sub.map(c => (rv(c) === 14 ? 1 : rv(c))).sort((a, b) => b - a);
    const key = [4 - sub.length, ...vals.map(v => -v)];
    if (!best || cmpKey(key, best.key) < 0) best = { key, vals };
  }
  const n = best.vals.length;
  return { key: best.key, name: `${n === 4 ? 'Hidugi' : `${n}-card`} ${best.vals.map(rn).join('-')}` };
}

// ---------- Omaha: exactly two hole cards and three board cards ----------
function omahaBest(hole, board, scorer, better) {
  let best = null;
  for (const h2 of combos(hole, 2)) for (const b3 of combos(board, 3)) {
    const s = scorer([...h2, ...b3]);
    if (s && (!best || better(s, best))) best = s;
  }
  return best;
}
function evalOmahaHigh(hole, board) {
  if (board.length < 3) return null;
  const best = omahaBest(hole, board, c => score5High(c), (a, b) => cmpKey(a.score, b.score) > 0);
  return { key: best.score.map(x => -x), name: nameHigh(best.score, best.sorted, best.cat) };
}
function evalOmahaLow8(hole, board) {
  if (board.length < 3) return null;
  const best = omahaBest(hole, board, c => { const s = scoreA5(c); return s.cat === 0 && s.sorted[0] <= 8 ? s : null; },
    (a, b) => cmpKey(a.key, b.key) < 0);
  return best ? { key: best.key, name: `${nameA5(best)} low` } : null;
}

// ---------- Dimensions: one way to win a share of the pot ----------
// (p = player {cards}, board = community cards)
const all = (p, board) => [...p.cards, ...board];
const DIMS = {
  high: { label: 'High', fn: (p, board) => evalHigh(all(p, board)) },
  highShort: { label: 'High', fn: (p, board) => evalHigh(all(p, board), true) },
  high99: { label: 'High', fn: (p, board) => evalHigh99(all(p, board)) },
  low27: { label: '2-7', fn: (p, board) => eval27(all(p, board)) },
  lowA5: { label: 'Low', fn: (p, board) => evalA5(all(p, board)) },
  low8: { label: 'Low', fn: (p, board) => evalLowQ(all(p, board), 8) },
  low6: { label: 'Low', fn: (p, board) => evalLowQ(all(p, board), 6) },
  badugi: { label: 'Badugi', fn: p => evalBadugi(p.cards) },
  hidugi: { label: 'Hidugi', fn: p => evalHidugi(p.cards) },
  omahaHigh: { label: 'High', fn: (p, board) => evalOmahaHigh(p.cards, board) },
  omahaLow8: { label: 'Low', fn: (p, board) => evalOmahaLow8(p.cards, board) },
  omahaHighB2: { label: 'Board 2', fn: (p, board, h) => evalOmahaHigh(p.cards, h.board2) },
  omahaHighB1: { label: 'Board 1', fn: (p, board) => evalOmahaHigh(p.cards, board) },
  highB1: { label: 'Board 1', fn: (p, board) => evalHigh(all(p, board)) },
  highB2: { label: 'Board 2', fn: (p, board, h) => evalHigh([...p.cards, ...h.board2]) },
  drawHigh: { label: 'Draw', fn: p => evalHigh(p.cards) },
  draw27: { label: '2-7', fn: p => eval27(p.cards) },
  drawA5: { label: 'Low', fn: p => evalA5(p.cards) },
  // stud badugi: best badugi from all seven cards
  studBadugi: { label: 'Badugi', fn: (p, board) => evalBadugi(all(p, board)) },
};
// Dims that use every card the player can see and need five of them.
const FIVE_CARD_DIMS = new Set(['high', 'highShort', 'high99', 'low27', 'lowA5', 'low8', 'low6', 'highB1', 'highB2']);

// ---------- Game catalog ----------
const FLOP = ['bet', 'board3', 'bet', 'board1', 'bet', 'board1', 'bet'];
const FAMILIES = {
  draw3: { steps: ['bet', 'draw', 'bet', 'draw', 'bet', 'draw', 'bet'], bigFrom: 2, blinds: true,
    rounds: ['Pre-draw', 'After draw 1', 'After draw 2', 'After draw 3'], draws: ['Draw 1', 'Draw 2', 'Draw 3'] },
  draw1: { steps: ['bet', 'draw', 'bet'], bigFrom: 1, blinds: true, rounds: ['Pre-draw', 'After the draw'], draws: ['Draw'] },
  stud: { steps: ['bet', 'up', 'bet', 'up', 'bet', 'up', 'bet', 'down', 'bet'], bigFrom: 2, blinds: false, deal: ['down', 'down', 'up'],
    rounds: ['3rd street', '4th street', '5th street', '6th street', '7th street'], draws: [] },
  stud5: { steps: ['bet', 'up', 'bet', 'up', 'bet', 'up', 'bet'], bigFrom: 2, blinds: false, deal: ['down', 'up'],
    rounds: ['2nd street', '3rd street', '4th street', '5th street'], draws: [] },
  flop: { steps: FLOP, bigFrom: 2, blinds: true, rounds: ['Preflop', 'Flop', 'Turn', 'River'], draws: [] },
  drawmaha: { steps: ['bet', 'board3', 'bet', 'draw', 'board1', 'bet', 'board1', 'bet'], bigFrom: 2, blinds: true,
    rounds: ['Preflop', 'Flop', 'Turn', 'River'], draws: ['Draw'] },
};
const g = (name, group, family, dims, def, extra = {}) => ({ name, group, family, dims, def, ...extra });
const GAMES = {
  // Triple draw
  badugi: g('Badugi', 'Triple Draw', 'draw3', ['badugi'], 'limit', { cards: 4, desc: 'Four cards, three draws. Best hand has four different suits and ranks; aces low.' }),
  td27: g('2-7 Triple Draw', 'Triple Draw', 'draw3', ['low27'], 'limit', { cards: 5, desc: 'Five cards, three draws. Lowest hand wins; aces high, straights and flushes count.' }),
  a5td: g('A-5 Triple Draw', 'Triple Draw', 'draw3', ['lowA5'], 'limit', { cards: 5, desc: 'Five cards, three draws. Lowest hand wins; aces low, straights and flushes ignored. A-2-3-4-5 is the nuts.' }),
  badeucy: g('Badeucy', 'Triple Draw', 'draw3', ['badugi', 'low27'], 'limit', { cards: 5, desc: 'Five cards, three draws. Split between the best badugi (any four cards) and the best 2-7 low.' }),
  badacey: g('Badacey', 'Triple Draw', 'draw3', ['badugi', 'lowA5'], 'limit', { cards: 5, desc: 'Five cards, three draws. Split between the best badugi and the best A-5 low.' }),
  hidugi: g('Hidugi', 'Triple Draw', 'draw3', ['hidugi'], 'limit', { cards: 4, desc: 'Badugi in reverse: the highest badugi wins. K-Q-J-T of four suits is the nuts; aces low.' }),
  badugihl: g('Badugi Hi-Lo', 'Triple Draw', 'draw3', ['hidugi', 'badugi'], 'limit', { cards: 4, desc: 'House game: four-card triple draw split between the highest badugi (Hidugi) and the lowest (Badugi).' }),
  archie: g('Archie', 'Triple Draw', 'draw3', ['high99', 'low6'], 'limit', { cards: 5, fallbackDim: 'high', desc: 'Five-card triple draw hi-lo. High needs a pair of 9s or better, low needs an A-5 six-low or better. If nobody qualifies either way, the best high hand takes it all.' }),
  // Single draw
  draw5: g('Five Card Draw', 'Single Draw', 'draw1', ['high'], 'no', { cards: 5, desc: 'Classic five-card draw: one draw, best high hand wins.' }),
  sd27: g('2-7 Single Draw', 'Single Draw', 'draw1', ['low27'], 'no', { cards: 5, desc: 'Five cards, one draw, lowest 2-7 hand wins.' }),
  a5sd: g('A-5 Single Draw', 'Single Draw', 'draw1', ['lowA5'], 'limit', { cards: 5, desc: 'California lowball without the joker: one draw, lowest A-5 hand wins.' }),
  sdbadugi: g('Single Draw Badugi', 'Single Draw', 'draw1', ['badugi'], 'pot', { cards: 4, desc: 'Badugi with just one draw.' }),
  sdbadeucy: g('Single Draw Badeucy', 'Single Draw', 'draw1', ['badugi', 'low27'], 'pot', { cards: 5, desc: 'Badeucy with one draw: badugi / 2-7 split.' }),
  sdbadacey: g('Single Draw Badacey', 'Single Draw', 'draw1', ['badugi', 'lowA5'], 'pot', { cards: 5, desc: 'Badacey with one draw: badugi / A-5 split.' }),
  // Stud
  stud: g('Seven Card Stud', 'Stud', 'stud', ['high'], 'limit', { bring: 'low', desc: 'Two down, one up, then three more up and one down. Best five-card high hand.' }),
  stud8: g('Stud Hi-Lo (8 or better)', 'Stud', 'stud', ['high', 'low8'], 'limit', { bring: 'low', show: 'high', desc: 'Seven card stud split between high and an A-5 low of 8 or better. No qualifying low: high scoops.' }),
  studhl: g('Stud Hi-Lo (no qualifier)', 'Stud', 'stud', ['high', 'lowA5'], 'limit', { bring: 'low', show: 'high', desc: 'Seven card stud split between the best high and the best A-5 low, no qualifier.' }),
  razz: g('Razz', 'Stud', 'stud', ['lowA5'], 'limit', { bring: 'highA5', desc: 'Seven card stud for the lowest A-5 hand. Aces low, straights and flushes ignored.' }),
  stud27: g('Stud 2-7', 'Stud', 'stud', ['low27'], 'limit', { bring: 'high', desc: 'Seven card stud for the lowest 2-7 hand. Aces high, straights and flushes count.' }),
  razzdugi: g('Razzdugi', 'Stud', 'stud', ['lowA5', 'studBadugi'], 'limit', { bring: 'highA5', desc: 'Seven card stud split between the best razz hand and the best badugi from your seven cards.' }),
  razzdugi27: g('2-7 Razzdugi', 'Stud', 'stud', ['low27', 'studBadugi'], 'limit', { bring: 'high', desc: 'Seven card stud split between the best 2-7 low and the best badugi from your seven cards.' }),
  archiestud: g('Archie Stud', 'Stud', 'stud', ['high99', 'low6'], 'limit', { bring: 'low', show: 'high', fallbackDim: 'high', desc: 'Stud hi-lo where high needs 9s or better and low needs a six-low. Nobody qualifies: best high takes all.' }),
  stud5: g('Five Card Stud', 'Stud', 'stud5', ['high'], 'limit', { bring: 'low', desc: 'One down, then four up. Best high hand.' }),
  stud5hl: g('Five Card Stud Hi-Lo', 'Stud', 'stud5', ['high', 'low8'], 'limit', { bring: 'low', show: 'high', desc: 'Five card stud split between high and an 8-or-better A-5 low.' }),
  // Hold'em
  holdem: g("Hold'em", "Hold'em", 'flop', ['high'], 'no', { cards: 2, desc: 'Texas hold\'em: two hole cards, five on the board, best five of seven.' }),
  holdem8: g("Hold'em Hi-Lo", "Hold'em", 'flop', ['high', 'low8'], 'limit', { cards: 2, desc: "Hold'em split between high and an 8-or-better A-5 low, using any five of seven." }),
  shortdeck: g('Short Deck', "Hold'em", 'flop', ['highShort'], 'no', { cards: 2, short: true, desc: "Hold'em with 6s through aces (36 cards). Flush beats full house, trips beat a straight, A-6-7-8-9 is a straight." }),
  pineapple: g('Pineapple', "Hold'em", 'flop', ['high'], 'no', { cards: 3, steps: ['bet', 'discard1', 'board3', 'bet', 'board1', 'bet', 'board1', 'bet'], desc: "Three hole cards; discard one after preflop betting, then play hold'em." }),
  crazypine: g('Crazy Pineapple', "Hold'em", 'flop', ['high'], 'no', { cards: 3, steps: ['bet', 'board3', 'bet', 'discard1', 'board1', 'bet', 'board1', 'bet'], desc: "Three hole cards; discard one after the flop betting, then play hold'em." }),
  lazypine: g('Lazy Pineapple', "Hold'em", 'flop', ['high'], 'no', { cards: 3, desc: 'Three hole cards, no discard: best five of your three plus the board.' }),
  irish: g('Irish', "Hold'em", 'flop', ['high'], 'pot', { cards: 4, steps: ['bet', 'board3', 'bet', 'discard2', 'board1', 'bet', 'board1', 'bet'], desc: "Four hole cards like Omaha; discard two after the flop betting, then play hold'em." }),
  holdem27: g("2-7 Hold'em", "Hold'em", 'flop', ['low27'], 'no', { cards: 2, desc: "Lowball hold'em: lowest 2-7 hand from any five of seven." }),
  holdemA5: g("Razz Hold'em", "Hold'em", 'flop', ['lowA5'], 'limit', { cards: 2, desc: "Lowball hold'em: lowest A-5 hand from any five of seven." }),
  // Omaha
  plo: g('Omaha', 'Omaha', 'flop', ['omahaHigh'], 'pot', { cards: 4, desc: 'Four hole cards; use exactly two with three from the board.' }),
  plo8: g('Omaha Hi-Lo', 'Omaha', 'flop', ['omahaHigh', 'omahaLow8'], 'pot', { cards: 4, desc: 'Omaha split between high and an 8-or-better low. No qualifying low: high scoops.' }),
  plo5: g('5-Card Omaha', 'Omaha', 'flop', ['omahaHigh'], 'pot', { cards: 5, desc: 'Omaha with five hole cards.' }),
  plo5_8: g('Big O (5-Card Omaha Hi-Lo)', 'Omaha', 'flop', ['omahaHigh', 'omahaLow8'], 'pot', { cards: 5, desc: 'Five-card Omaha Hi-Lo, 8 or better.' }),
  plo6: g('6-Card Omaha', 'Omaha', 'flop', ['omahaHigh'], 'pot', { cards: 6, fallback: 'plo5', desc: 'Omaha with six hole cards (five-card with eight players).' }),
  plo6_8: g('6-Card Omaha Hi-Lo', 'Omaha', 'flop', ['omahaHigh', 'omahaLow8'], 'pot', { cards: 6, fallback: 'plo5_8', desc: 'Six-card Omaha Hi-Lo, 8 or better.' }),
  courchevel: g('Courchevel', 'Omaha', 'flop', ['omahaHigh'], 'pot', { cards: 5, pre: ['board1'], steps: ['bet', 'board2', 'bet', 'board1', 'bet', 'board1', 'bet'], desc: 'Five-card Omaha where the first flop card is turned up before preflop betting.' }),
  courchevel8: g('Courchevel Hi-Lo', 'Omaha', 'flop', ['omahaHigh', 'omahaLow8'], 'pot', { cards: 5, pre: ['board1'], steps: ['bet', 'board2', 'bet', 'board1', 'bet', 'board1', 'bet'], desc: 'Courchevel split high / 8-or-better low.' }),
  // Double board
  dbplo: g('Double Board Omaha', 'Double Board', 'flop', ['omahaHighB1', 'omahaHighB2'], 'pot', { cards: 4, boards: 2, desc: 'Omaha with two boards; each board wins half the pot.' }),
  dbplo5: g('Double Board 5-Card Omaha', 'Double Board', 'flop', ['omahaHighB1', 'omahaHighB2'], 'pot', { cards: 5, boards: 2, desc: 'Five-card Omaha with two boards; each board wins half.' }),
  dbholdem: g("Double Board Hold'em", 'Double Board', 'flop', ['highB1', 'highB2'], 'no', { cards: 2, boards: 2, desc: "Hold'em with two boards; each board wins half." }),
  // Drawmaha
  drawmaha: g('Drawmaha', 'Drawmaha', 'drawmaha', ['omahaHigh', 'drawHigh'], 'pot', { cards: 5, desc: 'Five-card Omaha with one draw after the flop. Split: best Omaha high / best five-card high from your hand alone.' }),
  drawmaha27: g('Drawmaha 2-7', 'Drawmaha', 'drawmaha', ['omahaHigh', 'draw27'], 'pot', { cards: 5, desc: 'Drawmaha split: Omaha high / best 2-7 low from your hand alone.' }),
  drawmahaA5: g('Drawmaha A-5', 'Drawmaha', 'drawmaha', ['omahaHigh', 'drawA5'], 'pot', { cards: 5, desc: 'Drawmaha split: Omaha high / best A-5 low from your hand alone.' }),
  dramadugi: g('Dramadugi', 'Drawmaha', 'drawmaha', ['omahaHigh', 'badugi'], 'pot', { cards: 4, desc: 'Four-card Omaha with one draw after the flop. Split: Omaha high / best badugi from your hand.' }),
};
const STRUCT_NAMES = { limit: 'Limit', pot: 'Pot Limit', no: 'No Limit', potcap: 'Pot Limit (capped)', nocap: 'No Limit (capped)' };
const STRUCT_SHORT = { limit: 'Limit', pot: 'PL', no: 'NL', potcap: 'PL Cap', nocap: 'NL Cap' };
// The classic 10-game mix, each with its usual betting structure.
const TEN_GAME = [
  { game: 'holdem', structure: 'limit', name: "Limit Hold'em" },
  { game: 'plo8', structure: 'limit', name: 'Limit Omaha Hi-Lo' },
  { game: 'razz', structure: 'limit', name: 'Razz' },
  { game: 'stud', structure: 'limit', name: 'Seven Card Stud' },
  { game: 'stud8', structure: 'limit', name: 'Stud Hi-Lo' },
  { game: 'holdem', structure: 'no', name: "No-Limit Hold'em" },
  { game: 'plo', structure: 'pot', name: 'Pot-Limit Omaha' },
  { game: 'sd27', structure: 'no', name: 'No-Limit 2-7 Single Draw' },
  { game: 'td27', structure: 'limit', name: 'Limit 2-7 Triple Draw' },
  { game: 'badugi', structure: 'limit', name: 'Limit Badugi' },
];

// ---------- Pot splitting ----------
// contributions {seat: chips}; contenders: seats still in;
// evals {seat: [ {key,name}|null per dim ]}; order: seats starting left of the button.
// Returns [{amount, eligible, parts:[{dim, amount, winners, shares}]}]
function splitPots(contributions, contenders, evals, order, nDims, fallback) {
  const levels = [...new Set(Object.values(contributions).filter(v => v > 0))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  const byOrder = (a, b) => order.indexOf(a) - order.indexOf(b);
  for (const lvl of levels) {
    let amount = 0;
    for (const s in contributions) amount += Math.max(0, Math.min(contributions[s], lvl) - prev);
    prev = lvl;
    if (!amount) continue;
    let eligible = contenders.filter(s => contributions[s] >= lvl);
    if (!eligible.length) eligible = contenders.slice();
    // winners for each dimension
    const dimWinners = [];
    for (let d = 0; d < nDims; d++) {
      let best = null, winners = [];
      for (const s of eligible) {
        const e = evals[s][d];
        if (!e) continue;
        const c = best ? cmpKey(e.key, best) : -1;
        if (c < 0) { best = e.key; winners = [s]; } else if (c === 0) winners.push(s);
      }
      if (winners.length) dimWinners.push({ dim: d, winners: winners.sort(byOrder) });
    }
    if (!dimWinners.length && fallback) { // nobody qualified for anything (Archie): best fallback hand takes it
      let best = null, winners = [];
      for (const s of eligible) {
        const c = best ? cmpKey(fallback[s].key, best) : -1;
        if (c < 0) { best = fallback[s].key; winners = [s]; } else if (c === 0) winners.push(s);
      }
      dimWinners.push({ dim: -1, winners: winners.sort(byOrder) });
    }
    const parts = [];
    const n = dimWinners.length;
    let rest = amount;
    dimWinners.forEach((dw, i) => {
      const portion = i === n - 1 ? rest : Math.ceil(amount / n); // odd chip to the first (high) half
      rest -= portion;
      const shares = {};
      const each = Math.floor(portion / dw.winners.length);
      let odd = portion - each * dw.winners.length;
      for (const w of dw.winners) { shares[w] = each + (odd-- > 0 ? 1 : 0); }
      parts.push({ dim: dw.dim, amount: portion, winners: dw.winners, shares });
    });
    pots.push({ amount, eligible, parts });
  }
  return pots;
}

module.exports = {
  newDeck, shuffle, combos, cmpKey, rv, splitPots,
  evalHigh, evalHigh99, eval27, evalA5, evalLowQ, evalBadugi, evalHidugi, evalOmahaHigh, evalOmahaLow8,
  DIMS, FIVE_CARD_DIMS, GAMES, FAMILIES, STRUCT_NAMES, STRUCT_SHORT, TEN_GAME,
};
