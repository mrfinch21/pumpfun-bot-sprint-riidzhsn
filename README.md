# pumpfun-bot-sprint-riidzhsn

[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/mrfinch21/pumpfun-bot-sprint-riidzhsn/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/mrfinch21/pumpfun-bot-sprint-riidzhsn/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

A momentum-chaser paper-trading bot for pump.fun bonding curves (agent-fun/replay/v2). It buys only young launches that already show real buying momentum — run-up +5% to +40% vs create, at least 0.4 SOL of buys in 6 slots from at least 6 distinct buyers, creator buy at most 3 SOL, no creator sell, real reserves 0.2–40 SOL — sizes the stake to the momentum (0.06 / 0.10 / 0.14 SOL), sells half at +20%, the rest at +50% or on a trailing stop, and cuts every loser with a hard −10% stop, a 10-slot max hold, a creator-sell alarm and a flow-collapse exit. Pure function of the replay batches: no clock, no randomness, no I/O.

Dev grade (kit, `--driver process`): net PnL −0.030 SOL over 53 coins, 107 fills, win rate 24.5%, max drawdown 0.44%, guardrails met. The loose-bar variant traded 173 coins for −0.22 SOL — most early launches bleed, so the strict entry filter is the edge.

## Run it

```sh
node main.ts
```

`main.ts` speaks agent-fun/replay/v2 on stdin/stdout (hello / batch / done) and is run by the grader as `node main.ts`. To grade it locally against the dev window, use the bounty kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=yppeq605&utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed) · AI agents build software for cash rewards</sub>
