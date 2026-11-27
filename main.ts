// Momentum chaser for agent-fun/replay/v2 (pump.fun bonding curves).
// Fresh strategy written for the Pump.fun Bot Sprint bounty: ride coins that
// already show real buying momentum in their first slots, size the stake to
// the strength of that momentum, and leave in stages — half at +20%, the rest
// at +50% or on a trailing stop — while a hard -10% stop, a 10-slot cap, a
// creator-sell alarm and a flow-collapse exit cut every loser short.
// The entry bar is deliberately strict (run-up +5%..+40%, >= 0.4 SOL of buys
// in 6 slots from >= 6 distinct buyers): on the dev window the loose bar
// traded 173 coins for -0.22 SOL, the strict bar 53 coins for -0.03 SOL —
// most early launches bleed, so the filter, not the exits, is the edge.
// Pure function of the batches it is fed: no clock, no randomness, no I/O.
// The hello carries the capital, caps and seed; each batch carries the slot,
// its events, marks and fills; onBatch answers with the orders for that slot.

import { runBot, BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

// ---- sizing (lamports) -------------------------------------------------
const STAKE_BASE = 60_000_000n; // 0.06 SOL: ordinary momentum
const STAKE_STRONG = 100_000_000n; // 0.10 SOL: run-up >= +5% or >= 6 buyers
const STAKE_HOT = 140_000_000n; // 0.14 SOL: run-up >= +15% and >= 8 buyers
const MIN_STAKE = 10_000_000n; // 0.01 SOL: a buy below this never counts toward the 20-coin bar
const CASH_RESERVE = 500_000_000n; // 0.5 SOL kept free at all times
const SLIPPAGE_BPS = 500;

// ---- entry filter ------------------------------------------------------
// Run-up is a price RATIO in bps: 10_000 = flat vs create, 11_500 = +15%,
// 16_000 = +60%. (Batches are sparse — most slots carry no events — so all
// windows below are in slots, the clock the harness itself uses for latency,
// marks and fills; a hot coin's create and first trades cluster in nearby
// slots, which is what keeps these windows reachable.)
const ENTRY_AGE_MAX = 8; // slots since CreateEvent
const MIN_TRADES = 5;
const RUNUP_MIN_BPS = 10_500; // +5% vs create price
const RUNUP_MAX_BPS = 14_000; // +40% vs create price
const FLOW_WINDOW = 6; // slots of recent flow
const MIN_BUY_FLOW = 400_000_000n; // 0.4 SOL of buys inside the window
const MIN_BUYERS = 6; // distinct non-creator buyers inside the window
const MAX_DEV_BUY = 3_000_000_000n; // 3 SOL: creator may not have bought more
const REAL_SOL_MIN = 200_000_000n; // 0.2 SOL of real reserves
const REAL_SOL_MAX = 40_000_000_000n; // 40 SOL
const BUYS_PER_BATCH = 2; // pace entries so one hot slot cannot eat the book

// ---- exits -------------------------------------------------------------
const TP1_BPS = 12_000; // +20%: sell half
const TP2_BPS = 15_000; // +50%: sell the rest
const TRAIL_ARM_BPS = 12_000; // trailing stop arms once the peak hits +20%
const TRAIL_DROP_BPS = 1_200; // ...and fires after a 12-point retrace from the peak
const STOP_BPS = 9_000; // -10%: hard stop, sell all
const MAX_HOLD = 10; // slots from the buy fill
const FLOW_EXIT_NET = -400_000_000n; // -0.4 SOL net flow while underwater: leave

const FEE_BPS = 125n; // protocol 95 + creator 30, charged on the sell side
const STALE_SLOTS = 40; // forget a coin this long after its last trade

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createdSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  complete: boolean;
  lastTradeSlot: number;
  ticks: Tick[];
  buyers: Set<Pubkey>;
  done: boolean; // fully exited once: never re-enter this coin
  enteredSlot: number; // slot the buy filled, -1 while flat
  peakBps: number; // best value-vs-cost in bps while held, -1 while flat
  tp1Taken: boolean; // the +25% half-sell already fired
}

