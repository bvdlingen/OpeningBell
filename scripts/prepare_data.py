#!/usr/bin/env python3
"""
Preprocess Databento NQ or ES trades (.trades.csv.gz + manifest.json) into a compact,
spoiler-free multi-instrument static dataset for NQ / ES Replay.

Outputs into <output_dir>:
  - instruments.json                   (index of available instruments: NQ, ES)
  - <inst>/catalog.json                (blind session list, sorted by opaque ID)
  - <inst>/sessions/<id>.nqr.gz        (compact NQR2 binary trade prints, no dates)
  - <inst>/reveals/<id>.json           (date/weekday/stats fetched only after session ends)
"""

import argparse
import csv
import gzip
import hashlib
import json
import os
import struct
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

NY_TZ = ZoneInfo("America/New_York")
PRICE_SCALE = 1_000_000_000
TICK_SCALE = 250_000_000  # 0.25 points
RTH_OFFSET_MS = 60 * 60 * 1000  # 09:30 - 08:30 = 3,600,000 ms
SESSION_LEN_MS = 3 * 60 * 60 * 1000  # 11:30 - 08:30 = 10,800,000 ms


def easter_sunday(year: int) -> date:
    """Anonymous Gregorian algorithm for Easter Sunday."""
    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = ((h + l - 7 * m + 114) % 31) + 1
    return date(year, month, day)


def observed_date(d: date) -> date:
    if d.weekday() == 5:  # Saturday -> Friday
        return d - timedelta(days=1)
    if d.weekday() == 6:  # Sunday -> Monday
        return d + timedelta(days=1)
    return d


def nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    first = date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + timedelta(days=offset + 7 * (n - 1))


def last_weekday(year: int, month: int, weekday: int) -> date:
    if month == 12:
        nxt = date(year + 1, 1, 1)
    else:
        nxt = date(year, month + 1, 1)
    last = nxt - timedelta(days=1)
    offset = (last.weekday() - weekday) % 7
    return last - timedelta(days=offset)


def nyse_holidays(year: int) -> dict[str, str]:
    """Return full-day NYSE / NASDAQ cash-equity closures for a given year."""
    holidays: dict[date, str] = {}
    # New Year's Day (if Jan 1 is Saturday, observed Dec 31 of prior year, not in this year)
    nyd = date(year, 1, 1)
    if nyd.weekday() != 5:
        holidays[observed_date(nyd)] = "New Year's Day"
    # Check if next year's Jan 1 is Saturday -> Dec 31 observed
    next_nyd = date(year + 1, 1, 1)
    if next_nyd.weekday() == 5:
        holidays[date(year, 12, 31)] = "New Year's Day (Observed)"

    holidays[nth_weekday(year, 1, 0, 3)] = "Martin Luther King, Jr. Day"
    holidays[nth_weekday(year, 2, 0, 3)] = "Presidents' Day"
    holidays[easter_sunday(year) - timedelta(days=2)] = "Good Friday"
    holidays[last_weekday(year, 5, 0)] = "Memorial Day"
    if year >= 2022:
        holidays[observed_date(date(year, 6, 19))] = "Juneteenth"
    holidays[observed_date(date(year, 7, 4))] = "Independence Day"
    holidays[nth_weekday(year, 9, 0, 1)] = "Labor Day"
    holidays[nth_weekday(year, 11, 3, 4)] = "Thanksgiving Day"
    holidays[observed_date(date(year, 12, 25))] = "Christmas Day"

    # Special one-off closures (e.g., National Day of Mourning for Jimmy Carter: 2025-01-09)
    if year == 2025:
        holidays[date(2025, 1, 9)] = "National Day of Mourning"

    return {d.isoformat(): name for d, name in holidays.items()}


def opaque_session_id(day_str: str, salt: str) -> str:
    digest = hashlib.sha256(f"{salt}:{day_str}".encode("utf-8")).hexdigest()[:10]
    return f"s_{digest}"


def encode_uvarint(val: int, out: bytearray) -> None:
    while val >= 0x80:
        out.append((val & 0x7F) | 0x80)
        val >>= 7
    out.append(val)


