# OpeningBell

A static, browser-local practice simulator for the first two hours of the US cash-market open (`09:30–11:30 America/New_York`) in **E-mini Nasdaq-100 (`NQ`)** and **E-mini S&P 500 (`ES`)** futures, replaying historical Databento trade prints in chronological order.

Built to run inside **Docker as a pure static `nginx` webserver** with **zero backend runtime, zero server database, and all user session data kept locally in the browser**.

---

## Table of Contents

- [1. Functional Description](#1-functional-description)
  - [Learning Goals & Scope](#learning-goals--scope)
  - [Session Lifecycle](#session-lifecycle)
  - [Chart & Initial Balance (IB) Rules](#chart--initial-balance-ib-rules)
  - [Trade Simulation Rules](#trade-simulation-rules)
  - [Performance Analytics](#performance-analytics)
- [2. How-To Guide](#2-how-to-guide)
  - [Prerequisites](#prerequisites)
  - [Step 1: Prepare Historical Databento Data](#step-1-prepare-historical-databento-data)
  - [Step 2: Run with Docker (Static Webserver)](#step-2-run-with-docker-static-webserver)
  - [Step 3: Run Locally for Development](#step-3-run-locally-for-development)
  - [Step 4: Trading & Replay Controls](#step-4-trading--replay-controls)
  - [Step 5: Backup & Restore Browser Data](#step-5-backup--restore-browser-data)
- [3. FAQ](#3-faq)
- [4. Technical Description](#4-technical-description)
  - [Architecture Overview](#architecture-overview)
  - [Repository Layout](#repository-layout)
  - [Spoiler-Free Static Data & `NQR1` Binary Format](#spoiler-free-static-data--nqr1-binary-format)
  - [Deterministic Replay & Matching Engine](#deterministic-replay--matching-engine)
  - [Charting & Draggable Order Lines](#charting--draggable-order-lines)
  - [Browser Persistence Model](#browser-persistence-model)
  - [Static Docker & Nginx Configuration](#static-docker--nginx-configuration)
  - [Testing](#testing)
- [5. License](#5-license)

---

## 1. Functional Description

**OpeningBell** lets a trader rehearse decision-making around the `09:30–11:30` New York cash open on blind historical `NQ` and `ES` trading days. The actual date and weekday are withheld throughout the session so decisions are based solely on unfolding price and volume, then revealed automatically once the session completes at `11:30`.

### Learning Goals & Scope

- Practise a repeatable routine around the `09:30–11:30 America/New_York` open.
- Build familiarity with `NQ`'s point (`$20`) and tick (`0.25 pts = $5`) value in simulation.
- Make discretionary entries and exits without hindsight bias from seeing the date or future bars.
- Study Opening Range / Initial Balance (IB) highs and lows across configurable cutoffs (`09:45`–`10:30`).
- Accumulate completed practice sessions to review personal results by weekday, 15-minute entry window, chart timeframe, and IB cutoff.

> **Disclaimer:** This is a local educational practice tool, not a broker, live market-data feed, signal service, or automated strategy backtester. It omits bid/ask spread, order-book queue position, liquidity constraints, and the financial and emotional risks of live trading. Replay performance does not predict live results.

### Session Lifecycle

1. **Configure Settings**: Before starting, choose chart timeframe (`1m` or `5m`), IB cutoff (`09:45` through `10:30` in 5-minute steps), IB visibility (`Show IB` / `Hide IB`), commission per side (default `$2.50`), and adverse slippage in ticks (default `1` tick).
2. **Start Blind Session**: Settings lock for the duration of the session so performance comparisons remain reliable. A random eligible trading day is selected from the unseen pool (reusing dates only after all unseen days have been used). Even an unfinished/abandoned session counts as used.
3. **Pre-Market Context**: The chart loads `08:30–09:30 NY` pre-market candles immediately and starts **paused at `09:30:00 NY`**. The chart uses a synthetic date with New York clock labels; the real date and weekday are never loaded during an active session.
4. **Replay & Trade**: Play/pause (`Space`), adjust replay speed from `1×` to `120×`, step forward manually (`+10s`, `+1m`), place a single-contract long or short market order, manage stop-loss and take-profit levels by dragging lines on the chart or editing the position panel, and flatten manually at any time.
5. **Completion & Reveal**: Replay ends automatically at `11:30:00 NY` (exclusive of trades timestamped `11:30` or later). Any open position is closed using the last trade before `11:30` with adverse slippage, pending entries are cancelled, and the real session date, weekday, instrument ID, and session results are revealed.

### Chart & Initial Balance (IB) Rules

- **Session window**: Pre-market starts at `08:30 NY`; trading replay runs `09:30–11:30 NY` (exclusive of `11:30:00`).
- **Event-time candles**: 1-minute candles and volume histograms are constructed directly from individual trade prints (volume = sum of traded contract sizes).
- **5-minute aggregation**: 5-minute candles are aggregated in the browser from the visible 1-minute candles. Changing or viewing different chart timeframes never alters order execution, which always evaluates against the underlying trade stream.
- **Initial Balance**: IB High and IB Low are computed from trades in `[09:30, cutoff)` (exclusive of the cutoff timestamp). They are rendered only if `Show IB` is enabled **and** only after the replay clock reaches the selected cutoff.
- **Additional Optional Indicators**:
  - **Session VWAP**: Exact cumulative volume-weighted average price computed from individual RTH trade prints starting at `09:30:00 NY`.
  - **9 EMA** (yellow): Standard 9-period exponential moving average (`α = 0.2`, seeded with 9-bar SMA from pre-market bars so it is warmed up before `09:30`) computed on the active chart timeframe.
  - **Pre-Market High / Low (`PMH` / `PML`)**: Range of trades during `08:30–09:30 NY`.
  - **Previous Day High / Low (`PDH` / `PDL`)**: Prior trading day's observed session high/low (linked automatically when trading the same futures expiry contract; omitted on the first dataset day and quarterly contract roll days).
  - All four can be configured in Session Setup and toggled live during a session without affecting locked timeframe/IB settings.
- **Locked settings**: Timeframe, IB cutoff, IB visibility, commission, and slippage remain locked while a session is active. After completion, you can toggle `1m`/`5m` for post-session chart review without altering the recorded session settings.

### Trade Simulation Rules

| Rule | Specification |
| --- | --- |
| Supported instruments | **`NQ`** (E-mini Nasdaq-100: `1 point = $20`, `1 tick = 0.25 pts = $5`) and **`ES`** (E-mini S&P 500: `1 point = $50`, `1 tick = 0.25 pts = $12.50`) |
| Position size | 1 contract max |
| Default costs | `$2.50` commission per side (`$5.00` round-trip); adverse slippage defaults to `1` tick (`$5`) on `NQ` and `0` ticks (`$0`) on `ES` (independently remembered per instrument and adjustable before session start) |
| Market entry | Fills on the **next trade print** after order submission, adjusted by adverse slippage (`+slip` long, `-slip` short) |
| Manual exit (Flatten) | Fills on the **next trade print**, adjusted by adverse slippage (`-slip` long, `+slip` short) |
| Stop-Loss (SL) | Triggers when a trade touches or crosses the stop; fills at **that trade price with adverse slippage** |
| Take-Profit (TP) | Triggers when a trade touches or crosses the target; fills at the **target price without favourable slippage** |
| Same-trade tie break | If a single trade triggers both SL and TP, **SL is checked first** |
| Level constraints | Valid `0.25` tick increments only; stops may be trailed but cannot be placed at or through current price; targets must stay at least `1` tick beyond current price |
| 11:30 auto-close | Open positions close at the last trade before `11:30` with adverse slippage; pending entries are cancelled |
| Net P&L & Win definition | `Net P&L = Gross P&L - (2 × Commission)`. Session P&L is the sum of closed trades. Breakeven trades (`Net P&L = $0`) are **not** counted as winning trades |

### Performance Analytics

The **Performance** tab computes all metrics locally from completed sessions stored in your browser:

- **Headline metrics**: Total Net Result (`$`), Trade Win Rate (`%`), Completed Sessions (and profitable session `%`), Total Trade Count, Average Trade P&L, Profit Factor, and Cumulative Equity Curve.
- **Breakdowns**: Average trade result and win rate by **Weekday** (Mon–Fri) and by **15-minute entry-time window** (`09:30–09:45` through `11:15–11:30 NY`).
- **Settings comparisons**: Average net P&L per completed session, proportion of profitable sessions, session sample count, and trade sample count grouped by:
  - **Instrument (`NQ` vs `ES`)**, including average slippage setting, trade win rate, average trade P&L, and average session P&L (plus a top-level `All` / `NQ` / `ES` filter across all charts and tables)
  - **Chart Timeframe** (`1m` vs `5m`)
  - **IB Cutoff** (`09:45`–`10:30`), including **only** sessions where IB levels were shown
- **Interpretive safeguards**: Sessions lacking recorded setting metadata are excluded from both comparisons; IB-hidden sessions are excluded from the IB cutoff comparison. Comparisons are observational across different random days where other settings may also vary.
- **Session History**: Expandable list of completed and abandoned sessions (abandoned sessions keep their date hidden) showing every individual trade's entry/exit times, prices, exit reason, commission, and net P&L.

---

## 2. How-To Guide

### Prerequisites

- **Python 3.10+** (standard library only — no third-party Python packages required) to preprocess Databento trade files.
- **Docker** (with Docker Compose) for static container deployment, **or Node.js 20+** for local development.
- A local Databento `GLBX.MDP3` `trades` dataset directory containing `manifest.json` and `trades/nq-YYYY-MM-DD.trades.csv.gz`.

### Step 1: Prepare Historical Databento Data

Market data files are excluded from Git (see `.gitignore`) to respect Databento licensing. Convert your local Databento `GLBX.MDP3` `trades` downloads (`NQ.v.0` and/or `ES.v.0`) into compact, spoiler-free static files under `public/data/`:

```bash
# Prepare NQ (auto-detected from manifest.json symbol "NQ.v.0")
python3 scripts/prepare_data.py \
  --input /path/to/databento/nq-2026 \
  --output ./public/data

# Prepare ES (auto-detected from manifest.json symbol "ES.v.0")
python3 scripts/prepare_data.py \
  --input /path/to/databento/es-2026 \
  --output ./public/data
```

What this produces:
- `public/data/instruments.json` — index of prepared instruments (`NQ`, `ES`) and their catalogs.
- `public/data/<inst>/catalog.json` — shuffled/hash-sorted list of blind session IDs (no dates).
- `public/data/<inst>/sessions/s_<hash>.nqr.gz` — compact gzipped `NQR2` binary trade streams (~270 KB/day average; ~65 MB for a full year of ~40M trade prints).
- `public/data/<inst>/reveals/s_<hash>.json` — real date, weekday, instrument ID, and volume metadata fetched only on session completion.

The script automatically skips weekends and full-day NYSE/NASDAQ equity holidays (New Year's Day, MLK Day, Presidents' Day, Good Friday, Memorial Day, Juneteenth, Independence Day, Labor Day, Thanksgiving, Christmas).

### Step 2: Run with Docker (Static Webserver)

Build and start the `nginx` container:

```bash
docker compose up -d --build
```

Open **http://localhost:8080** in your browser.

To update or swap `public/data/` later without rebuilding the Docker image, uncomment the read-only volume mount in `docker-compose.yml`:

```yaml
volumes:
  - ./public/data:/usr/share/nginx/html/data:ro
```

### Step 3: Run Locally for Development

```bash
npm install
npm run dev
```

Open **http://localhost:5173**.

For a local production build and preview:

```bash
npm run build
npm run preview
```

### Step 4: Trading & Replay Controls

- **Play / Pause**: Click **Play/Pause** or press `Space`.
- **Speed**: Choose `1×`, `2×`, `5×`, `10×`, `20×`, `30×`, `60×`, or `120×`.
- **Stepping**: Use `+10s` or `+1m` to advance incrementally while paused.
- **Pre-Entry Brackets**: Set SL/TP before entry in **Offset (pts)** mode (with `10/20`, `15/30`, `20/40`, `None` presets) or **Exact Price** mode (`0.25` increments), then click **BUY MKT** or **SELL MKT**.
- **Managing an Open Position**:
  - Drag the **SL** or **TP** badge vertically directly on the chart canvas (snaps to `0.25` ticks and shows live projected net P&L), **or**
  - Edit exact prices, nudge `±1 pt`, click **Move BE** (when price is past entry), or click **FLATTEN POSITION** in the right-hand Position panel.
- **Finishing Early**:
  - **Finish 11:30** fast-forwards faithfully through all remaining prints to `11:30`, auto-closes any open position, and reveals the date.
  - **Abandon** exits without revealing the date (the day still counts as used in your session pool).

### Step 5: Backup & Restore Browser Data

All history, used-session tracking, preferred settings, and mid-session resume snapshots live in browser `localStorage`.

- Go to the **Performance** tab and click **Export JSON** to download a backup file (`openingbell-backup-YYYY-MM-DD.json`).
- Click **Import JSON** on any browser or device to restore your history.
- Click **Reset Data** to clear all local history and reset the unseen session pool.

---

## 3. FAQ

**Why is `public/data/` empty in the GitHub repository?**  
Historical CME/Databento trade data is licensed per user and cannot be redistributed publicly. Keep your Databento downloads local, run `scripts/prepare_data.py`, and copy or mount `public/data/` onto your own server.

**Where is my session history and performance data stored?**  
Entirely in your browser's `localStorage` under key `openingbell_user_state_v1` (automatically migrating any earlier `nq_replay_user_state_v1` data). Nothing is sent to a server. If you clear site data or switch browsers, use **Performance → Export JSON / Import JSON** to move your history.

**How are dates kept hidden if everything is served from a static webserver?**  
Each eligible day is hashed into an opaque ID (`s_<10-hex-chars>`), and `catalog.json` is sorted by that hash rather than by date. During replay, the browser only fetches `/data/sessions/s_<hash>.nqr.gz`, which contains relative millisecond offsets (`08:30` = `0 ms`) and tick prices with **no date or weekday**. The separate `/data/reveals/s_<hash>.json` file is fetched only after the replay clock reaches `11:30`.

**What happens if I refresh the browser mid-session?**  
Active replay snapshots (clock position, cursor index, open position, pending orders, closed trades, and locked settings — without any date) are persisted automatically to `localStorage`. On reload, you'll see a **Resume Unfinished Session** banner to pick up right where you paused.

**Why are timeframe, IB cutoff, and IB visibility locked once a session starts?**  
So the Performance page's settings comparisons stay honest and unambiguous. Once a session reaches `11:30`, a post-session `1m`/`5m` toggle unlocks for chart review without modifying the session's recorded setting.

**Does switching speed (`1×` vs `120×`) or chart timeframe (`1m` vs `5m`) affect trade fills?**  
No. Regardless of speed or chart timeframe, the simulation engine steps through every single underlying trade print in strict chronological order to evaluate entries, stops, take-profits, and `11:30` closes.

**Why isn't a `$0.00` breakeven trade counted as a win?**  
By specification, only trades with strictly positive net P&L (`netPnl > 0`, after round-trip commissions) count as winning trades.

**What happens when I've practised every eligible trading day in the dataset?**  
Once all unseen days have been used, the selector automatically begins reusing eligible days from the full pool (avoiding repeating the immediately preceding day).

**Can I use datasets from other years (e.g., 2024, 2025, 2027)?**  
Yes. `scripts/prepare_data.py` dynamically computes NYSE/NASDAQ full-day holidays (including Easter/Good Friday and weekend observations) for any year present in `manifest.json`.

---

## 4. Technical Description

### Architecture Overview

```mermaid
flowchart LR
  subgraph Offline["Offline Build / Data Prep"]
    DB["Databento CSV.gz + manifest.json"] --> PY["scripts/prepare_data.py"]
    PY --> DATA["public/data/<br/>catalog.json<br/>sessions/*.nqr.gz<br/>reveals/*.json"]
  end

  subgraph Docker["Docker Static Webserver (nginx:1.27-alpine)"]
    SPA["Vite + React + TS Bundle"]
    DATA --> STATIC["/usr/share/nginx/html/data/"]
  end

  subgraph Browser["Client Browser (Zero Backend)"]
    DEC["NQR1 Binary Decoder<br/>(DecompressionStream)"]
    ENG["NqReplayEngine<br/>(Exact Integer Ticks)"]
    CHART["ReplayChart<br/>(lightweight-charts + Drag Overlay)"]
    LS["localStorage<br/>(History, Pool, Resume Snapshot)"]
    PERF["Analytics Engine<br/>(Weekday, 15m, Timeframe, IB)"]
  end

  STATIC -- "GET catalog.json & sessions/<id>.nqr.gz" --> DEC
  DEC --> ENG
  ENG --> CHART
  ENG --> LS
  STATIC -. "GET reveals/<id>.json (only at 11:30)" .-> LS
  LS --> PERF
```

### Repository Layout

```text
openingbell/
├── Dockerfile                 # Multi-stage Node 22 build -> nginx 1.27-alpine static server
├── docker-compose.yml         # Port 8080:80 static service + optional data volume mount
├── nginx.conf                 # Static caching, gzip rules, SPA fallback, security headers
├── scripts/
│   └── prepare_data.py        # Multiprocessing Databento CSV.gz -> NQR1 preprocessor
├── public/
│   └── data/                  # Generated static dataset (gitignored except .gitkeep)
└── src/
    ├── types.ts               # Domain models, constants, synthetic time & tick helpers
    ├── App.tsx                # Playback RAF loop, session lifecycle, reveal & navigation
    ├── engine/
    │   ├── nqrDecoder.ts      # Browser gzip + NQR1 delta-varint decoder -> TypedArrays
    │   ├── replayEngine.ts    # Trade matching, 1m/5m candles, IB tracker, snapshot state
    │   ├── analytics.ts       # KPIs, equity curve, weekday/15m/timeframe/IB aggregations
    │   └── replayEngine.test.ts # Vitest unit test suite (11 tests)
    ├── storage/
    │   └── sessionStore.ts    # localStorage persistence, unseen pool picker, JSON export/import
    └── components/
        ├── SessionSetup.tsx   # Pre-session configuration & unfinished session resume
        ├── ReplayChart.tsx    # lightweight-charts canvas + draggable SL/TP handle overlay
        ├── TradingPanel.tsx   # Order ticket, live position editor, session trades tape
        └── PerformancePage.tsx # Analytics dashboard, SVG equity curve & session history
```

### Spoiler-Free Static Data & `NQR1` Binary Format

Raw Databento CSVs (`~802 MB` gzipped for 2026) are converted into compact `NQR1` binary files (`~65 MB` gzipped for 239 days / `40.4M` trades):

- **Event-time boundary enforcement**: Strictly filters `ts_event` into `[08:30:00, 11:30:00) America/New_York` (handling EST/EDT transitions via Python `zoneinfo`), stably sorted by `(ts_event, source_row_index)` so equal-timestamp row order is preserved.
- **Header (24 bytes for `NQR2`, little-endian; decoder also supports 16-byte `NQR1`)**:
  - `0..3`: Magic ASCII `"NQR2"`
  - `4..7`: `uint32` `tradeCount`
  - `8..11`: `int32` `firstPriceTicks` (price in exact `0.25`-pt ticks, i.e., `round(price_raw / 250_000_000)`)
  - `12..15`: `uint32` `rthStartIndex` (index of first trade with `offsetMs >= 3_600_000`)
  - `16..19`: `int32` `prevDayHighTicks` (`0` if unavailable on first day or contract roll)
  - `20..23`: `int32` `prevDayLowTicks` (`0` if unavailable on first day or contract roll)
- **Body (`tradeCount` sequential varint records)**:
  - `dtMs` — unsigned LEB128 varint delta from previous trade's millisecond offset since `08:30:00 NY`
  - `dTicks` — ZigZag-encoded signed LEB128 varint delta from previous trade's tick price
  - `size` — unsigned LEB128 varint contract size
- **Client decoding (`src/engine/nqrDecoder.ts`)**: Inspects the gzip magic bytes (`1f 8b`) to handle both raw `.nqr.gz` streams (via native `DecompressionStream('gzip')`) and transparently server-decompressed responses, writing directly into three pre-allocated TypedArrays (`Int32Array` `tsMs`, `Int32Array` `priceTicks`, `Uint32Array` `size`) in `< 10 ms`.

### Deterministic Replay & Matching Engine

`NqReplayEngine` (`src/engine/replayEngine.ts`) operates entirely in **exact integer ticks** to eliminate floating-point rounding drift:

- `1 tick = 0.25 points = $5.00`; `1 point = 4 ticks = $20.00`.
- On initialization, trades in `[08:30, 09:30)` populate the pre-market 1-minute candles and pause the replay clock at `RTH_START_MS` (`3,600,000 ms`).
- `advanceTo(targetClockMs)` advances `cursorIndex` through every trade print with `tsMs <= targetClockMs` and `tsMs < SESSION_END_MS`, updating incremental 1-minute candles, IB extremes over `[09:30, cutoff)`, and order state:
  1. Open position + `pendingExit` → fills manual exit at `tradeTicks ± slippageTicks`.
  2. Open position + `stopTicks` touched/crossed → fills at `tradeTicks ± slippageTicks` (**checked before target**).
  3. Open position + `targetTicks` touched/crossed → fills at exact `targetTicks` (no favourable slippage).
  4. Flat + `pendingEntry` → opens position at `tradeTicks ± slippageTicks` and computes bracket levels.
- When `clockMs >= SESSION_END_MS`, pending entries are cancelled and any open position closes at `lastPriceTicks ± slippageTicks`.

### Charting & Draggable Order Lines

- Built on **TradingView `lightweight-charts` v4** with a candlestick primary series and an overlaid volume histogram series (lower 18% pane, dimmed during pre-market).
- Uses a fixed synthetic UTC base epoch (`2000-01-03 08:30:00 UTC`) so `tickMarkFormatter` and crosshair tooltips always render exact `HH:MM NY` labels regardless of the user's browser timezone and without exposing the real date.
- Interactive **SL / TP drag handles** are HTML badges positioned via `series.priceToCoordinate()` and synced on chart zoom/pan/resize; pointer dragging converts back via `series.coordinateToPrice()`, snaps to `0.25` tick increments, clamps strictly to valid sides of `lastPriceTicks`, and previews net P&L live.

### Browser Persistence Model

`src/storage/sessionStore.ts` stores a single versioned JSON object in `localStorage` (`openingbell_user_state_v1`):

- `preferredSettings`: last-used pre-session configuration.
- `usedSessionIds`: opaque IDs of all started sessions (completed, active, or abandoned) to manage unseen pool exhaustion.
- `activeSnapshot`: serializable replay state for seamless browser-refresh resumption without storing date metadata.
- `history`: array of `StoredSessionRecord` entries containing settings metadata, closed trade records, P&L totals, and (only for completed sessions) the revealed date/weekday object.

### Static Docker & Nginx Configuration

- **`Dockerfile`**: Two-stage build (`node:22-alpine` compiles the TypeScript/Vite bundle; `nginx:1.27-alpine` serves only `/usr/share/nginx/html`). Includes a `/data/catalog.json` `HEALTHCHECK`.
- **`nginx.conf`**: Enables gzip for JS/CSS/JSON while explicitly setting `gzip off` and `application/octet-stream` for pre-compressed `/data/sessions/*.nqr.gz`, applies immutable caching to hashed Vite assets, disables caching on `index.html` and `catalog.json`, and sets `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.

### Testing

Run the Vitest unit test suite:

```bash
npm test
```

Tests in `src/engine/replayEngine.test.ts` cover:
- Synthetic (and optional real-dataset) `NQR1` binary decoding
- Pre-market loading and browser-side 1m → 5m candle aggregation
- IB `[09:30, cutoff)` boundary exclusion and visibility gating
- Market entry slippage, take-profit exact fills, stop-loss adverse slippage, and simultaneous stop-first tie-breaking
- Tick-increment and current-price validation for stop/target moves
- `11:30` auto-close and pending-entry cancellation
- Performance analytics exclusions (breakeven non-wins, legacy null-setting sessions, hidden-IB sessions) and unseen pool exhaustion/reuse

---

## 5. License

This project is licensed under the **MIT + NO CLAUDE License (MITNC-1.0)** (`LicenseRef-MITNC-1.0`). See [LICENSE](./LICENSE) for the full terms.