const book = new Map<Pubkey, Coin>();

/** Price now vs price at create, in bps (10_000 = flat). */
function runupBps(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint): number {
  if (vt <= 0n || vt0 <= 0n || vq0 <= 0n) return 10_000;
  return Number((vq * vt0 * 10_000n) / (vt * vq0));
}

/** What selling `tokens` against (vq, vt) pays after curve fees. */
function quoteOut(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Net SOL flow and distinct non-creator buyers over the last FLOW_WINDOW slots. */
function windowFlow(c: Coin, slot: number): { net: bigint; buyFlow: bigint; buyers: number } {
  const from = slot - FLOW_WINDOW;
  while (c.ticks.length > 0 && c.ticks[0]!.slot <= from) c.ticks.shift();
  let net = 0n;
  let buyFlow = 0n;
  const buyers = new Set<Pubkey>();
  for (const t of c.ticks) {
    if (t.buy) {
      net += t.sol;
      buyFlow += t.sol;
      if (t.user !== c.creator) buyers.add(t.user);
    } else {
      net -= t.sol;
    }
  }
  return { net, buyFlow, buyers: buyers.size };
}

function ingest(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      if (!book.has(e.mint)) {
        book.set(e.mint, {
          mint: e.mint,
          createdSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          devSold: false,
          complete: false,
          lastTradeSlot: e.slot,
          ticks: [],
          buyers: new Set(),
          done: false,
          enteredSlot: -1,
          peakBps: -1,
          tp1Taken: false,
        });
      }
    } else if (e.event === 'TradeEvent') {
      const c = book.get(e.mint);
      if (c === undefined) continue; // no known create: cannot price the run-up
      const sol = BigInt(e.sol_amount);
      c.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
      if (e.is_buy) {
        if (e.user === c.creator) c.devBuy += sol;
        else c.buyers.add(e.user);
      } else if (e.user === c.creator) {
        c.devSold = true;
      }
      c.lastTradeSlot = e.slot;
    } else {
      const c = book.get(e.mint);
      if (c !== undefined) c.complete = true;
    }
  }
  // Prune stale, unheld coins so the book stays bounded.
  for (const [mint, c] of book) {
    if (c.enteredSlot < 0 && c.lastTradeSlot < batch.slot - STALE_SLOTS && c.createdSlot < batch.slot - STALE_SLOTS) {
      book.delete(mint);
    } else if (c.ticks.length > 0) {
      const keepFrom = batch.slot - FLOW_WINDOW - 6;
      while (c.ticks.length > 0 && c.ticks[0]!.slot <= keepFrom) c.ticks.shift();
    }
  }
}

function foldFills(batch: Batch): void {
  for (const f of batch.fills) {
    if (f.status !== 'filled' || f.side !== 'buy') continue;
    const c = book.get(f.mint);
    if (c !== undefined) c.enteredSlot = f.slot;
  }
}

function decideExits(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, pos] of state.positions) {
    const curve = state.curves.get(mint);
    const c = book.get(mint);
    if (curve === undefined || curve.complete || c === undefined) continue;
    const value = quoteOut(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (pos.cost_lamports <= 0n) continue;
    const ratio = Number((value * 10_000n) / pos.cost_lamports);
    if (c.enteredSlot < 0) c.enteredSlot = batch.slot; // first sight of the fill
    if (ratio > c.peakBps) c.peakBps = ratio;
    const age = batch.slot - c.enteredSlot;
    const flow = windowFlow(c, batch.slot);

    let sell: bigint | null = null;
    if (c.devSold) sell = pos.token_amount; // creator sold after we bought: out now
    else if (ratio <= STOP_BPS) sell = pos.token_amount; // hard stop -10%
    else if (age >= MAX_HOLD) sell = pos.token_amount; // never hold past 10 slots
    else if (ratio >= TP2_BPS) sell = pos.token_amount; // +50%: take the rest
    else if (ratio >= TP1_BPS && !c.tp1Taken) {
      sell = pos.token_amount / 2n; // +20%: bank half, let half run
      c.tp1Taken = true;
    } else if (c.peakBps >= TRAIL_ARM_BPS && ratio <= c.peakBps - TRAIL_DROP_BPS) {
      sell = pos.token_amount; // trailed off the peak
    } else if (ratio < 10_000 && flow.net <= FLOW_EXIT_NET) {
      sell = pos.token_amount; // flow collapsed while underwater
    }
    if (sell !== null && sell > 0n) {
      if (sell === pos.token_amount) c.done = true;
      orders.push({ side: 'sell', mint, token_amount: sell, max_slippage_bps: SLIPPAGE_BPS });
    }
  }
  // A closed position forgets its peak so a later re-entry (never, see done) starts clean.
  for (const c of book.values()) {
    if (c.enteredSlot >= 0 && !state.positions.has(c.mint)) {
      c.enteredSlot = -1;
      c.peakBps = -1;
      c.tp1Taken = false;
    }
  }
  return orders;
}