def encode_svarint(val: int, out: bytearray) -> None:
    # ZigZag encoding for signed integers
    zz = (val << 1) ^ (val >> 31)
    zz &= 0xFFFFFFFF
    encode_uvarint(zz, out)


def process_day(args: tuple[str, str, str, str]) -> dict | None:
    day_str, csv_gz_path, out_dir, salt = args
    dt = date.fromisoformat(day_str)
    start_dt = datetime(dt.year, dt.month, dt.day, 8, 30, 0, tzinfo=NY_TZ)
    end_dt = datetime(dt.year, dt.month, dt.day, 11, 30, 0, tzinfo=NY_TZ)
    start_ns = int(start_dt.timestamp() * 1_000_000_000)
    end_ns = int(end_dt.timestamp() * 1_000_000_000)

    # Read and filter strictly to event-time [08:30, 11:30) NY
    rows: list[tuple[int, int, int, int]] = []  # (ts_event, row_idx, price_ticks, size)
    instruments: set[str] = set()
    total_volume = 0
    needs_sort = False
    prev_ts = -1

    with gzip.open(csv_gz_path, "rt", newline="") as gz:
        reader = csv.reader(gz)
        header = next(reader, None)
        if not header:
            return None
        col = {name: idx for idx, name in enumerate(header)}
        ts_idx = col["ts_event"]
        price_idx = col["price"]
        size_idx = col["size"]
        inst_idx = col.get("instrument_id", -1)

        for row_idx, row in enumerate(reader):
            ts_ns = int(row[ts_idx])
            if ts_ns < start_ns or ts_ns >= end_ns:
                continue
            price_raw = int(row[price_idx])
            size = int(row[size_idx])
            if size <= 0:
                continue
            price_ticks = round(price_raw / TICK_SCALE)
            if inst_idx >= 0:
                instruments.add(row[inst_idx])
            if ts_ns < prev_ts:
                needs_sort = True
            prev_ts = ts_ns
            total_volume += size
            rows.append((ts_ns, row_idx, price_ticks, size))

    if not rows:
        return None

    # Stable chronological sort by (ts_event, source_row_idx)
    if needs_sort:
        rows.sort(key=lambda r: (r[0], r[1]))

    trade_count = len(rows)
    first_price_ticks = rows[0][2]
    day_high_ticks = rows[0][2]
    day_low_ticks = rows[0][2]

    # Locate RTH start index (first trade at or after 09:30 NY)
    rth_start_index = trade_count
    premarket_count = 0
    rth_count = 0

    buf = bytearray()
    # Placeholder 24-byte NQR2 header (magic, count, firstPrice, rthIdx, prevHigh, prevLow)
    buf.extend(b"\x00" * 24)

    prev_offset_ms = 0
    prev_ticks = first_price_ticks

    for i, (ts_ns, _row_idx, price_ticks, size) in enumerate(rows):
        if price_ticks > day_high_ticks:
            day_high_ticks = price_ticks
        if price_ticks < day_low_ticks:
            day_low_ticks = price_ticks

        offset_ms = (ts_ns - start_ns) // 1_000_000
        if offset_ms < 0:
            offset_ms = 0
        elif offset_ms >= SESSION_LEN_MS:
            offset_ms = SESSION_LEN_MS - 1

        if offset_ms < RTH_OFFSET_MS:
            premarket_count += 1
        else:
            if rth_start_index == trade_count:
                rth_start_index = i
            rth_count += 1

        dt_ms = offset_ms - prev_offset_ms
        if dt_ms < 0:
            dt_ms = 0
        d_ticks = price_ticks - prev_ticks

        encode_uvarint(dt_ms, buf)
        encode_svarint(d_ticks, buf)
        encode_uvarint(size, buf)

        prev_offset_ms = offset_ms
        prev_ticks = price_ticks

    if rth_count == 0:
        return None

    # Write NQR2 header with placeholder 0 for prevDayHigh/Low (filled in pass 2)
    struct.pack_into(
        "<4sIiIii",
        buf,
        0,
        b"NQR2",
        trade_count,
        first_price_ticks,
        rth_start_index,
        0,
        0,
    )

    session_id = opaque_session_id(day_str, salt)
    rel_file = f"sessions/{session_id}.nqr.gz"
    out_file = os.path.join(out_dir, rel_file)

    compressed = gzip.compress(bytes(buf), compresslevel=6)
    with open(out_file, "wb") as f:
        f.write(compressed)

    weekday_names = [
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
    ]
    reveal_data = {
        "id": session_id,
        "date": day_str,
        "weekday": weekday_names[dt.weekday()],
        "weekdayIndex": dt.weekday(),  # 0=Mon .. 4=Fri
        "instrumentIds": sorted(instruments),
        "totalVolume": total_volume,
        "trades": trade_count,
        "premarketTrades": premarket_count,
        "rthTrades": rth_count,
    }
    reveal_file = os.path.join(out_dir, "reveals", f"{session_id}.json")
    with open(reveal_file, "w", encoding="utf-8") as f:
        json.dump(reveal_data, f, separators=(",", ":"))

    return {
        "id": session_id,
        "file": rel_file,
        "trades": trade_count,
        "premarketTrades": premarket_count,
        "rthTrades": rth_count,
        "bytes": len(compressed),
        "_date": day_str,
        "_instruments": sorted(instruments),
        "_highTicks": day_high_ticks,
        "_lowTicks": day_low_ticks,
    }


