#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Standalone external-floor benchmarks bypassing FlashCode's ToolchainEngine."""
import argparse
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
RELEASE_DIR = REPO_ROOT / "src-tauri" / "target" / "release"
CLI_BIN = RELEASE_DIR / "arduino-cli" if (RELEASE_DIR / "arduino-cli").is_file() else Path("arduino-cli")

SKETCHES = {
    "L0_empty": "void setup() {}\nvoid loop() {}\n",
    "L1_blink": """const int LED = LED_BUILTIN;
unsigned long lastToggle = 0;
bool state = false;
unsigned long counter = 0;

void setup() {
  pinMode(LED, OUTPUT);
  Serial.begin(115200);
  Serial.println("boot");
}

void loop() {
  unsigned long now = millis();
  if (now - lastToggle >= 500) {
    lastToggle = now;
    state = !state;
    digitalWrite(LED, state ? HIGH : LOW);
    Serial.print("tick ");
    Serial.println(counter++);
  }
}
""",
}


def stats(vals):
    if not vals:
        return None
    return {
        "n": len(vals),
        "median": round(statistics.median(vals), 1),
        "min": round(min(vals), 1),
        "max": round(max(vals), 1),
        "stdev": round(statistics.stdev(vals), 1) if len(vals) > 1 else 0.0,
    }


def make_env(home: Path) -> dict:
    env = os.environ.copy()
    env["HOME"] = str(home)
    for k in ("XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"):
        env.pop(k, None)
    return env


def ensure_cli_config(home: Path) -> Path:
    cfg = home / ".config" / "flashcode" / "arduino-cli.yaml"
    if cfg.is_file():
        return cfg
    cfg.parent.mkdir(parents=True, exist_ok=True)
    real_home = Path.home()
    data_dir = real_home / ".arduino15"
    user_dir = real_home / "Arduino"
    cfg.write_text(
        f"directories:\n"
        f"  data: '{data_dir}'\n"
        f"  downloads: '{data_dir / 'staging'}'\n"
        f"  user: '{user_dir}'\n"
        f"library:\n  enable_unsafe_install: true\n"
    )
    return cfg


def timed_cmd(cmd: list, env: dict, timeout_s: int = 300) -> dict:
    t0 = time.perf_counter()
    proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=timeout_s)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    return {
        "ok": proc.returncode == 0,
        "rc": proc.returncode,
        "ms": elapsed_ms,
        "stdout_bytes": len(proc.stdout.encode()),
        "stderr_tail": proc.stderr[-300:] if proc.returncode != 0 else "",
    }


def bench_cli_queries(home: Path, cfg: Path, runs: int) -> dict:
    cli_env = make_env(home)
    cfg_args = ["--config-file", str(cfg)]
    queries = {
        "core_list": [str(CLI_BIN), *cfg_args, "core", "list", "--format", "json"],
        "board_listall": [str(CLI_BIN), *cfg_args, "board", "listall", "--format", "json"],
        "board_details_uno": [str(CLI_BIN), *cfg_args, "board", "details", "--fqbn", "arduino:avr:uno", "--format", "json"],
    }
    out = {}
    for name, cmd in queries.items():
        rows = [timed_cmd(cmd, cli_env, timeout_s=60) for _ in range(runs)]
        out[name] = {
            "ms": stats([r["ms"] for r in rows]),
            "ok_count": sum(1 for r in rows if r["ok"]),
            "stdout_bytes": rows[0]["stdout_bytes"] if rows else 0,
        }
        print(f"cli.{name}: {out[name]['ms']}", flush=True)
    return out


def bench_standalone_compile(work_root: Path, fqbn: str, sketch_name: str, sketch_code: str,
                             runs: int, cold_runs: int, cfg: Path) -> dict:
    cpus = str(os.cpu_count() or 4)
    profile = work_root / f"compile_{fqbn.replace(':', '_')}_{sketch_name}"
    if profile.exists():
        shutil.rmtree(profile)
    sketch_dir = profile / "sketch"
    build_dir = profile / "build"
    sketch_dir.mkdir(parents=True)
    sketch_file = sketch_dir / "sketch.ino"
    env = make_env(profile / "home")
    (profile / "home").mkdir(parents=True)

    def run_compile():
        return timed_cmd([
            str(CLI_BIN), "--config-file", str(cfg), "compile", "--fqbn", fqbn, str(sketch_dir),
            "--build-path", str(build_dir), "--no-color", "--jobs", cpus,
        ], env, timeout_s=600)

    res = {}
    # Cold (fresh build_dir, no ccache)
    cold = []
    for _ in range(cold_runs):
        if build_dir.exists():
            shutil.rmtree(build_dir)
        sketch_file.write_text(sketch_code)
        cold.append(run_compile())
    res["cold_ms"] = stats([r["ms"] for r in cold if r["ok"]])

    # No-op (same build_dir, untouched file)
    noop = [run_compile() for _ in range(runs)]
    res["noop_ms"] = stats([r["ms"] for r in noop if r["ok"]])

    # Edit (append salt each run)
    edits = []
    for i in range(1, runs + 1):
        sketch_file.write_text(sketch_code + f"\nstatic volatile unsigned int floor_salt = {i}u;\n")
        edits.append(run_compile())
    res["edit_ms"] = stats([r["ms"] for r in edits if r["ok"]])

    # Clean without ccache (delete build_dir)
    cleans = []
    for _ in range(min(runs, 3)):
        if build_dir.exists():
            shutil.rmtree(build_dir)
        sketch_file.write_text(sketch_code)
        cleans.append(run_compile())
    res["clean_noccache_ms"] = stats([r["ms"] for r in cleans if r["ok"]])
    print(f"compile.{fqbn}.{sketch_name}: {json.dumps(res)}", flush=True)
    return res


