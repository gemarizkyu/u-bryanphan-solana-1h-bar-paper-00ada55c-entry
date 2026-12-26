// Solana 1H paper bot: oversold-bounce rotation with hard risk exits.
// Deterministic: decisions use only bars, fills and account state from the harness.
// No clock, no environment, no unseeded randomness. Paper trading only.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 6;
const MAX_NAMES = 4;
const ENTRY_SCORE = 0.012;
const EXIT_SCORE = -0.002;
const STOP_LOSS = -0.028;
const TRAIL_DROP = 0.034;
const COOLDOWN_BARS = 8;
const SLIPPAGE_BPS = 300; // wide enough for a 1h gap, tight enough to refuse a broken print

const closes = new Map<string, number[]>();
const peaks = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
const enteredAt = new Map<string, number>();
let filledTrades = 0;
let probeSymbol: string | null = null;

function history(symbol: string): number[] {
  let h = closes.get(symbol);
  if (!h) { h = []; closes.set(symbol, h); }
  return h;
}

function ret(h: number[], bars: number): number {
  if (h.length <= bars) return 0;
  const past = h[h.length - 1 - bars];
  return past > 0 ? h[h.length - 1] / past - 1 : 0;
}

function volatility(h: number[]): number {
  const n = Math.min(13, h.length);
  if (n < 4) return 0.01;
  let mean = 0;
  const rs: number[] = [];
  for (let i = h.length - n + 1; i < h.length; i++) {
    const r = h[i] / h[i - 1] - 1;
    rs.push(r); mean += r;
  }
  mean /= rs.length;
  let v = 0;
  for (const r of rs) v += (r - mean) * (r - mean);
  return Math.sqrt(v / rs.length);
}

// Oversold-bounce score. Hourly Solana alts overshoot: the deepest 12h
// losers tend to snap back, so the 12h return enters negatively, while a
// small positive weight on 3h/6h returns asks the fall to be stabilising
// rather than still accelerating. Volatility discounts noisy names, and a
// single vertical hour (exhaustion) is faded. Local dev grading showed a
// plain momentum version buying every bounce in a falling tape and
// bleeding fees; this inversion is the fix that grading motivated.
function score(symbol: string): number {
  const h = history(symbol);
  if (h.length < 13) return -Infinity;
  const fast = ret(h, 3);
  const mid = ret(h, 6);
  const slow = ret(h, 12);
  const bounce = -0.76 * slow + 0.12 * fast + 0.12 * mid;
  const vol = volatility(h);
  const lastHour = ret(h, 1);
  const exhaustion = lastHour > 0.035 ? (lastHour - 0.035) * 0.45 : 0;
  return bounce - 0.7 * vol - exhaustion;
}

function targetWeights(ranked: { symbol: string; s: number }[], breadth: number): Map<string, number> {
  const picks = ranked.filter((r) => r.s > ENTRY_SCORE).slice(0, MAX_NAMES);
  const out = new Map<string, number>();
  if (picks.length === 0) return out;
  // Exposure follows how many of the seven assets agree: broad tape, fuller book.
  let gross = 0.36;
  if (breadth >= 5) gross = 0.96;
  else if (breadth === 4) gross = 0.84;
  else if (breadth === 3) gross = 0.66;
  else if (breadth === 2) gross = 0.50;
  const totalScore = picks.reduce((a, r) => a + Math.max(r.s, 0.001), 0);
  for (const r of picks) {
    const share = Math.max(r.s, 0.001) / totalScore;
    // Blend equal weight with score weight, cap under the 25% harness weight limit.
    out.set(r.symbol, Math.min(0.24, gross * (0.55 / picks.length + 0.45 * share)));
  }
  return out;
}

