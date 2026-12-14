#!/usr/bin/env bash
set -euo pipefail

TMP_FILE="${1:?missing temp file}"
TARGET_TERMINAL="${2:?missing target terminal}"
TARGET_PANE="${3:-}"
TARGET_CWD="${4:-$HOME}"
SOURCE_LABEL="${5:-agente}"

PENDING_FILE="/tmp/herdr-edit-last-reply-pending.json"

launch_editor() {
  if command -v omarchy-launch-editor >/dev/null 2>&1; then
    omarchy-launch-editor --terminal "$TMP_FILE"
  elif [[ -n "${VISUAL:-}" ]]; then
    "$VISUAL" "$TMP_FILE"
  elif [[ -n "${EDITOR:-}" ]]; then
    # shellcheck disable=SC2086
    $EDITOR "$TMP_FILE"
  else
    nvim "$TMP_FILE"
  fi
}

launch_editor

# If user cleared or deleted the file, clean up and exit silently
if [[ ! -s "$TMP_FILE" ]]; then
  rm -f "$TMP_FILE"
  exit 0
fi

# Hand off directly to Herdr's native dialog mod BEFORE exiting so the split
# closes cleanly behind the dimmed backdrop (zero popup swap, zero resize flicker)
if command -v herdr-app >/dev/null 2>&1; then
  python3 - "$PENDING_FILE" "$TMP_FILE" "$TARGET_TERMINAL" "$TARGET_PANE" "$TARGET_CWD" "$SOURCE_LABEL" <<'PY'
import json, sys
from pathlib import Path

pending, tmp_file, terminal, pane, cwd, source = sys.argv[1:7]
content = Path(tmp_file).read_text(encoding="utf-8", errors="replace")
Path(pending).write_text(
    json.dumps(
        {
            "file": tmp_file,
            "terminal": terminal,
            "pane": pane or None,
            "cwd": cwd,
            "source": source,
            "content": content,
        },
        ensure_ascii=False,
    ),
    encoding="utf-8",
)
PY
  herdr-app do mod.open --name edit-last-reply-menu >/dev/null 2>&1 || true
  exit 0
fi

# Fallback if herdr-app CLI is unavailable: simple single-keystroke menu
clear
printf 'O que fazer com o texto editado? (%s)\n\n' "$SOURCE_LABEL"
printf '  [1/c] Copiar para o clipboard\n'
printf '  [2/e] Enviar de volta ao agente (%s)\n' "$TARGET_TERMINAL"
printf '  [3/s] Salvar em arquivo (.md)\n'
printf '  [4/q] Descartar e fechar\n\n'
read -r -n 1 -p 'Escolha: ' key || key='q'
printf '\n'
case "$key" in
  1|c|C)
    setsid -f wl-copy < "$TMP_FILE" >/dev/null 2>&1 || wl-copy < "$TMP_FILE"
    rm -f "$TMP_FILE"
    ;;
  2|e|E)
    hc send "$TARGET_TERMINAL" -- "$(cat "$TMP_FILE")"
    rm -f "$TMP_FILE"
    ;;
  3|s|S)
    dest="${TARGET_CWD%/}/resposta-$(date +%Y%m%d-%H%M%S).md"
    read -r -e -i "$dest" -p 'Salvar em: ' dest
    mkdir -p "$(dirname "$dest")"
    mv "$TMP_FILE" "$dest"
    ;;
  *)
    rm -f "$TMP_FILE"
    ;;
esac