def bench_library_index_parse(runs: int) -> dict:
    index_path = Path.home() / ".arduino15" / "library_index.json"
    if not index_path.is_file():
        return {"error": "library_index.json not found"}
    size_bytes = index_path.stat().st_size
    code = (
        "import json, resource, time, sys\n"
        "p = sys.argv[1]\n"
        "t0 = time.perf_counter()\n"
        "with open(p, 'r', encoding='utf-8') as f:\n"
        "    data = json.load(f)\n"
        "dt = (time.perf_counter() - t0) * 1000.0\n"
        "rss_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0\n"
        "print(json.dumps({'ms': round(dt, 1), 'rss_mb': round(rss_mb, 1), 'count': len(data.get('libraries', []))}))\n"
    )
    rows = []
    for _ in range(runs):
        out = subprocess.check_output([sys.executable, "-c", code, str(index_path)], text=True)
        rows.append(json.loads(out))
    res = {
        "index_bytes": size_bytes,
        "python_json_load_ms": stats([r["ms"] for r in rows]),
        "python_peak_rss_mb": stats([r["rss_mb"] for r in rows]),
        "release_entries": rows[0]["count"] if rows else 0,
    }
    print(f"library_index.python_parse: {json.dumps(res)}", flush=True)
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--suite", choices=["cli", "avr", "esp32", "library", "all"], default="all")
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--cold-runs", type=int, default=2)
    ap.add_argument("--include-esp32-l4", action="store_true")
    ap.add_argument("--sketch-dir", default="")
    ap.add_argument("--out-dir", default=str(Path(tempfile.gettempdir()) / "flashcode-bench"))
    ap.add_argument("--tag", default="")
    args = ap.parse_args()

    out_dir = Path(args.out_dir)
    work_root = out_dir / "floor_work"
    work_root.mkdir(parents=True, exist_ok=True)
    home = work_root / "home"
    home.mkdir(parents=True, exist_ok=True)
    cfg = ensure_cli_config(home)

    sketches = dict(SKETCHES)
    if args.sketch_dir:
        sdir = Path(args.sketch_dir)
        for name in ("L0_empty", "L1_blink", "L2_sensor_display", "L3_heavy_protocol", "L4_iot_stack"):
            cand = sdir / f"{name}.ino"
            if cand.is_file():
                sketches[name] = cand.read_text()

    report = {
        "arduino_cli": str(CLI_BIN),
        "arduino_cli_version": subprocess.check_output([str(CLI_BIN), "version"], text=True).strip(),
        "logical_cpus": os.cpu_count(),
        "runs": args.runs,
    }

    if args.suite in ("cli", "all"):
        report["cli_queries"] = bench_cli_queries(home, cfg, args.runs)

    if args.suite in ("library", "all"):
        report["library_index"] = bench_library_index_parse(args.runs)

    if args.suite in ("avr", "all"):
        report["avr_uno"] = {}
        for name in ("L0_empty", "L1_blink", "L2_sensor_display", "L3_heavy_protocol"):
            if name in sketches:
                report["avr_uno"][name] = bench_standalone_compile(
                    work_root, "arduino:avr:uno", name, sketches[name],
                    args.runs, args.cold_runs if name == "L1_blink" else 1, cfg,
                )

    if args.suite in ("esp32", "all"):
        report["esp32_dev"] = {}
        if "L1_blink" in sketches:
            report["esp32_dev"]["L1_blink"] = bench_standalone_compile(
                work_root, "esp32:esp32:esp32", "L1_blink", sketches["L1_blink"],
                min(args.runs, 3), 1, cfg,
            )
        if args.include_esp32_l4 and "L4_iot_stack" in sketches:
            report["esp32_dev"]["L4_iot_stack"] = bench_standalone_compile(
                work_root, "esp32:esp32:esp32", "L4_iot_stack", sketches["L4_iot_stack"],
                1, 1, cfg,
            )

    results_dir = out_dir / "results"
    results_dir.mkdir(parents=True, exist_ok=True)
    out_path = results_dir / f"compile_floor{('_' + args.tag) if args.tag else ''}.json"
    out_path.write_text(json.dumps(report, indent=2))
    print(f"WROTE {out_path}")


if __name__ == "__main__":
    main()
