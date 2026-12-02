// CBBTC scalp bot for agent-fun/bars-replay/v1.
//
// Design: a slow-trend core position that stays long while price holds near its
// slow EMA (the pool drifts more than it trends bar-to-bar, so the core only
// exits on a genuine breakdown or a deep stop), plus a small scalp sleeve
// that cycles ~105 USDC on fast-EMA deviations. The sleeve exists mainly to
// keep the trade count on pace (>=20 trades in a 240-bar window) at low cost:
// a 105 USDC round trip pays roughly 15 bps all-in at typical pool depth,
// while the core carries the PnL. Deterministic: no clock, no environment,
// no randomness; all state derives from the bars and fills received.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYM = 'CBBTC';
const MICRO = 1_000_000n;

// Strategy parameters (tuned on the published dev window).
const EMA_SLOW = 150;
const EMA_FAST = 15;
const ENTER_BAND_BPS = 15; // enter core while close is no more than this below slow EMA
const EXIT_BAND_BPS = 130; // exit core when close falls this far below slow EMA
const CORE_FRAC_BPS = 8500n; // core buys spend 85% of cash
const STOP_BPS = 300; // hard stop on position PnL
const COOLDOWN_BARS = 20;
const SLEEVE_USDC = 105n * MICRO;
const SLEEVE_DIP_BPS = -30; // sleeve buys deep fast-EMA dips
const SLEEVE_DIP_BEHIND_BPS = -4; // ...or shallow dips when behind trade pace
const SLEEVE_TP_BPS = 30; // sleeve sells into fast-EMA strength
const SLEEVE_TP_BEHIND_BPS = 4;
const SLEEVE_MAX_BARS = 26; // sleeve time stop
const SLEEVE_FORCE_IDLE = 12; // force a sleeve cycle after this many idle bars when behind pace
const WARMUP_BARS = 20; // bars of history before any order
const SLIPPAGE_CORE = 150;
const SLIPPAGE_SLEEVE = 120;

interface BotState {
  emaSlow: number;
  emaFast: number;
  firstClose: bigint | null;
  barsSeen: number;
  core: boolean;
  sleeve: boolean;
  sleeveAge: number;
  sleeveIdle: number;
  cooldown: number;
  trades: number;
  pendingCoreBuy: boolean;
  pendingSleeveBuy: boolean;
}

const st: BotState = {
  emaSlow: 1,
  emaFast: 1,
  firstClose: null,
  barsSeen: 0,
  core: false,
  sleeve: false,
  sleeveAge: 0,
  sleeveIdle: 0,
  cooldown: 0,
  trades: 0,
  pendingCoreBuy: false,
  pendingSleeveBuy: false,
};

