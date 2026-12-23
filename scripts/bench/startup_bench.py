#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Reproducible FlashCode startup, empty-WebKit floor, and GUI-parity harness."""
import argparse
import ctypes
import hashlib
import json
import os
import platform
import shutil
import signal
import statistics
import struct
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
RELEASE_DIR = REPO_ROOT / "src-tauri" / "target" / "release"
APP_BIN = RELEASE_DIR / "flashcode"
WIDTH, HEIGHT = 1280, 800
CLK_TCK = os.sysconf("SC_CLK_TCK")

L1_BLINK = """// Minimal blink + serial benchmark sketch (L1_blink)
const int LED = LED_BUILTIN;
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
"""


class XWindowAttributes(ctypes.Structure):
    _fields_ = [
        ("x", ctypes.c_int), ("y", ctypes.c_int),
        ("width", ctypes.c_int), ("height", ctypes.c_int),
        ("border_width", ctypes.c_int), ("depth", ctypes.c_int),
        ("visual", ctypes.c_void_p), ("root", ctypes.c_ulong),
        ("class_", ctypes.c_int), ("bit_gravity", ctypes.c_int),
        ("win_gravity", ctypes.c_int), ("backing_store", ctypes.c_int),
        ("backing_planes", ctypes.c_ulong), ("backing_pixel", ctypes.c_ulong),
        ("save_under", ctypes.c_int), ("colormap", ctypes.c_ulong),
        ("map_installed", ctypes.c_int), ("map_state", ctypes.c_int),
        ("all_event_masks", ctypes.c_long), ("your_event_mask", ctypes.c_long),
        ("do_not_propagate_mask", ctypes.c_long), ("override_redirect", ctypes.c_int),
        ("screen", ctypes.c_void_p),
    ]


def _load_x11():
    lib = ctypes.CDLL("libX11.so.6")
    lib.XOpenDisplay.restype = ctypes.c_void_p
    lib.XOpenDisplay.argtypes = [ctypes.c_char_p]
    lib.XDefaultRootWindow.restype = ctypes.c_ulong
    lib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    lib.XQueryTree.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.POINTER(ctypes.c_ulong)), ctypes.POINTER(ctypes.c_uint),
    ]
    lib.XQueryTree.restype = ctypes.c_int
    lib.XFetchName.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_char_p)]
    lib.XFetchName.restype = ctypes.c_int
    lib.XGetWindowAttributes.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(XWindowAttributes)
    ]
    lib.XGetWindowAttributes.restype = ctypes.c_int
    lib.XFree.argtypes = [ctypes.c_void_p]
    return lib


def find_window(x11, dpy, root, expected_title, min_w=1000, min_h=600):
    r = ctypes.c_ulong()
    p = ctypes.c_ulong()
    children = ctypes.POINTER(ctypes.c_ulong)()
    nchildren = ctypes.c_uint(0)
    if not x11.XQueryTree(
        dpy, root, ctypes.byref(r), ctypes.byref(p), ctypes.byref(children), ctypes.byref(nchildren)
    ):
        return None
    found = None
    try:
        for i in range(nchildren.value):
            win = children[i]
            name = ctypes.c_char_p()
            if x11.XFetchName(dpy, win, ctypes.byref(name)) and name.value:
                title = name.value.decode("utf-8", "replace")
                x11.XFree(ctypes.cast(name, ctypes.c_void_p))
                if title == expected_title:
                    attrs = XWindowAttributes()
                    if x11.XGetWindowAttributes(dpy, win, ctypes.byref(attrs)):
                        if attrs.map_state == 2 and attrs.width >= min_w and attrs.height >= min_h:
                            found = (win, attrs.width, attrs.height)
                            break
            elif name:
                x11.XFree(ctypes.cast(name, ctypes.c_void_p))
    finally:
        if children:
            x11.XFree(ctypes.cast(children, ctypes.c_void_p))
    return found


def run_cmd_text(cmd):
    try:
        out = subprocess.check_output(cmd, stderr=subprocess.STDOUT, text=True, timeout=10)
        return out.strip()
    except Exception:
        return ""


