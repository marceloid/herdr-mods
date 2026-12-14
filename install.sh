#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
MODE="symlink"
TARGETS=()

usage() {
  cat <<'EOF'
Usage: ./install.sh [--copy | --symlink] [mod-name ...]

Installs Herdr mods from this repository into $HERDR_APP_HOME (default: ~/.config/herdr-app).
  --symlink   Symlink mods into ~/.config/herdr-app/mods/ (default)
  --copy      Copy mod files instead of symlinking
  mod-name    One or more mod folder names (default: all mods in repo)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --copy) MODE="copy"; shift ;;
    --symlink) MODE="symlink"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) TARGETS+=("$1"); shift ;;
  esac
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  for d in "$REPO_DIR"/*/; do
    [[ -d "${d}mods" ]] || continue
    TARGETS+=("$(basename "$d")")
  done
fi

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  echo "Nenhum mod encontrado em $REPO_DIR" >&2
  exit 1
fi

mkdir -p "$HERDR_HOME/mods"

merge_keys() {
  local src_keys="$1"
  local dst_keys="$HERDR_HOME/keys.json"
  [[ -f "$src_keys" ]] || return 0

  python3 - "$src_keys" "$dst_keys" <<'PY'
import json, sys
from pathlib import Path

src_path = Path(sys.argv[1])
dst_path = Path(sys.argv[2])

src = json.loads(src_path.read_text(encoding="utf-8"))
if dst_path.exists():
    dst = json.loads(dst_path.read_text(encoding="utf-8"))
else:
    dst = {}

added = []
skipped = []
for section, bindings in src.items():
    if not isinstance(bindings, dict):
        continue
    sec = dst.setdefault(section, {})
    for key, action in bindings.items():
        if key not in sec:
            sec[key] = action
            added.append(f"{section}.{key} -> {action}")
        elif sec[key] != action:
            skipped.append(f"{section}.{key} (já existe: {sec[key]!r}, mantido)")

if added:
    dst_path.write_text(json.dumps(dst, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    for item in added:
        print(f"  + key: {item}")
for item in skipped:
    print(f"  ! key ignorada: {item}")
PY
}

for pkg in "${TARGETS[@]}"; do
  pkg_dir="$REPO_DIR/$pkg"
  if [[ ! -d "$pkg_dir/mods" ]]; then
    echo "Erro: pasta '$pkg' não contém subpasta mods/." >&2
    exit 1
  fi

  echo "==> Instalando pacote: $pkg ($MODE)"
  for mod_src in "$pkg_dir"/mods/*/; do
    [[ -d "$mod_src" ]] || continue
    mod_name="$(basename "$mod_src")"
    mod_src="${mod_src%/}"
    mod_dst="$HERDR_HOME/mods/$mod_name"

    if [[ "$MODE" == "symlink" ]]; then
      if [[ -L "$mod_dst" ]]; then
        rm -f "$mod_dst"
      elif [[ -e "$mod_dst" ]]; then
        backup="${mod_dst}.bak-$(date +%Y%m%d-%H%M%S)"
        echo "  ! Backup de instalação existente: $backup"
        mv "$mod_dst" "$backup"
      fi
      ln -s "$mod_src" "$mod_dst"
      echo "  ✓ symlink: $mod_dst -> $mod_src"
    else
      rm -rf "$mod_dst"
      cp -a "$mod_src" "$mod_dst"
      echo "  ✓ copiado: $mod_dst"
    fi

    if command -v herdr-app >/dev/null 2>&1; then
      herdr-app check "$mod_dst"
    fi
  done

  merge_keys "$pkg_dir/keys.json"
done

echo "Concluído!"
