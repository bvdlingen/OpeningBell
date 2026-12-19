# NQ Replay (Static Web App + Docker)

A fully static, browser-local practice simulator for the first two hours of the US cash-market open (`09:30–11:30 America/New_York`) in E-mini Nasdaq-100 (`NQ`) futures, replaying historical Databento trade prints.

- **Pure static hosting**: served by `nginx:alpine` in Docker — no backend API or server database.
- **Browser-local persistence**: all session history, used-date tracking, active mid-session resume state, and performance analytics are stored in `localStorage` with JSON export/import backup.
- **Spoiler-free static data**: Databento `.trades.csv.gz` files are preprocessed into compact binary streams (`NQR1` format, ~65 MB total for 239 trading days in 2026) under opaque IDs (`sessions/s_<hash>.nqr.gz`). Real dates and weekdays live in separate `reveals/<id>.json` files fetched **only** after a session reaches `11:30`.

## Quick Start (Docker)

```bash
docker compose up --build
```

Then open **http://localhost:8080**.

## Local Development

```bash
npm install
npm run dev
```

Run tests and production build:

```bash
npm test
npm run build
```

## Preparing the Static Dataset

Market data files are not committed to this repository. Before running locally or building the Docker image, generate `public/data/` from your local Databento download directory (`manifest.json` + `trades/*.trades.csv.gz`):

```bash
python3 scripts/prepare_data.py \
  --input /path/to/databento/nq-2026 \
  --output ./public/data
```

The preprocessor:
- Excludes weekends and full-day NYSE/NASDAQ equity holidays automatically.
- Applies strict event-time `[08:30, 11:30) America/New_York` boundaries while preserving source row order for timestamp ties.
- Encodes trades as exact 0.25-point integer ticks + millisecond offsets + contract volume in gzipped `NQR1` binary files.

## Implemented Trading & Replay Rules

- **Pre-market context**: `08:30–09:30 NY` is visible immediately; replay starts paused at `09:30:00 NY` and ends automatically at `11:30:00 NY` (exclusive of trades ≥ `11:30`).
- **Locked settings**: Timeframe (`1m` / `5m`), Initial Balance cutoff (`09:45`–`10:30` in 5-min steps), IB visibility, commission per side (default `$2.50`), and adverse slippage (default `1` tick) lock when a session starts until completion.
- **Order simulation**: 1 NQ contract (`$20/pt`, `$5/tick`). Entries and manual exits fill on the next trade print with adverse slippage. Stops trigger on touch/cross and fill at the triggering print with adverse slippage. Targets trigger on touch/cross and fill at the target price without favourable slippage. If a single trade triggers both, stop is checked first.
- **Draggable chart levels**: Drag Stop-Loss and Take-Profit badges directly on the chart (0.25 tick increments, validated against current price) or edit in the Position panel.
- **Performance analytics**: Total Net P&L, Win Rate (breakeven excluded from wins), Completed Sessions, Trade Count, Cumulative Equity Curve, Average Trade Result by Weekday & 15-Minute Entry Window, and Settings Comparisons by Timeframe and IB Cutoff (IB-shown sessions only).