def capture_env(display: str, software_webkit: bool) -> dict:
    real_home = Path.home()
    cpu_model = ""
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break
    except OSError:
        pass
    mem_kb = 0
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemTotal:"):
                mem_kb = int(line.split()[1])
                break
    except OSError:
        pass
    dirty = run_cmd_text(["git", "-C", str(REPO_ROOT), "status", "--porcelain"])
    dirty_hash = hashlib.sha256(dirty.encode()).hexdigest()[:12] if dirty else "clean"
    cli_bin = RELEASE_DIR / "arduino-cli"
    ccache_bin = RELEASE_DIR / "ccache"
    lib_idx = real_home / ".arduino15" / "library_index.json"
    webkit_ver = run_cmd_text(["pkg-config", "--modversion", "webkit2gtk-4.1"])
    if not webkit_ver:
        pc_env = os.environ.copy()
        pc_env["PKG_CONFIG_PATH"] = "/usr/lib/x86_64-linux-gnu/pkgconfig:/usr/share/pkgconfig"
        try:
            webkit_ver = subprocess.check_output(
                ["pkg-config", "--modversion", "webkit2gtk-4.1"], env=pc_env, text=True, timeout=5
            ).strip()
        except Exception:
            webkit_ver = ""
    raw_cores = run_cmd_text([str(cli_bin if cli_bin.is_file() else "arduino-cli"), "core", "list", "--format", "json"])
    cores_summary = []
    try:
        parsed_cores = json.loads(raw_cores) if raw_cores else {}
        for p in parsed_cores.get("platforms", []):
            cores_summary.append({"id": p.get("id"), "version": p.get("installed_version")})
    except json.JSONDecodeError:
        pass
    return {
        "git_sha": run_cmd_text(["git", "-C", str(REPO_ROOT), "rev-parse", "--short", "HEAD"]),
        "git_dirty_count": len(dirty.splitlines()) if dirty else 0,
        "git_dirty_hash": dirty_hash,
        "build_profile": "release (lto=true, codegen-units=1, tauri/custom-protocol)",
        "cpu_model": cpu_model,
        "logical_cpus": os.cpu_count(),
        "ram_gib": round(mem_kb / (1024 * 1024), 2),
        "os": platform.platform(),
        "webkitgtk_version": webkit_ver,
        "arduino_cli_version": run_cmd_text([str(cli_bin if cli_bin.is_file() else "arduino-cli"), "version"]),
        "ccache_version": run_cmd_text([str(ccache_bin if ccache_bin.is_file() else "ccache"), "--version"]).splitlines()[0] if shutil.which("ccache") or ccache_bin.is_file() else "",
        "installed_cores": cores_summary,
        "library_index_bytes": lib_idx.stat().st_size if lib_idx.is_file() else 0,
        "display": display,
        "display_mode": "Xephyr software WebKit" if software_webkit else "native/composited",
        "page_cache": "warm (no drop_caches privileges)",
    }


def capture_xwd(display: str):
    t0 = time.perf_counter()
    p = subprocess.run(
        ["xwd", "-root", "-silent", "-display", display],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3,
    )
    t1 = time.perf_counter()
    buf = p.stdout
    if len(buf) < 100:
        return None
    h = struct.unpack(">25I", buf[:100])
    width, height = h[4], h[5]
    if width != WIDTH or height != HEIGHT:
        return None
    off = h[0] + h[19] * 12
    need = width * height * 4
    if len(buf) < off + need:
        return None
    arr = np.frombuffer(buf, dtype=np.uint8, offset=off, count=need).reshape(height, width, 4)
    return t0, t1, arr[:, :, 2::-1]


def capture_thread(display: str, stop_at: float, frames: list):
    while time.perf_counter() < stop_at:
        cap = capture_xwd(display)
        if cap is not None:
            t0, t1, rgb = cap
            frames.append({
                "t0": t0,
                "t1": t1,
                "mid": (t0 + t1) / 2.0,
                "top": rgb[6:44, 0:640].copy(),
                "side": rgb[48:785, 0:56].copy(),
                "nonblack": float(np.mean(np.any(rgb[::4, ::4] > 4, axis=2))),
            })
        time.sleep(0.005)


