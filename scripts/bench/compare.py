#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Compare two FlashCode startup summary or gui_parity JSON artifacts."""
import argparse
import json
import sys
from pathlib import Path


def _median(entry):
    if isinstance(entry, dict):
        return entry.get("median")
    if isinstance(entry, (int, float)):
        return float(entry)
    return None


def _fmt_num(val, unit=""):
    if val is None:
        return "n/a"
    return f"{val:.1f}{unit}"


def _row(label, base, cand, unit=""):
    if base is None and cand is None:
        return None
    if base is None or cand is None:
        return (label, _fmt_num(base, unit), _fmt_num(cand, unit), "n/a", "n/a")
    delta = cand - base
    pct = f"{(delta / base) * 100.0:+.1f}%" if base != 0 else "n/a"
    sign = "+" if delta > 0 else ""
    return (label, _fmt_num(base, unit), _fmt_num(cand, unit), f"{sign}{delta:.1f}{unit}", pct)


def compare_startup(base, cand):
    rows = []
    for key, unit in (
        ("window_map_ms", " ms"),
        ("first_content_ms", " ms"),
        ("shell_ms", " ms"),
        ("ui_ready_ms", " ms"),
        ("ui_stable_ms", " ms"),
        ("cpu_capture_end_s", " s"),
        ("cpu_final_s", " s"),
        ("pss_final_mb", " MB"),
        ("rss_final_mb", " MB"),
    ):
        r = _row(key, _median(base.get(key)), _median(cand.get(key)), unit)
        if r:
            rows.append(r)

    for role in ("flashcode", "WebKitWebProcess", "WebKitNetworkProcess"):
        r = _row(
            f"pss.{role}",
            _median((base.get("pss_by_role_mb") or {}).get(role)),
            _median((cand.get("pss_by_role_mb") or {}).get(role)),
            " MB",
        )
        if r:
            rows.append(r)

    for key in (
        "marker_config_yaml_ms",
        "marker_starter_ms",
        "marker_boards_cache_ms",
        "marker_lib_catalog_ms",
    ):
        r = _row(key, _median(base.get(key)), _median(cand.get(key)), " ms")
        if r:
            rows.append(r)

    base_spans = base.get("trace_spans_ms") or {}
    cand_spans = cand.get("trace_spans_ms") or {}
    for span in sorted(set(base_spans) | set(cand_spans)):
        r = _row(f"span.{span}", _median(base_spans.get(span)), _median(cand_spans.get(span)), " ms")
        if r:
            rows.append(r)
    return rows


def compare_gui_parity(base, cand):
    rows = []
    b_idle = ((base.get("idle_cpu") or {}).get("cpu_pct_of_one_core") or {})
    c_idle = ((cand.get("idle_cpu") or {}).get("cpu_pct_of_one_core") or {})
    for role in ("flashcode", "WebKitWebProcess", "WebKitNetworkProcess"):
        r = _row(f"idle_cpu.{role}", _median(b_idle.get(role)), _median(c_idle.get(role)), "%")
        if r:
            rows.append(r)

    b_end = base.get("metrics_end") or {}
    c_end = cand.get("metrics_end") or {}
    for key, unit in (("cpu_s", " s"), ("pss_mb", " MB"), ("rss_mb", " MB")):
        r = _row(f"end.{key}", _median(b_end.get(key)), _median(c_end.get(key)), unit)
        if r:
            rows.append(r)
    for role in ("flashcode", "WebKitWebProcess", "WebKitNetworkProcess"):
        r = _row(
            f"end.pss.{role}",
            _median(((b_end.get("by_role") or {}).get(role) or {}).get("pss_mb")),
            _median(((c_end.get("by_role") or {}).get(role) or {}).get("pss_mb")),
            " MB",
        )
        if r:
            rows.append(r)

    labels = ["cold", "noop", "edit"]
    b_runs = base.get("compile_runs") or []
    c_runs = cand.get("compile_runs") or []
    for idx in range(min(len(b_runs), len(c_runs))):
        lbl = labels[idx] if idx < len(labels) else f"run{idx + 1}"
        b_sp = b_runs[idx].get("spans") or {}
        c_sp = c_runs[idx].get("spans") or {}
        for sp in (
            "compile.ipc_exit",
            "compile.ensure_core",
            "compile.ccache_sync",
            "compile.cli_exec",
            "compile.state_save",
        ):
            r = _row(
                f"{lbl}.{sp}",
                _median((b_sp.get(sp) or {}).get("dur_ms")),
                _median((c_sp.get(sp) or {}).get("dur_ms")),
                " ms",
            )
            if r:
                rows.append(r)
        b_meta = (b_sp.get("stream.summary") or {}).get("meta") or {}
        c_meta = (c_sp.get("stream.summary") or {}).get("meta") or {}
        for mk in ("line_count", "emit_count", "emit_bytes"):
            r = _row(f"{lbl}.stream.{mk}", _median(b_meta.get(mk)), _median(c_meta.get(mk)), "")
            if r:
                rows.append(r)
    return rows


def main():
    ap = argparse.ArgumentParser(description="Compare two FlashCode benchmark JSON files.")
    ap.add_argument("baseline", type=Path)
    ap.add_argument("candidate", type=Path)
    ap.add_argument("--json", action="store_true", help="Emit JSON rows instead of Markdown")
    args = ap.parse_args()

    base = json.loads(args.baseline.read_text())
    cand = json.loads(args.candidate.read_text())
    if base.get("mode") == "gui_parity" and cand.get("mode") == "gui_parity":
        rows = compare_gui_parity(base, cand)
    elif "ui_ready_ms" in base and "ui_ready_ms" in cand:
        rows = compare_startup(base, cand)
    else:
        print(
            f"Unsupported or mismatched benchmark JSON modes: {base.get('mode')} vs {cand.get('mode')}",
            file=sys.stderr,
        )
        return 1

    if args.json:
        print(
            json.dumps(
                [
                    {"metric": m, "baseline": b, "candidate": c, "delta": d, "pct": p}
                    for m, b, c, d, p in rows
                ],
                indent=2,
            )
        )
        return 0

    print("| Metric | Baseline | Candidate | Delta | Change |")
    print("|---|---:|---:|---:|---:|")
    for m, b, c, d, p in rows:
        print(f"| `{m}` | {b} | {c} | {d} | {p} |")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
