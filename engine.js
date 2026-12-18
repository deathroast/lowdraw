// Pure rules: deck, hand evaluators, pot splitting. No I/O.
const crypto = require('crypto');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const rv = c => RANKS.indexOf(c[0]) + 2; // 2..14
const rankName = v => ({ 1: 'A', 10: 'T', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[v] || String(v));

function newDeck() {
  const d = [];
  for (const r of RANKS) for (const s of SUITS) d.push(r + s);
  return shuffle(d);
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Lower key is better, for both games.
function cmpKey(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? -1, y = b[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}

// Badugi: best subset with distinct suits and ranks; more cards beats fewer,
// then lowest highest-card wins. Aces are low.
function evalBadugi(cards) {
  let best = null;
  for (let m = 1; m < 1 << cards.length; m++) {
    const sub = cards.filter((_, i) => m & (1 << i));
    if (new Set(sub.map(c => c[1])).size !== sub.length) continue;
    if (new Set(sub.map(c => c[0])).size !== sub.length) continue;
    const vals = sub.map(c => (rv(c) === 14 ? 1 : rv(c))).sort((a, b) => b - a);
    const key = [4 - sub.length, ...vals];
    if (!best || cmpKey(key, best.key) < 0) best = { key, vals, used: sub };
  }
  const n = best.vals.length;
  const label = n === 4 ? 'Badugi' : `${n}-card`;
  return { key: best.key, name: `${label} ${best.vals.map(rankName).join('-')}`, used: best.used };
}

// 2-7 lowball: worst traditional poker hand wins. Aces high only,
// straights and flushes count against you, A-2-3-4-5 is not a straight.
function eval27(cards) {
  const vals = cards.map(rv);
  const counts = {};
  vals.forEach(v => (counts[v] = (counts[v] || 0) + 1));
  const groups = Object.entries(counts).map(([v, c]) => [+v, c])
    .sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const flush = new Set(cards.map(c => c[1])).size === 1;
  const sorted = [...vals].sort((a, b) => b - a);
  const straight = groups.length === 5 && sorted[0] - sorted[4] === 4;
  let cat;
  if (straight && flush) cat = 8;
  else if (groups[0][1] === 4) cat = 7;
  else if (groups[0][1] === 3 && groups[1][1] === 2) cat = 6;
  else if (flush) cat = 5;
  else if (straight) cat = 4;
  else if (groups[0][1] === 3) cat = 3;
  else if (groups[0][1] === 2 && groups[1][1] === 2) cat = 2;
  else if (groups[0][1] === 2) cat = 1;
  else cat = 0;
  const tb = groups.map(g => g[0]);
  const N = v => rankName(v);
  const P = v => N(v) + 's';
  const names = [
    () => sorted.map(N).join('-'),
    () => `Pair of ${P(tb[0])}`,
    () => `Two pair, ${P(tb[0])} and ${P(tb[1])}`,
    () => `Three ${P(tb[0])}`,
    () => `Straight, ${N(sorted[0])} high`,
    () => `Flush, ${sorted.map(N).join('-')}`,
    () => `Full house, ${P(tb[0])} over ${P(tb[1])}`,
    () => `Four ${P(tb[0])}`,
    () => `Straight flush, ${N(sorted[0])} high`,
  ];
  return { key: [cat, ...tb], name: names[cat](), used: cards };
}

const VARIANTS = {
  badugi: { name: 'Badugi', cards: 4, evaluate: evalBadugi },
  td27: { name: '2-7 Triple Draw', cards: 5, evaluate: eval27 },
};

// contributions: {seat: amount}; contenders: seats still in; evals: {seat: key}
// orderFromButton: seats starting left of the button (for odd chips).
// Returns [{amount, winners:[seat], shares:{seat:amt}}]
function splitPots(contributions, contenders, evals, orderFromButton) {
  const levels = [...new Set(Object.values(contributions).filter(v => v > 0))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const lvl of levels) {
    let amount = 0;
    for (const s in contributions) amount += Math.max(0, Math.min(contributions[s], lvl) - prev);
    const eligible = contenders.filter(s => contributions[s] >= lvl);
    prev = lvl;
    if (!amount) continue;
    if (!eligible.length) { // everyone who reached this level folded: give to best remaining
      eligible.push(...contenders);
    }
    let best = null, winners = [];
    for (const s of eligible) {
      const c = best ? cmpKey(evals[s], best) : -1;
      if (c < 0) { best = evals[s]; winners = [s]; } else if (c === 0) winners.push(s);
    }
    winners.sort((a, b) => orderFromButton.indexOf(a) - orderFromButton.indexOf(b));
    const shares = {};
    const each = Math.floor(amount / winners.length);
    let odd = amount - each * winners.length;
    for (const w of winners) { shares[w] = each + (odd > 0 ? 1 : 0); odd--; }
    // merge with previous pot if same winners/eligibility (keeps display tidy)
    const last = pots[pots.length - 1];
    if (last && last.eligible.length === eligible.length && last.winners.join() === winners.join()) {
      last.amount += amount;
      for (const w in shares) last.shares[w] = (last.shares[w] || 0) + shares[w];
    } else pots.push({ amount, winners, shares, eligible });
  }
  return pots;
}

module.exports = { newDeck, shuffle, evalBadugi, eval27, cmpKey, splitPots, VARIANTS, rv };