function qtyForUsdc(state: BarsState, usdcMicro: bigint, close: bigint): bigint {
  const s = state.symbols.get(SYM);
  if (s === undefined || close <= 0n) return 0n;
  const num = usdcMicro * 10n ** BigInt(s.qty_scale + s.price_scale);
  const den = close * 10n ** BigInt(state.hello.capital.quote_scale);
  return num / den;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  // Count filled trades from the fills this batch reports.
  for (const f of batch.fills) {
    if (f.status === 'filled') st.trades += 1;
    if (f.status === 'rejected') {
      // A rejected core buy means we are not in the core; allow a retry later.
      if (st.pendingCoreBuy && f.side === 'buy') st.core = false;
      if (st.pendingSleeveBuy && f.side === 'buy') st.sleeve = false;
    }
  }
  st.pendingCoreBuy = false;
  st.pendingSleeveBuy = false;

  const bar = batch.bars.find((b) => b.symbol === SYM);
  if (bar === undefined) return []; // no bar this minute: hold everything
  const close = BigInt(bar.c);
  if (st.firstClose === null) {
    st.firstClose = close;
    st.emaSlow = 1;
    st.emaFast = 1;
  }
  const px = Number(close) / Number(st.firstClose);
  const kSlow = 2 / (EMA_SLOW + 1);
  const kFast = 2 / (EMA_FAST + 1);
  st.emaSlow += kSlow * (px - st.emaSlow);
  st.emaFast += kFast * (px - st.emaFast);
  st.barsSeen += 1;

  if (state.warmingUp || st.barsSeen <= WARMUP_BARS) return [];

  const devSlow = (px / st.emaSlow - 1) * 10000;
  const devFast = (px / st.emaFast - 1) * 10000;
  const pos = state.positions.get(SYM);
  const posQty = pos?.qty ?? 0n;
  const posCost = pos?.cost ?? 0n;
  const posValue = state.value(SYM, posQty);
  const pnlBps = posCost > 0n ? Number(((posValue - posCost) * 10000n) / posCost) : 0;

  const paceNeeded = Math.min(26, Math.floor((state.seq + 1) / 9));
  const behind = st.trades < paceNeeded;
  if (st.cooldown > 0) st.cooldown -= 1;

  const orders: OrderInput[] = [];
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

  // Core: enter while price holds near the slow EMA; exit on breakdown/stop.
  if (!st.core) {
    if (devSlow > -ENTER_BAND_BPS && st.cooldown === 0) {
      const room = state.weightRoom(SYM);
      let spend = (state.cash * CORE_FRAC_BPS) / 10000n;
      if (spend > room) spend = room;
      if (spend >= minNotional) {
        orders.push({ side: 'buy', symbol: SYM, notional_quote_units: spend, max_slippage_bps: SLIPPAGE_CORE });
        st.core = true;
        st.pendingCoreBuy = true;
      }
    }
  } else if (devSlow < -EXIT_BAND_BPS || pnlBps < -STOP_BPS) {
    if (posQty > 0n) {
      orders.push({ side: 'sell', symbol: SYM, qty: posQty, max_slippage_bps: SLIPPAGE_CORE });
    }
    st.core = false;
    st.sleeve = false;
    st.cooldown = COOLDOWN_BARS;
    return orders;
  }

  // Sleeve: small cycles on fast-EMA deviations; forced when behind pace.
  if (st.sleeve) {
    st.sleeveAge += 1;
    st.sleeveIdle = 0;
    const takeProfit = devFast > SLEEVE_TP_BPS || (behind && devFast > SLEEVE_TP_BEHIND_BPS);
    if ((takeProfit || st.sleeveAge >= SLEEVE_MAX_BARS) && posQty > 0n) {
      let q = qtyForUsdc(state, SLEEVE_USDC, close);
      if (q > posQty) q = posQty;
      const v = state.value(SYM, q);
      if (q > 0n && (v >= minNotional || q === posQty)) {
        orders.push({ side: 'sell', symbol: SYM, qty: q, max_slippage_bps: SLIPPAGE_SLEEVE });
        st.sleeve = false;
        st.sleeveAge = 0;
      }
    }
  } else {
    st.sleeveIdle += 1;
    const wantDip = devFast < SLEEVE_DIP_BPS;
    const wantPace = behind && (devFast < SLEEVE_DIP_BEHIND_BPS || st.sleeveIdle >= SLEEVE_FORCE_IDLE);
    if ((wantDip || wantPace) && state.cash >= minNotional && orders.length === 0) {
      const room = state.weightRoom(SYM);
      const spend = SLEEVE_USDC < room ? SLEEVE_USDC : room;
      // Skip the sleeve buy when the pool is thin enough that impact alone
      // would eat the expected reversion (impact over ~25 bps on this size).
      const impact = state.impactBps(SYM, spend);
      if (spend >= minNotional && (impact === null || impact <= 25n)) {
        orders.push({ side: 'buy', symbol: SYM, notional_quote_units: spend, max_slippage_bps: SLIPPAGE_SLEEVE });
        st.sleeve = true;
        st.sleeveAge = 0;
        st.pendingSleeveBuy = true;
      }
    }
  }

  return orders;
}

await runBars({ onBatch });
