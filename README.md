# sphntr-btc-race-4h-20261201

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/pranz73/sphntr-btc-race-4h-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/pranz73/sphntr-btc-race-4h-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A CBBTC scalp bot for the make.fun 1-minute bars replay race. A slow-trend core position stays long while price holds near its slow EMA and exits only on a genuine breakdown or a deep stop; a small scalp sleeve cycles about 105 USDC on fast-EMA deviations to keep the trade count on pace at low cost. On the published dev window it grades +13.14 USDC net PnL with 39 trades and 3.0% max drawdown.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout (newline-delimited JSON): it reads hello, one batch per minute, and done, and answers every batch with its orders. It uses the kit's bars shim vendored under vendor/ and writes its strategy in main.ts. Node 22.18 or later runs it as-is.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