def descendants(pid: int) -> list:
    queue = [pid]
    out = []
    idx = 0
    while idx < len(queue):
        cur = queue[idx]
        idx += 1
        out.append(cur)
        try:
            txt = Path(f"/proc/{cur}/task/{cur}/children").read_text().strip()
            if txt:
                queue.extend(int(c) for c in txt.split())
        except OSError:
            pass
    return out


def classify_comm(comm: str, root_name: str) -> str:
    if comm == root_name:
        return "flashcode" if root_name == "flashcode" else "host"
    if "WebKitWebProces" in comm or "WebKitWebProcess" in comm:
        return "WebKitWebProcess"
    if "WebKitNetworkPr" in comm or "WebKitNetworkProcess" in comm:
        return "WebKitNetworkProcess"
    return "other"


def tree_metrics_by_role(root_pid: int, root_name: str = "flashcode") -> dict:
    total_cpu = 0.0
    total_rss_kb = 0
    total_pss_kb = 0
    by_role = {}
    procs = []
    for pid in descendants(root_pid):
        try:
            comm = Path(f"/proc/{pid}/comm").read_text().strip()
            stat = Path(f"/proc/{pid}/stat").read_text()
            fields = stat[stat.rfind(")") + 2:].split()
            cpu = (int(fields[11]) + int(fields[12])) / CLK_TCK
            rss_kb = int(fields[21]) * 4
        except (OSError, IndexError, ValueError):
            continue
        pss_kb = 0
        try:
            for line in Path(f"/proc/{pid}/smaps_rollup").read_text().splitlines():
                if line.startswith("Pss:"):
                    pss_kb = int(line.split()[1])
                    break
        except OSError:
            pass
        role = classify_comm(comm, root_name)
        total_cpu += cpu
        total_rss_kb += rss_kb
        total_pss_kb += pss_kb
        slot = by_role.setdefault(role, {"cpu_s": 0.0, "rss_mb": 0.0, "pss_mb": 0.0, "count": 0})
        slot["cpu_s"] = round(slot["cpu_s"] + cpu, 3)
        slot["rss_mb"] = round(slot["rss_mb"] + rss_kb / 1024.0, 1)
        slot["pss_mb"] = round(slot["pss_mb"] + pss_kb / 1024.0, 1)
        slot["count"] += 1
        procs.append({
            "pid": pid,
            "comm": comm,
            "role": role,
            "cpu_s": round(cpu, 3),
            "rss_mb": round(rss_kb / 1024.0, 1),
            "pss_mb": round(pss_kb / 1024.0, 1),
        })
    return {
        "cpu_s": round(total_cpu, 3),
        "rss_mb": round(total_rss_kb / 1024.0, 1),
        "pss_mb": round(total_pss_kb / 1024.0, 1),
        "procs": len(procs),
        "by_role": by_role,
        "pids": procs,
    }


def setup_home(home: Path, mode: str):
    real_home = Path.home()
    home.mkdir(parents=True, exist_ok=True)
    a15 = home / ".arduino15"
    if not a15.exists() and not a15.is_symlink():
        a15.symlink_to(real_home / ".arduino15")
    if mode == "freshlibs":
        (home / "Arduino" / "libraries").mkdir(parents=True, exist_ok=True)
    else:
        ard = home / "Arduino"
        if not ard.exists() and not ard.is_symlink():
            ard.symlink_to(real_home / "Arduino")
    (home / ".config" / "flashcode" / "cache").mkdir(parents=True, exist_ok=True)


def kill_pg(proc):
    try:
        pgid = os.getpgid(proc.pid)
    except ProcessLookupError:
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        proc.wait(timeout=3.0)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            pass


def make_app_env(home: Path, display: str, software_webkit: bool, trace_file: Path | None):
    env = os.environ.copy()
    env["HOME"] = str(home)
    env["DISPLAY"] = display
    env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
    for k in ("XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"):
        env.pop(k, None)
    if software_webkit:
        env["WEBKIT_DISABLE_COMPOSITING_MODE"] = "1"
    else:
        env.pop("WEBKIT_DISABLE_COMPOSITING_MODE", None)
    if trace_file is not None:
        env["FLASHCODE_PERF_TRACE"] = "1"
        env["FLASHCODE_PERF_TRACE_FILE"] = str(trace_file)
    else:
        env.pop("FLASHCODE_PERF_TRACE", None)
        env.pop("FLASHCODE_PERF_TRACE_FILE", None)
    return env


