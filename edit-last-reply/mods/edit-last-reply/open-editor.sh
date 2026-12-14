#!/usr/bin/env bash
set -euo pipefail

MOD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 - "$MOD_DIR" "${HC_TERMINAL_ID:-}" <<'PY'
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

mod_dir = Path(sys.argv[1])
self_term = sys.argv[2]

def fail(msg: str) -> None:
    sys.stderr.write(f"Editar última resposta: {msg}\n")
    time.sleep(1.2)
    raise SystemExit(0)

# 1. Identify the split's originating sibling pane via `herdr-app ls`
ls_res = subprocess.run(["herdr-app", "ls"], capture_output=True, text=True, check=False)
if ls_res.returncode != 0:
    fail(ls_res.stderr.strip() or "herdr-app ls falhou.")

data = json.loads(ls_res.stdout)
target = None
for space in data.get("spaces", []):
    for tab in space.get("tabs", []):
        terms = tab.get("terminals", [])
        idx = next((i for i, t in enumerate(terms) if t.get("terminal") == self_term), None)
        if idx is not None:
            if idx > 0:
                target = terms[idx - 1]
            elif len(terms) > 1:
                target = terms[1]
            break
    if target:
        break

if not target:
    for space in data.get("spaces", []):
        if not space.get("active"):
            continue
        for tab in space.get("tabs", []):
            if not tab.get("active"):
                continue
            for t in tab.get("terminals", []):
                if t.get("terminal") != self_term:
                    target = t
                    break

if not target or not target.get("terminal"):
    fail("Nenhum terminal de origem encontrado nesta aba.")

target_terminal = target["terminal"]
target_pane = target.get("pane") or ""

# 2. Run extract_reply in-process (zero extra subprocess startup)
spec = importlib.util.spec_from_file_location("extract_reply", str(mod_dir / "extract_reply.py"))
ext = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ext)

try:
    info = ext.get_hc_terminal(target_terminal)
except Exception as exc:
    fail(str(exc))

fg = info.get("foreground") or {}
cwd = fg.get("cwd") or info.get("cwd") or str(Path.home())

text = None
source = ""
if "/" not in target_terminal:
    root_pid = info.get("pid")
    pids = ext.descendant_pids(root_pid) if isinstance(root_pid, int) else []
    agent, _ = ext.detect_agent(info, pids)
    if agent == "antigravity":
        text, source = ext.extract_antigravity(pids)
    elif agent == "pi":
        text, source = ext.extract_pi(pids, cwd)
    elif agent == "claude":
        text, source = ext.extract_claude(pids, cwd)
    elif agent == "codex":
        text, source = ext.extract_codex(pids, cwd)

if not text:
    text, source = ext.extract_hc_read_fallback(target_terminal)

if not text:
    fail(f"Nenhuma resposta encontrada no terminal {target_terminal}.")

ts = time.strftime("%Y%m%d-%H%M%S")
fd, tmp_path = tempfile.mkstemp(prefix=f"herdr-reply-{ts}-", suffix=".md")
with os.fdopen(fd, "w", encoding="utf-8") as f:
    f.write(text)
    if not text.endswith("\n"):
        f.write("\n")

# 3. Hand straight into edit-session.sh (replaces this process cleanly)
session_script = str(mod_dir / "edit-session.sh")
os.execv(
    session_script,
    [session_script, tmp_path, target_terminal, target_pane, cwd, source or "agente"],
)
PY
