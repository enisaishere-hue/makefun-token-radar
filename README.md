# Token Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/enisaishere-hue/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/enisaishere-hue/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar: it reads a frozen DefiLlama protocol snapshot (2026-11-14, 758
protocols), ranks the pre-token protocols by an implied value, and gives every ranked
protocol an 8-step farm plan with costs and times. The dashboard is a static dark page —
sortable, filterable by category, chain and TVL band, with a detail view for every protocol.

## The value model (radar-2)

Implied value follows only from the snapshot's own figures — TVL, seven-day growth, age
with no token, and chain count. No protocol name is special-cased.

```
implied = round( tvl_usd ^ 0.8 x 0.5
  x (1 + clamp(change_7d, -50, 150) / 100 x 0.6)
  x (0.7 + min(age_days, 1460) / 1460 x 0.3)
  x (1 + 0.05 x min(chains - 1, 4)) )
```

- **TVL enters as a power law (tvl^0.8), not a straight multiple.** Doubling size lifts value
  by less than double, so a fast-growing mid-size protocol can outrank a stagnant giant. A
  straight multiple would rank the board by TVL alone.
- **Growth** is the 7-day TVL change, clamped to -50%..+150%, worth up to +90% / -30%.
- **Maturity** is the time since the protocol was first listed — the best record of how long
  it has run with no token — worth 0.7..1.0. Unknown age uses 365 days.
- **Breadth** adds 5% per extra chain, capped at +20%.

The board covers all 40 watchlist protocols plus the 160 pre-token protocols outside the
watchlist the model rates highest (chosen by implied value, not by size). Live-token
protocols are set aside in their own view with their market caps shown — the market's own
value, never a model's.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

`main.ts` (Node 22, standard library only) writes `out/board.json` (200 rows),
`out/data.js`, copies `dashboard/` and `screenshots/` into `out/`, and writes
`out/dossier.json`. Run it twice: both runs write byte-identical output.