def ensure_warm_profile(warm_home: Path, display: str, software_webkit: bool):
    if (warm_home / ".config" / "flashcode" / ".starter-libs-v2").is_file() and (
        warm_home / ".config" / "flashcode" / "cache" / "boards_v1.json"
    ).is_file():
        return
    if warm_home.exists():
        shutil.rmtree(warm_home)
    setup_home(warm_home, "warm")
    env = make_app_env(warm_home, display, software_webkit, None)
    x11 = _load_x11()
    dpy = x11.XOpenDisplay(display.encode())
    root = x11.XDefaultRootWindow(dpy)
    proc = subprocess.Popen(
        [str(APP_BIN)], cwd=str(RELEASE_DIR), env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )
    try:
        t0 = time.perf_counter()
        while time.perf_counter() - t0 < 10.0:
            if find_window(x11, dpy, root, "FlashCode IDE"):
                break
            time.sleep(0.02)
        time.sleep(1.5)
        subprocess.run(["xdotool", "mousemove", "640", "400", "click", "1"], env=env,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.2)
        subprocess.run(["xdotool", "key", "ctrl+n"], env=env,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        marker = warm_home / ".config" / "flashcode" / "cache" / "boards_v1.json"
        starter_marker = warm_home / ".config" / "flashcode" / ".starter-libs-v2"
        t1 = time.perf_counter()
        while time.perf_counter() - t1 < 25.0 and not (marker.is_file() and starter_marker.is_file()):
            time.sleep(0.2)
        time.sleep(1.5)
    finally:
        kill_pg(proc)
        time.sleep(0.5)


def parse_trace_file(path: Path | None) -> list:
    if path is None or not path.is_file():
        return []
    records = []
    for line in path.read_text(errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return records


def stats(vals):
    clean = [v for v in vals if v is not None]
    if not clean:
        return None
    return {
        "n": len(clean),
        "median": round(statistics.median(clean), 1),
        "min": round(min(clean), 1),
        "max": round(max(clean), 1),
        "stdev": round(statistics.stdev(clean), 1) if len(clean) > 1 else 0.0,
    }


def run_startup_once(mode: str, run_idx: int, out_dir: Path, warm_home: Path, args):
    if mode == "warm":
        home = warm_home
    else:
        run_root = out_dir / "profiles" / mode / f"run{run_idx}"
        if run_root.exists():
            shutil.rmtree(run_root)
        home = run_root / "home"
        setup_home(home, mode)

    logdir = out_dir / "logs" / mode / f"run{run_idx}"
    if logdir.exists():
        shutil.rmtree(logdir)
    logdir.mkdir(parents=True, exist_ok=True)
    trace_file = (logdir / "perf_trace.jsonl") if args.trace else None

    cfg_dir = home / ".config" / "flashcode"
    marker_paths = {
        "config_yaml": cfg_dir / "arduino-cli.yaml",
        "starter_marker": cfg_dir / ".starter-libs-v2",
        "boards_cache": cfg_dir / "cache" / "boards_v1.json",
        "lib_catalog": cfg_dir / "cache" / "lib_catalog_v2.json",
    }
    existing = {k: p.exists() for k, p in marker_paths.items()}
    env = make_app_env(home, args.display, not args.no_software_webkit, trace_file)

    x11 = _load_x11()
    dpy = x11.XOpenDisplay(args.display.encode())
    root = x11.XDefaultRootWindow(dpy)
    t_spawn = time.perf_counter()
    with open(logdir / "app.out", "wb") as out, open(logdir / "app.err", "wb") as err:
        proc = subprocess.Popen(
            [str(APP_BIN)], cwd=str(RELEASE_DIR), env=env,
            stdout=out, stderr=err, start_new_session=True,
        )

    frames = []
    cap_t = threading.Thread(
        target=capture_thread, args=(args.display, t_spawn + args.capture_s, frames), daemon=True
    )
    cap_t.start()

    marker_times = {}
    stop_poll = threading.Event()

    def marker_poller():
        while not stop_poll.is_set() and time.perf_counter() < t_spawn + args.total_s:
            for k, p in marker_paths.items():
                if k not in marker_times and not existing[k] and p.exists():
                    marker_times[k] = round((time.perf_counter() - t_spawn) * 1000.0, 1)
            time.sleep(0.02)

    mp = threading.Thread(target=marker_poller, daemon=True)
    mp.start()

    t_window = None
    win_info = None
    while time.perf_counter() - t_spawn < 8.0:
        found = find_window(x11, dpy, root, "FlashCode IDE")
        if found:
            t_window = time.perf_counter() - t_spawn
            win_info = {"id": hex(found[0]), "w": found[1], "h": found[2]}
            break
        time.sleep(0.002)

    cap_t.join(timeout=args.capture_s + 2.0)
    metrics_capture = tree_metrics_by_role(proc.pid)
    time.sleep(max(0.0, t_spawn + args.total_s - time.perf_counter()))
    stop_poll.set()
    mp.join(timeout=0.5)
    metrics_final = tree_metrics_by_role(proc.pid)
    alive = proc.poll() is None
    kill_pg(proc)
    time.sleep(0.35)

    frame_diff = []
    t_first = t_shell = t_top = t_ready = t_stable = None
    if frames:
        ref = frames[-1]
        for fr in frames:
            top_sim = float(np.mean(np.all(np.abs(fr["top"].astype(np.int16) - ref["top"].astype(np.int16)) <= 8, axis=2)))
            side_sim = float(np.mean(np.all(np.abs(fr["side"].astype(np.int16) - ref["side"].astype(np.int16)) <= 8, axis=2)))
            frame_diff.append({
                "t": round((fr["mid"] - t_spawn) * 1000.0, 1),
                "nonblack": round(fr["nonblack"], 4),
                "top_sim": round(top_sim, 4),
                "side_sim": round(side_sim, 4),
            })
        t_first = next((d["t"] for d in frame_diff if d["nonblack"] > 0.02), None)
        t_shell = next((d["t"] for d in frame_diff if d["top_sim"] >= 0.35 and d["side_sim"] >= 0.75), None)
        t_top = next((d["t"] for d in frame_diff if d["top_sim"] >= 0.97), None)
        t_ready = next((d["t"] for d in frame_diff if d["top_sim"] >= 0.97 and d["side_sim"] >= 0.97), None)
        t_stable = next((d["t"] for d in frame_diff if d["top_sim"] >= 0.995 and d["side_sim"] >= 0.995), None)

    result = {
        "run": run_idx,
        "mode": mode,
        "traced": args.trace,
        "window_map_ms": round(t_window * 1000.0, 1) if t_window is not None else None,
        "window": win_info,
        "first_content_ms": t_first,
        "shell_ms": t_shell,
        "topbar_paint_ms": t_top,
        "ui_ready_ms": t_ready,
        "ui_stable_ms": t_stable,
        "marker_times_ms": marker_times,
        "metrics_capture_end": metrics_capture,
        "metrics_final": metrics_final,
        "trace_events": parse_trace_file(trace_file),
        "alive": alive,
    }
    print(json.dumps({k: v for k, v in result.items() if k != "trace_events"}), flush=True)
    return result


EMPTY_WEBKIT_SNIPPET = r"""
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2
win = Gtk.Window(title="FlashCode Empty Floor")
win.set_default_size(1280, 800)
win.connect("destroy", Gtk.main_quit)
wv = WebKit2.WebView()
wv.load_html("<!doctype html><html><body style='margin:0;background:#111;color:#eee'>ok</body></html>", None)
win.add(wv)
win.show_all()
Gtk.main()
"""


def run_empty_webkit(out_dir: Path, args):
    results = []
    x11 = _load_x11()
    dpy = x11.XOpenDisplay(args.display.encode())
    root = x11.XDefaultRootWindow(dpy)
    for i in range(1, args.runs + 1):
        env = os.environ.copy()
        env["DISPLAY"] = args.display
        env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
        if not args.no_software_webkit:
            env["WEBKIT_DISABLE_COMPOSITING_MODE"] = "1"
        t_spawn = time.perf_counter()
        proc = subprocess.Popen(
            [sys.executable, "-c", EMPTY_WEBKIT_SNIPPET],
            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
        )
        t_win = None
        while time.perf_counter() - t_spawn < 8.0:
            if find_window(x11, dpy, root, "FlashCode Empty Floor"):
                t_win = round((time.perf_counter() - t_spawn) * 1000.0, 1)
                break
            time.sleep(0.002)
        t_paint = None
        while time.perf_counter() - t_spawn < 3.0:
            cap = capture_xwd(args.display)
            if cap is not None:
                nonblack = float(np.mean(np.any(cap[2][::4, ::4] > 4, axis=2)))
                if nonblack > 0.5:
                    t_paint = round((((cap[0] + cap[1]) / 2.0) - t_spawn) * 1000.0, 1)
                    break
            time.sleep(0.01)
        time.sleep(max(0.0, t_spawn + args.total_s - time.perf_counter()))
        metrics = tree_metrics_by_role(proc.pid, root_name=Path(sys.executable).name)
        kill_pg(proc)
        time.sleep(0.3)
        rec = {
            "run": i,
            "window_map_ms": t_win,
            "first_paint_ms": t_paint,
            "metrics_final": metrics,
        }
        results.append(rec)
        print(json.dumps(rec), flush=True)

    summary = {
        "mode": "empty_webkit",
        "env": capture_env(args.display, not args.no_software_webkit),
        "window_map_ms": stats([r["window_map_ms"] for r in results]),
        "first_paint_ms": stats([r["first_paint_ms"] for r in results]),
        "pss_final_mb": stats([r["metrics_final"]["pss_mb"] for r in results]),
        "rss_final_mb": stats([r["metrics_final"]["rss_mb"] for r in results]),
        "cpu_final_s": stats([r["metrics_final"]["cpu_s"] for r in results]),
        "runs": results,
    }
    out_path = out_dir / "results" / f"empty_webkit{('_' + args.tag) if args.tag else ''}.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, indent=2))
    print("SUMMARY", json.dumps({k: v for k, v in summary.items() if k != "runs"}, indent=2))


def sample_role_cpu_delta(root_pid: int, window_s: float) -> dict:
    a = tree_metrics_by_role(root_pid)
    t0 = time.perf_counter()
    time.sleep(window_s)
    b = tree_metrics_by_role(root_pid)
    dt = max(time.perf_counter() - t0, 1e-6)
    deltas = {}
    for role, sb in b["by_role"].items():
        sa = a["by_role"].get(role, {"cpu_s": 0.0})
        deltas[role] = round(((sb["cpu_s"] - sa["cpu_s"]) / dt) * 100.0, 1)
    return {"window_s": round(dt, 2), "cpu_pct_of_one_core": deltas}


def wait_for_ipc_exits(trace_file: Path, expected_count: int, timeout_s: float) -> list:
    deadline = time.perf_counter() + timeout_s
    while time.perf_counter() < deadline:
        events = parse_trace_file(trace_file)
        exits = [e for e in events if e.get("span") == "compile.ipc_exit"]
        if len(exits) >= expected_count:
            return events
        time.sleep(0.15)
    return parse_trace_file(trace_file)


def run_gui_parity(out_dir: Path, args):
    run_dir = out_dir / "gui_parity"
    if run_dir.exists():
        shutil.rmtree(run_dir)
    home = run_dir / "home"
    setup_home(home, "fresh")
    trace_file = run_dir / "gui_parity_trace.jsonl"
    env = make_app_env(home, args.display, not args.no_software_webkit, trace_file)

    def xdo(*cmd):
        subprocess.run(["xdotool", *cmd], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def set_clip(text: str):
        p = subprocess.Popen(["xclip", "-selection", "clipboard", "-i"], env=env, stdin=subprocess.PIPE)
        p.communicate(text.encode())

    x11 = _load_x11()
    dpy = x11.XOpenDisplay(args.display.encode())
    root = x11.XDefaultRootWindow(dpy)
    proc = subprocess.Popen(
        [str(APP_BIN)], cwd=str(RELEASE_DIR), env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )
    try:
        t0 = time.perf_counter()
        while time.perf_counter() - t0 < 10.0:
            if find_window(x11, dpy, root, "FlashCode IDE"):
                break
            time.sleep(0.02)
        time.sleep(5.5)
        idle_cpu = sample_role_cpu_delta(proc.pid, 2.0)

        xdo("mousemove", "640", "300", "click", "1")
        xdo("key", "--clearmodifiers", "ctrl+n")
        time.sleep(1.5)
        xdo("mousemove", "650", "200", "click", "1")
        time.sleep(0.25)
        xdo("key", "--clearmodifiers", "ctrl+a")
        time.sleep(0.15)
        set_clip(L1_BLINK)
        xdo("key", "--clearmodifiers", "ctrl+v")
        time.sleep(0.8)

        # Trigger cold, noop, edit compiles
        xdo("key", "--clearmodifiers", "ctrl+b")
        events = wait_for_ipc_exits(trace_file, 1, 60.0)
        time.sleep(1.0)
        xdo("key", "--clearmodifiers", "ctrl+b")
        events = wait_for_ipc_exits(trace_file, 2, 60.0)
        time.sleep(1.0)
        set_clip(L1_BLINK + "\nstatic volatile unsigned int perf_edit_salt = 1u;\n")
        xdo("mousemove", "650", "200", "click", "1")
        time.sleep(0.25)
        xdo("key", "--clearmodifiers", "ctrl+a")
        time.sleep(0.15)
        xdo("key", "--clearmodifiers", "ctrl+v")
        time.sleep(0.8)
        xdo("key", "--clearmodifiers", "ctrl+b")
        events = wait_for_ipc_exits(trace_file, 3, 60.0)
        time.sleep(0.5)
        metrics_end = tree_metrics_by_role(proc.pid)
        # Capture final frame while the window is still mapped (before kill_pg).
        try:
            cap = capture_xwd(args.display)
            if cap is not None:
                from PIL import Image
                Image.fromarray(cap[2]).save(run_dir / "final.png")
        except Exception:
            pass
    finally:
        kill_pg(proc)

    # Split events into compile runs by compile.ipc_enter -> compile.ipc_exit
    runs = []
    cur = None
    for ev in events:
        if ev.get("span") == "compile.ipc_enter":
            cur = {"spans": {}}
        elif cur is not None:
            span = ev.get("span", "")
            if span.startswith("compile.") or span == "stream.summary":
                cur["spans"][span] = {
                    "dur_ms": round(ev.get("dur_us", 0) / 1000.0, 3),
                    "meta": ev.get("meta"),
                }
            if span == "compile.ipc_exit":
                total = cur["spans"]["compile.ipc_exit"]["dur_ms"]
                child_keys = [
                    "compile.lock_wait", "compile.engine_init", "compile.prepare_sketch",
                    "compile.sanitize_profile", "compile.sketch_layout", "compile.ensure_config",
                    "compile.ensure_core", "compile.ccache_sync", "compile.cli_exec",
                    "compile.remap_output", "compile.diag_parse", "compile.state_save",
                ]
                child_sum = sum(cur["spans"].get(k, {}).get("dur_ms", 0.0) for k in child_keys)
                cur["child_sum_ms"] = round(child_sum, 3)
                cur["coverage_pct"] = round((child_sum / total) * 100.0, 2) if total > 0 else 0.0
                runs.append(cur)
                cur = None

    payload = {
        "mode": "gui_parity",
        "env": capture_env(args.display, not args.no_software_webkit),
        "idle_cpu": idle_cpu,
        "metrics_end": metrics_end,
        "compile_runs": runs,
        "trace_file": str(trace_file),
    }
    out_path = out_dir / "results" / f"gui_parity{('_' + args.tag) if args.tag else ''}.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2))
    print(json.dumps(payload, indent=2))
    if len(runs) == 0:
        raise SystemExit("gui_parity recorded 0 compile runs (is custom-protocol embedded?)")


def summarize_startup_runs(mode: str, results: list, env_info: dict) -> dict:
    def role_pss_stats(role: str):
        return stats([
            r["metrics_final"]["by_role"].get(role, {}).get("pss_mb", 0.0)
            for r in results
        ])

    def span_stats(span_name: str):
        vals = []
        for r in results:
            for ev in r.get("trace_events", []):
                if ev.get("span") == span_name:
                    vals.append(ev.get("dur_us", 0) / 1000.0)
                    break
        return stats(vals)

    return {
        "mode": mode,
        "env": env_info,
        "runs": len(results),
        "window_map_ms": stats([r["window_map_ms"] for r in results]),
        "first_content_ms": stats([r["first_content_ms"] for r in results]),
        "shell_ms": stats([r["shell_ms"] for r in results]),
        "topbar_paint_ms": stats([r["topbar_paint_ms"] for r in results]),
        "ui_ready_ms": stats([r["ui_ready_ms"] for r in results]),
        "ui_stable_ms": stats([r["ui_stable_ms"] for r in results]),
        "cpu_capture_end_s": stats([r["metrics_capture_end"]["cpu_s"] for r in results]),
        "cpu_final_s": stats([r["metrics_final"]["cpu_s"] for r in results]),
        "pss_final_mb": stats([r["metrics_final"]["pss_mb"] for r in results]),
        "rss_final_mb": stats([r["metrics_final"]["rss_mb"] for r in results]),
        "pss_by_role_mb": {
            "flashcode": role_pss_stats("flashcode"),
            "WebKitWebProcess": role_pss_stats("WebKitWebProcess"),
            "WebKitNetworkProcess": role_pss_stats("WebKitNetworkProcess"),
            "other": role_pss_stats("other"),
        },
        "marker_config_yaml_ms": stats([r["marker_times_ms"].get("config_yaml") for r in results]),
        "marker_starter_ms": stats([r["marker_times_ms"].get("starter_marker") for r in results]),
        "marker_boards_cache_ms": stats([r["marker_times_ms"].get("boards_cache") for r in results]),
        "marker_lib_catalog_ms": stats([r["marker_times_ms"].get("lib_catalog") for r in results]),
        "trace_spans_ms": {
            s: span_stats(s)
            for s in (
                "bootstrap.managed_config", "bootstrap.starter_libs",
                "bootstrap.resume_queue", "bootstrap.core_list",
                "boards.get_default", "boards.listall_exec",
                "catalog.prewarm_installed", "catalog.disk_cache_read",
                "catalog.prewarm_index_parse", "catalog.disk_cache_write",
            )
        },
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["warm", "fresh", "freshlibs", "empty-webkit", "gui-parity"])
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--capture-s", type=float, default=4.2)
    ap.add_argument("--total-s", type=float, default=7.5)
    ap.add_argument("--display", default=":99")
    ap.add_argument("--no-software-webkit", action="store_true")
    ap.add_argument("--trace", action="store_true")
    ap.add_argument("--out-dir", default=str(Path(tempfile.gettempdir()) / "flashcode-bench"))
    ap.add_argument("--warm-home", default="")
    ap.add_argument("--tag", default="")
    args = ap.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    if args.mode == "empty-webkit":
        run_empty_webkit(out_dir, args)
        return
    if args.mode == "gui-parity":
        run_gui_parity(out_dir, args)
        return

    warm_home = Path(args.warm_home) if args.warm_home else (out_dir / "profiles" / "warm" / "home")
    if args.mode == "warm":
        ensure_warm_profile(warm_home, args.display, not args.no_software_webkit)

    env_info = capture_env(args.display, not args.no_software_webkit)
    results = [run_startup_once(args.mode, i, out_dir, warm_home, args) for i in range(1, args.runs + 1)]
    suffix = f"_{args.tag}" if args.tag else ""
    results_dir = out_dir / "results"
    results_dir.mkdir(parents=True, exist_ok=True)
    (results_dir / f"startup_{args.mode}{suffix}.json").write_text(json.dumps(results, indent=2))
    summary = summarize_startup_runs(args.mode, results, env_info)
    (results_dir / f"startup_{args.mode}{suffix}_summary.json").write_text(json.dumps(summary, indent=2))
    print("SUMMARY", json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
