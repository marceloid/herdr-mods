#!/usr/bin/env python3
"""Extract the last assistant response from a focused Herdr terminal.

Supports structured Markdown transcripts for:
  - Antigravity CLI (`agy`) via /proc/<pid>/fd -> brain/<conv_id>/.system_generated/logs/transcript_full.jsonl
  - Pi (`pi`) via /proc/<pid>/fd or ~/.pi/agent/sessions/<encoded-cwd>/*.jsonl
  - Claude Code (`claude`) via /proc/<pid>/fd, CLAUDE_CONFIG_DIR, or ~/.claude/projects/<encoded-cwd>/*.jsonl
  - Codex (`codex`) via /proc/<pid>/fd, CODEX_HOME, or ~/.codex/sessions/**/rollout-*.jsonl

Falls back cleanly to `hc read --lines 400 <terminal>` for any other agent,
remote terminal, or when a transcript cannot be located.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any


def run_cmd(argv: list[str], timeout: float = 10.0) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        argv,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def get_hc_terminal(terminal: str) -> dict[str, Any]:
    res = run_cmd(["hc", "get", terminal, "--json"])
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or f"hc get {terminal} failed")
    return json.loads(res.stdout)


def descendant_pids(root_pid: int) -> list[int]:
    """Return root_pid and all descendant PIDs (breadth-first) by reading /proc."""
    children: dict[int, list[int]] = {}
    proc = Path("/proc")
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        try:
            stat = (entry / "stat").read_text(encoding="utf-8", errors="ignore")
            rparen = stat.rfind(")")
            if rparen == -1:
                continue
            rest = stat[rparen + 2 :].split()
            ppid = int(rest[1])
            children.setdefault(ppid, []).append(pid)
        except OSError:
            continue

    order: list[int] = []
    queue = [root_pid]
    seen = {root_pid}
    while queue:
        cur = queue.pop(0)
        order.append(cur)
        for ch in children.get(cur, []):
            if ch not in seen:
                seen.add(ch)
                queue.append(ch)
    return order


def proc_cmdline(pid: int) -> list[str]:
    try:
        raw = Path(f"/proc/{pid}/cmdline").read_bytes()
        return [p.decode("utf-8", errors="ignore") for p in raw.split(b"\0") if p]
    except OSError:
        return []


def proc_environ(pid: int) -> dict[str, str]:
    env: dict[str, str] = {}
    try:
        raw = Path(f"/proc/{pid}/environ").read_bytes()
        for item in raw.split(b"\0"):
            if b"=" in item:
                k, v = item.split(b"=", 1)
                env[k.decode("utf-8", errors="ignore")] = v.decode("utf-8", errors="ignore")
    except OSError:
        pass
    return env


def proc_fds(pid: int) -> list[str]:
    targets: list[str] = []
    fd_dir = Path(f"/proc/{pid}/fd")
    try:
        for entry in fd_dir.iterdir():
            try:
                targets.append(os.readlink(entry))
            except OSError:
                continue
    except OSError:
        pass
    return targets


def detect_agent(info: dict[str, Any], pids: list[int]) -> tuple[str, int | None]:
    """Return (agent_kind, agent_pid)."""
    status_app = ((info.get("status") or {}).get("app") or "").lower()
    fg = info.get("foreground") or {}
    fg_name = (fg.get("name") or "").lower()
    fg_pid = fg.get("pid")

    def normalize(name: str) -> str:
        n = name.lower()
        if n in ("antigravity", "agy", "antigravity-cli"):
            return "antigravity"
        if "claude" in n:
            return "claude"
        if "codex" in n:
            return "codex"
        if n == "pi" or n.startswith("pi-"):
            return "pi"
        return ""

    # First try to match an exact process in the pane's process tree
    for pid in reversed(pids):
        cmd = proc_cmdline(pid)
        if not cmd:
            continue
        joined = " ".join(cmd).lower()
        base = Path(cmd[0]).name.lower()
        kind = normalize(base)
        if not kind and len(cmd) > 1:
            # node / bun scripts (e.g. claude, pi, codex)
            for arg in cmd[1:3]:
                kind = normalize(Path(arg).name)
                if kind:
                    break
        if not kind:
            if "antigravity-cli" in joined or re.search(r"(^|/)agy(\s|$)", joined):
                kind = "antigravity"
            elif "claude" in joined and "claude-code" in joined:
                kind = "claude"
        if kind:
            return kind, pid

    kind = normalize(status_app) or normalize(fg_name)
    return kind, fg_pid if isinstance(fg_pid, int) else None


def read_jsonl_lines_reversed(path: Path) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return items
    for line in reversed(lines):
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
            if isinstance(obj, dict):
                items.append(obj)
        except json.JSONDecodeError:
            continue
    return items


# ---------------------------------------------------------------------------
# Antigravity CLI (`agy`)
# ---------------------------------------------------------------------------

def extract_antigravity(pids: list[int]) -> tuple[str | None, str]:
    conv_id: str | None = None
    uuid_re = re.compile(
        r"/(?:conversations|presence)/([0-9a-fA-F-]{36})\.(?:db|lock)$"
    )
    for pid in reversed(pids):
        for target in proc_fds(pid):
            m = uuid_re.search(target)
            if m:
                conv_id = m.group(1)
                break
        if conv_id:
            break

    brain_root = Path.home() / ".gemini" / "antigravity-cli" / "brain"
    candidates: list[Path] = []
    if conv_id:
        logs_dir = brain_root / conv_id / ".system_generated" / "logs"
        for fname in ("transcript_full.jsonl", "transcript.jsonl"):
            p = logs_dir / fname
            if p.is_file():
                candidates.append(p)
    elif brain_root.is_dir():
        found = list(brain_root.glob("*/.system_generated/logs/transcript_full.jsonl"))
        if not found:
            found = list(brain_root.glob("*/.system_generated/logs/transcript.jsonl"))
        found.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        candidates.extend(found[:2])

    for path in candidates:
        for obj in read_jsonl_lines_reversed(path):
            if obj.get("type") == "PLANNER_RESPONSE":
                content = obj.get("content") or obj.get("response") or ""
                if isinstance(content, str) and content.strip():
                    return content.strip(), "Antigravity (transcript)"
    return None, ""


# ---------------------------------------------------------------------------
# Pi (`pi`)
# ---------------------------------------------------------------------------

def extract_pi(pids: list[int], cwd: str) -> tuple[str | None, str]:
    candidates: list[Path] = []
    for pid in reversed(pids):
        for target in proc_fds(pid):
            if "/.pi/agent/sessions/" in target and target.endswith(".jsonl"):
                p = Path(target)
                if p.is_file():
                    candidates.append(p)

    sessions_root = Path.home() / ".pi" / "agent" / "sessions"
    if not candidates and sessions_root.is_dir():
        encoded = f"--{cwd.strip('/').replace('/', '-')}--"
        cwd_dir = sessions_root / encoded
        if cwd_dir.is_dir():
            files = sorted(cwd_dir.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)
            candidates.extend(files[:3])
        if not candidates:
            all_files = sorted(
                sessions_root.glob("*/*.jsonl"),
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            candidates.extend(all_files[:3])

    for path in candidates:
        for obj in read_jsonl_lines_reversed(path):
            if obj.get("type") != "message":
                continue
            msg = obj.get("message")
            if not isinstance(msg, dict) or msg.get("role") != "assistant":
                continue
            content = msg.get("content")
            text = _join_text_blocks(content)
            if text:
                return text, "Pi (transcript)"
    return None, ""


# ---------------------------------------------------------------------------
# Claude Code (`claude`)
# ---------------------------------------------------------------------------

def extract_claude(pids: list[int], cwd: str) -> tuple[str | None, str]:
    candidates: list[Path] = []
    claude_dirs: list[Path] = []

    for pid in reversed(pids):
        env = proc_environ(pid)
        cdir = env.get("CLAUDE_CONFIG_DIR")
        if cdir:
            p = Path(cdir)
            if p not in claude_dirs:
                claude_dirs.append(p)
        for target in proc_fds(pid):
            if "/projects/" in target and target.endswith(".jsonl"):
                p = Path(target)
                if p.is_file() and p not in candidates:
                    candidates.append(p)

    default_dir = Path.home() / ".claude"
    if default_dir not in claude_dirs:
        claude_dirs.append(default_dir)

    if not candidates:
        encoded_variants = {
            re.sub(r"[^A-Za-z0-9-]", "-", cwd),
            cwd.replace("/", "-"),
        }
        for cdir in claude_dirs:
            proj_root = cdir / "projects"
            if not proj_root.is_dir():
                continue
            for variant in encoded_variants:
                d = proj_root / variant
                if d.is_dir():
                    files = [
                        f for f in d.glob("*.jsonl") if not f.name.startswith("agent-")
                    ] or list(d.glob("*.jsonl"))
                    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
                    candidates.extend(files[:3])
            if not candidates:
                files = [
                    f for f in proj_root.glob("*/*.jsonl") if not f.name.startswith("agent-")
                ]
                files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
                candidates.extend(files[:3])

    for path in candidates:
        for obj in read_jsonl_lines_reversed(path):
            if obj.get("type") != "assistant":
                continue
            msg = obj.get("message")
            if not isinstance(msg, dict) or msg.get("role") != "assistant":
                continue
            text = _join_text_blocks(msg.get("content"))
            if text:
                return text, "Claude Code (transcript)"
    return None, ""


# ---------------------------------------------------------------------------
# Codex (`codex`)
# ---------------------------------------------------------------------------

def _codex_session_cwd(path: Path) -> str | None:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as f:
            for _ in range(10):
                line = f.readline()
                if not line:
                    break
                obj = json.loads(line)
                if obj.get("type") == "session_meta":
                    payload = obj.get("payload") or {}
                    if isinstance(payload, dict) and isinstance(payload.get("cwd"), str):
                        return payload["cwd"]
    except (OSError, json.JSONDecodeError):
        pass
    return None


def extract_codex(pids: list[int], cwd: str) -> tuple[str | None, str]:
    candidates: list[Path] = []
    codex_dirs: list[Path] = []

    for pid in reversed(pids):
        env = proc_environ(pid)
        cdir = env.get("CODEX_HOME")
        if cdir:
            p = Path(cdir)
            if p not in codex_dirs:
                codex_dirs.append(p)
        for target in proc_fds(pid):
            if "/sessions/" in target and target.endswith(".jsonl"):
                p = Path(target)
                if p.is_file() and p not in candidates:
                    candidates.append(p)

    default_dir = Path.home() / ".codex"
    if default_dir not in codex_dirs:
        codex_dirs.append(default_dir)

    if not candidates:
        all_files: list[Path] = []
        for cdir in codex_dirs:
            sess = cdir / "sessions"
            if sess.is_dir():
                all_files.extend(sess.rglob("*.jsonl"))
        all_files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        # Prefer sessions matching the terminal's cwd
        matched = [p for p in all_files[:20] if _codex_session_cwd(p) == cwd]
        candidates.extend(matched[:3] or all_files[:3])

    for path in candidates:
        for obj in read_jsonl_lines_reversed(path):
            typ = obj.get("type")
            payload = obj.get("payload")
            if not isinstance(payload, dict):
                continue
            if typ == "event_msg" and payload.get("type") == "agent_message":
                msg = payload.get("message")
                if isinstance(msg, str) and msg.strip():
                    return msg.strip(), "Codex (transcript)"
            if typ == "response_item" and payload.get("type") == "message" and payload.get("role") == "assistant":
                text = _join_text_blocks(payload.get("content"))
                if text:
                    return text, "Codex (transcript)"
    return None, ""


# ---------------------------------------------------------------------------
# Helpers & Universal fallback (`hc read`)
# ---------------------------------------------------------------------------

def _join_text_blocks(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for block in content:
        if isinstance(block, str) and block.strip():
            parts.append(block.strip())
        elif isinstance(block, dict):
            btype = block.get("type")
            if btype in ("text", "output_text"):
                t = block.get("text")
                if isinstance(t, str) and t.strip():
                    parts.append(t.strip())
    return "\n\n".join(parts).strip()


def extract_hc_read_fallback(terminal: str) -> tuple[str | None, str]:
    res = run_cmd(["hc", "read", "--lines", "400", terminal], timeout=12.0)
    if res.returncode != 0 or not res.stdout.strip():
        return None, ""
    lines = res.stdout.splitlines()
    # Trim trailing blank lines
    while lines and not lines[-1].strip():
        lines.pop()
    text = "\n".join(lines).strip()
    return (text, "Terminal scrollback (hc read)") if text else (None, "")


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Usage: extract_reply.py <terminal>"}))
        return 1

    terminal = sys.argv[1]
    is_remote = "/" in terminal

    try:
        info = get_hc_terminal(terminal)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1

    fg = info.get("foreground") or {}
    cwd = fg.get("cwd") or info.get("cwd") or str(Path.home())

    text: str | None = None
    source = ""
    agent = ""

    if not is_remote:
        root_pid = info.get("pid")
        pids = descendant_pids(root_pid) if isinstance(root_pid, int) else []
        agent, _agent_pid = detect_agent(info, pids)

        if agent == "antigravity":
            text, source = extract_antigravity(pids)
        elif agent == "pi":
            text, source = extract_pi(pids, cwd)
        elif agent == "claude":
            text, source = extract_claude(pids, cwd)
        elif agent == "codex":
            text, source = extract_codex(pids, cwd)

    if not text:
        text, source = extract_hc_read_fallback(terminal)

    if not text:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": f"Nenhuma resposta encontrada no terminal {terminal}.",
                }
            )
        )
        return 1

    ts = time.strftime("%Y%m%d-%H%M%S")
    fd, tmp_path = tempfile.mkstemp(prefix=f"herdr-reply-{ts}-", suffix=".md")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
        if not text.endswith("\n"):
            f.write("\n")

    print(
        json.dumps(
            {
                "ok": True,
                "file": tmp_path,
                "terminal": terminal,
                "cwd": cwd,
                "agent": agent or "terminal",
                "source": source,
                "chars": len(text),
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