def detect_instrument(manifest: dict, override: str | None) -> str:
    if override:
        code = override.strip().upper()
        if code not in ("NQ", "ES"):
            raise ValueError(f"Unsupported instrument '{override}'. Expected NQ or ES.")
        return code
    symbol = str(manifest.get("symbol", "")).upper()
    if symbol.startswith("ES"):
        return "ES"
    if symbol.startswith("NQ"):
        return "NQ"
    raise ValueError(
        f"Could not infer instrument from manifest symbol '{symbol}'. Pass --instrument NQ or --instrument ES."
    )


def rebuild_instruments_index(root_output: str) -> dict:
    instruments: dict[str, dict] = {}
    for code in ("NQ", "ES"):
        sub = code.lower()
        cat_path = os.path.join(root_output, sub, "catalog.json")
        if os.path.isfile(cat_path):
            with open(cat_path, "r", encoding="utf-8") as f:
                cat = json.load(f)
            instruments[code] = {
                "instrument": code,
                "symbol": cat.get("symbol", f"{code}.v.0"),
                "catalogPath": f"{sub}/catalog.json",
                "basePath": sub,
                "eligibleCount": cat.get("eligibleCount", len(cat.get("sessions", []))),
            }
    index_data = {
        "version": 1,
        "instruments": instruments,
    }
    index_path = os.path.join(root_output, "instruments.json")
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(index_data, f, indent=2)
    return index_data


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare static NQ / ES Replay data.")
    parser.add_argument(
        "--input",
        required=True,
        help="Path to Databento directory containing manifest.json and trades/",
    )
    parser.add_argument(
        "--output",
        required=True,
        help="Root static data directory (e.g., public/data)",
    )
    parser.add_argument(
        "--instrument",
        choices=["NQ", "ES", "nq", "es"],
        default=None,
        help="Instrument code (auto-detected from manifest.json symbol if omitted)",
    )
    parser.add_argument(
        "--salt",
        default=None,
        help="Deterministic salt for opaque session IDs (defaults to '<inst>-replay-v1')",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=max(1, (os.cpu_count() or 4) - 1),
        help="Number of parallel worker processes",
    )
    args = parser.parse_args()

    manifest_path = os.path.join(args.input, "manifest.json")
    if not os.path.isfile(manifest_path):
        print(f"Error: manifest.json not found in {args.input}", file=sys.stderr)
        sys.exit(1)

    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    instrument = detect_instrument(manifest, args.instrument)
    salt = args.salt or f"{instrument.lower()}-replay-v1"
    inst_output = os.path.join(args.output, instrument.lower())

    os.makedirs(os.path.join(inst_output, "sessions"), exist_ok=True)
    os.makedirs(os.path.join(inst_output, "reveals"), exist_ok=True)

    days = manifest.get("days", {})
    years = {int(d[:4]) for d in days.keys()}
    holiday_map: dict[str, str] = {}
    for y in years:
        holiday_map.update(nyse_holidays(y))

    tasks: list[tuple[str, str, str, str]] = []
    skipped_holidays: list[tuple[str, str]] = []
    skipped_incomplete: list[str] = []

    for day_str, info in sorted(days.items()):
        dt = date.fromisoformat(day_str)
        if dt.weekday() >= 5:
            continue
        if day_str in holiday_map:
            skipped_holidays.append((day_str, holiday_map[day_str]))
            continue
        if info.get("status") != "complete" or not info.get("file"):
            skipped_incomplete.append(day_str)
            continue
        csv_path = os.path.join(args.input, info["file"])
        if not os.path.isfile(csv_path):
            skipped_incomplete.append(day_str)
            continue
        tasks.append((day_str, csv_path, inst_output, salt))

    print(
        f"[{instrument}] Found {len(tasks)} eligible regular trading days "
        f"(excluded {len(skipped_holidays)} US equity holidays, {len(skipped_incomplete)} empty/incomplete)."
    )
    for d, name in skipped_holidays:
        print(f"  Holiday excluded: {d} ({name})")

    t0 = time.time()
    sessions: list[dict] = []
    total_bytes = 0
    total_trades = 0

    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(process_day, task) for task in tasks]
        done = 0
        for fut in as_completed(futures):
            done += 1
            res = fut.result()
            if res:
                total_trades += res["trades"]
                sessions.append(res)
            if done % 40 == 0 or done == len(tasks):
                elapsed = time.time() - t0
                print(f"  Processed {done}/{len(tasks)} days ({elapsed:.1f}s)...")

    # Pass 2: link chronological previous-day high/low (only when expiry contract matches)
    sessions.sort(key=lambda s: s["_date"])
    prev_day_populated = 0
    prev_instruments: list[str] | None = None
    prev_high_ticks = 0
    prev_low_ticks = 0

    for s in sessions:
        cur_instruments = s["_instruments"]
        cur_high_ticks = s["_highTicks"]
        cur_low_ticks = s["_lowTicks"]

        if prev_instruments is not None and prev_instruments == cur_instruments:
            out_file = os.path.join(inst_output, s["file"])
            with gzip.open(out_file, "rb") as f:
                raw = bytearray(f.read())
            struct.pack_into("<ii", raw, 16, prev_high_ticks, prev_low_ticks)
            compressed = gzip.compress(bytes(raw), compresslevel=6)
            with open(out_file, "wb") as f:
                f.write(compressed)
            s["bytes"] = len(compressed)
            prev_day_populated += 1

        prev_instruments = cur_instruments
        prev_high_ticks = cur_high_ticks
        prev_low_ticks = cur_low_ticks

        total_bytes += s["bytes"]
        s.pop("_date", None)
        s.pop("_instruments", None)
        s.pop("_highTicks", None)
        s.pop("_lowTicks", None)

    print(
        f"  Linked previous-day high/low on {prev_day_populated}/{len(sessions)} sessions "
        f"(omitted on first day & contract roll days)."
    )

    # Sort sessions strictly by opaque ID so array order gives zero date hint
    sessions.sort(key=lambda s: s["id"])

    catalog = {
        "version": 1,
        "instrument": instrument,
        "dataset": manifest.get("dataset", "GLBX.MDP3"),
        "symbol": manifest.get("symbol", f"{instrument}.v.0"),
        "timezone": "America/New_York",
        "eligibleCount": len(sessions),
        "excludedHolidayCount": len(skipped_holidays),
        "sessions": sessions,
    }
    catalog_path = os.path.join(inst_output, "catalog.json")
    with open(catalog_path, "w", encoding="utf-8") as f:
        json.dump(catalog, f, indent=2)

    index_data = rebuild_instruments_index(args.output)
    available = ", ".join(
        f"{k} ({v['eligibleCount']}d)" for k, v in index_data["instruments"].items()
    )

    elapsed = time.time() - t0
    print(
        f"Done in {elapsed:.1f}s: [{instrument}] {len(sessions)} sessions, "
        f"{total_trades:,} trades, {total_bytes / (1024 * 1024):.1f} MB total compressed."
    )
    print(f"Updated {os.path.join(args.output, 'instruments.json')}: {available}")


if __name__ == "__main__":
    main()