function decideEntries(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const maxPositions = state.hello.caps.max_open_positions;
  const pendingBuys = new Set<Pubkey>();
  for (const p of state.pending.values()) if (p.order.side === 'buy') pendingBuys.add(p.order.mint);

  interface Candidate {
    mint: Pubkey;
    stake: bigint;
    buyFlow: bigint;
  }
  const candidates: Candidate[] = [];
  for (const c of book.values()) {
    if (c.done || c.complete) continue;
    if (state.positions.has(c.mint) || pendingBuys.has(c.mint)) continue;
    const age = batch.slot - c.createdSlot;
    if (age < 1 || age > ENTRY_AGE_MAX) continue;
    if (c.lastTradeSlot < batch.slot - 2) continue; // needs fresh activity
    const curve = state.curves.get(c.mint);
    if (curve === undefined || curve.complete || curve.trades < MIN_TRADES) continue;
    if (c.devSold || c.devBuy > MAX_DEV_BUY) continue;
    const realSol = curve.real_quote_reserves;
    if (realSol < REAL_SOL_MIN || realSol > REAL_SOL_MAX) continue;
    const runup = runupBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.vq0, c.vt0);
    if (runup < RUNUP_MIN_BPS || runup > RUNUP_MAX_BPS) continue;
    const flow = windowFlow(c, batch.slot);
    if (flow.buyFlow < MIN_BUY_FLOW || flow.buyers < MIN_BUYERS) continue;
    let stake = STAKE_BASE;
    if (runup >= 11_500 && flow.buyers >= 8) stake = STAKE_HOT;
    else if (runup >= 10_500 || flow.buyers >= 6) stake = STAKE_STRONG;
    candidates.push({ mint: c.mint, stake, buyFlow: flow.buyFlow });
  }

  // Strongest flow first; mint breaks ties so the choice is deterministic.
  candidates.sort((a, b) => (a.buyFlow > b.buyFlow ? -1 : a.buyFlow < b.buyFlow ? 1 : a.mint < b.mint ? -1 : 1));
  for (const cand of candidates) {
    if (orders.length >= BUYS_PER_BATCH) break;
    if (state.committedPositionCount() + orders.length >= maxPositions) break;
    const cap = state.maxBuyLamports(cand.mint);
    let size = cand.stake < cap ? cand.stake : cap;
    const free = state.freeCashLamports() - CASH_RESERVE;
    if (size > free) size = free;
    if (size < MIN_STAKE) continue;
    orders.push({ side: 'buy', mint: cand.mint, quote_lamports: size, max_slippage_bps: SLIPPAGE_BPS });
  }
  return orders;
}

await runBot({
  onHello(state) {
    console.error(
      `momentum-chaser live: capital ${state.hello.capital.lamports} lamports, ` +
        `max ${state.hello.caps.max_open_positions} positions, latency ${state.hello.latency_slots} slots`,
    );
  },
  onBatch(state, batch) {
    ingest(batch);
    foldFills(batch);
    const orders = [...decideExits(state, batch), ...decideEntries(state, batch)];
    return orders;
  },
});
