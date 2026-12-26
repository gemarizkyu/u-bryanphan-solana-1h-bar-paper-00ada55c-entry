# Oversold-Bounce Rotation for Solana 1H Bars

[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/gemarizkyu/u-bryanphan-solana-1h-bar-paper-00ada55c-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/gemarizkyu/u-bryanphan-solana-1h-bar-paper-00ada55c-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

Deterministic paper-trading bot for make.fun's `bars-replay/v1` harness
(Solana 1-hour bars, forward 72h, ranked by net PnL). Paper money only;
no real funds are traded.

## Strategy

- Scores each of the seven assets as an oversold bounce: the 12h return
  enters negatively (deepest losers snap back), with a small positive
  weight on 3h/6h returns so the fall must be stabilising, discounted by
  realised hourly volatility and by single-hour exhaustion. A plain
  momentum version was graded locally first and bled fees buying bounces
  in a falling tape; the inversion is what local grading motivated.
- Holds up to four names whose score clears an entry hurdle; gross
  exposure scales with breadth (how many assets are oversold), from
  roughly a third of equity to near-full on a broad washout. Per-name
  weight stays under the 25% cap.
- Rebalances every six bars toward target weights, trimming names that
  fall out of the target set; buys spend only cash on hand and skip names
  whose modelled pool impact would eat the edge.
- Risk exits run every bar: a hard stop, a trailing drop from the peak
  close while in profit, and a faded-score exit after a minimum hold,
  each followed by a cooldown before re-entry.
- A small late-window probe keeps the book above the minimum-trades
  guardrail on a quiet tape without dominating PnL.

Decisions use only bars, fills and account state supplied by the
harness: no wall clock, no environment, no unseeded randomness, so two
replays produce identical action logs.

## Run

The grader runs `node main.ts` (Node 22+); `vendor/makefun-bars.ts` is
the kit SDK speaking the bars-replay line protocol on stdin/stdout.

<sub>Entered on [make.fun](https://make.fun/r/yyra59b6) · ref=yyra59b6</sub>