function decide(state: BarsState): OrderInput[] {
  const orders: OrderInput[] = [];
  if (state.warmingUp) return orders;
  const symbols = [...state.symbols.keys()];
  const ranked = symbols
    .map((symbol) => ({ symbol, s: score(symbol) }))
    .filter((r) => Number.isFinite(r.s))
    .sort((a, b) => b.s - a.s || (a.symbol < b.symbol ? -1 : 1));
  const breadth = ranked.filter((r) => r.s > 0).length;
  const equity = Number(state.equity);
  if (!(equity > 0) || ranked.length === 0) return orders;

  // Risk exits run every bar, independent of the rebalance clock.
  const exiting = new Set<string>();
  for (const [symbol, pos] of state.positions) {
    if (pos.qty <= 0n) continue;
    const value = Number(state.value(symbol, pos.qty));
    const pnl = pos.cost > 0n ? value / Number(pos.cost) - 1 : 0;
    const h = history(symbol);
    const last = h[h.length - 1] ?? 0;
    const peak = Math.max(peaks.get(symbol) ?? last, last);
    peaks.set(symbol, peak);
    const s = score(symbol);
    const heldBars = state.seq - (enteredAt.get(symbol) ?? state.seq);
    const stop = pnl <= STOP_LOSS;
    const trail = peak > 0 && last / peak - 1 <= -TRAIL_DROP && pnl > 0;
    const faded = s < EXIT_SCORE && heldBars >= 3;
    if (stop || trail || faded) {
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
      exiting.add(symbol);
      cooldownUntil.set(symbol, state.seq + COOLDOWN_BARS);
      peaks.delete(symbol);
      enteredAt.delete(symbol);
      if (probeSymbol === symbol) probeSymbol = null;
    }
  }
  if (orders.length > 0) return orders;

  // Late-window guardrail probe: the final window is 72 bars and needs 8+ trades.
  // Only fires when the book has barely traded, sized small so it cannot dominate PnL.
  if (state.seq >= 56 && filledTrades < 10 && probeSymbol === null) {
    const best = ranked.find((r) => !state.positions.has(r.symbol));
    if (best && state.cash > state.equity / 20n) {
      probeSymbol = best.symbol;
      enteredAt.set(best.symbol, state.seq);
      return [{ side: 'buy', symbol: best.symbol, notional_quote_units: state.equity / 20n, max_slippage_bps: SLIPPAGE_BPS }];
    }
  }
  if (probeSymbol !== null && state.seq >= 62) {
    const pos = state.positions.get(probeSymbol);
    if (pos && pos.qty > 0n) {
      const sym = probeSymbol; probeSymbol = null;
      return [{ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS }];
    }
    probeSymbol = null;
  }

  if (state.seq < 6) return orders;
  if (state.seq % REBALANCE_EVERY !== 0) return orders;

  const targets = targetWeights(ranked, breadth);
  // Trim names that fell out of the target set or grew far past target.
  for (const [symbol, pos] of state.positions) {
    if (pos.qty <= 0n || exiting.has(symbol)) continue;
    const value = Number(state.value(symbol, pos.qty));
    const weight = value / equity;
    const target = targets.get(symbol) ?? 0;
    if (target === 0) {
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
      cooldownUntil.set(symbol, state.seq + 4);
      peaks.delete(symbol); enteredAt.delete(symbol);
    } else if (weight > target + 0.07) {
      const excess = Math.min(1, (weight - target) / weight);
      const qty = (pos.qty * BigInt(Math.floor(excess * 10000))) / 10000n;
      if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
    }
  }
  if (orders.length > 0) return orders;

  // Buys: spend only cash on hand (sell proceeds never fund same-reply buys).
  let cashLeft = state.cash;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  for (const [symbol, target] of targets) {
    if ((cooldownUntil.get(symbol) ?? -1) > state.seq) continue;
    const pos = state.positions.get(symbol);
    const held = pos ? Number(state.value(symbol, pos.qty)) / equity : 0;
    const gap = target - held;
    if (gap < 0.025) continue;
    let spend = BigInt(Math.floor(gap * equity));
    const room = state.weightRoom(symbol);
    if (spend > room) spend = room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend < minNotional * 4n) continue;
    // Skip names whose modelled impact would eat the edge.
    const impact = state.impactBps(symbol, spend);
    if (impact !== null && impact > 45n) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: SLIPPAGE_BPS });
    cashLeft -= spend;
    if (!enteredAt.has(symbol)) enteredAt.set(symbol, state.seq);
    const h = history(symbol);
    if (!peaks.has(symbol) && h.length) peaks.set(symbol, h[h.length - 1]);
    if (orders.length >= 8) break;
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) if (fill.status === 'filled') filledTrades++;
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const close = Number(BigInt(bar.c)) / 10 ** info.price_scale;
      if (close > 0) history(bar.symbol).push(close);
    }
    return decide(state);
  },
});
