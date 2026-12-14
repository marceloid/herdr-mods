#!/usr/bin/env bash
set -euo pipefail

TMP_FILE="${1:?missing temp file}"
TARGET_TERMINAL="${2:?missing target terminal}"
TARGET_CWD="${3:-$HOME}"
SOURCE_LABEL="${4:-agente}"

cleanup_tmp=true
cleanup() {
  if [[ "$cleanup_tmp" == "true" && -f "$TMP_FILE" ]]; then
    rm -f "$TMP_FILE"
  fi
}
trap cleanup EXIT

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

copy_to_clipboard() {
  if command -v wl-copy >/dev/null 2>&1; then
    setsid -f wl-copy < "$TMP_FILE" >/dev/null 2>&1 || wl-copy < "$TMP_FILE"
  elif command -v xclip >/dev/null 2>&1; then
    xclip -selection clipboard < "$TMP_FILE"
  elif command -v pbcopy >/dev/null 2>&1; then
    pbcopy < "$TMP_FILE"
  else
    echo "Nenhuma ferramenta de clipboard encontrada (wl-copy/xclip/pbcopy)." >&2
    return 1
  fi
}

send_to_agent() {
  local content
  content="$(cat "$TMP_FILE")"
  if [[ -z "${content//[[:space:]]/}" ]]; then
    echo "Conteúdo vazio; nada enviado." >&2
    return 1
  fi
  hc send "$TARGET_TERMINAL" -- "$content"
}

save_to_file() {
  local default_name default_path dest dest_dir
  default_name="resposta-$(date +%Y%m%d-%H%M%S).md"
  default_path="${TARGET_CWD%/}/${default_name}"

  if command -v gum >/dev/null 2>&1; then
    dest="$(gum input \
      --prompt "Salvar em: " \
      --value "$default_path" \
      --width 80)" || return 1
  else
    read -r -e -i "$default_path" -p "Salvar em: " dest || return 1
  fi

  dest="${dest/#\~/$HOME}"
  if [[ -z "$dest" ]]; then
    return 1
  fi
  dest_dir="$(dirname "$dest")"
  mkdir -p "$dest_dir"
  cp "$TMP_FILE" "$dest"
  printf '\n✓ Salvo em: %s\n' "$dest"
  if command -v wl-copy >/dev/null 2>&1; then
    printf '%s' "$dest" | setsid -f wl-copy >/dev/null 2>&1 || true
    printf '  (caminho copiado para o clipboard)\n'
  fi
  sleep 0.9
}

while true; do
  launch_editor

  if [[ ! -s "$TMP_FILE" ]]; then
    exit 0
  fi

  clear
  chars=$(wc -m < "$TMP_FILE" | tr -d ' ')
  lines=$(wc -l < "$TMP_FILE" | tr -d ' ')
  header="O que fazer com o texto editado? (${SOURCE_LABEL} • ${lines} linhas, ${chars} chars)"

  choice=""
  if command -v gum >/dev/null 2>&1; then
    choice="$(gum choose \
      --header "$header" \
      --cursor="▸ " \
      "1. Copiar para o clipboard (wl-copy)" \
      "2. Enviar de volta ao agente (${TARGET_TERMINAL})" \
      "3. Salvar em arquivo (.md)" \
      "4. Voltar para o editor" \
      "5. Descartar e fechar")" || choice="5. Descartar e fechar"
  else
    printf '%s\n\n' "$header"
    printf '  [1/c] Copiar para o clipboard\n'
    printf '  [2/e] Enviar de volta ao agente (%s)\n' "$TARGET_TERMINAL"
    printf '  [3/s] Salvar em arquivo (.md)\n'
    printf '  [4/v] Voltar para o editor\n'
    printf '  [5/q] Descartar e fechar\n\n'
    read -r -n 1 -p "Escolha: " key || key="q"
    printf '\n'
    case "$key" in
      1|c|C) choice="1." ;;
      2|e|E) choice="2." ;;
      3|s|S) choice="3." ;;
      4|v|V) choice="4." ;;
      *)     choice="5." ;;
    esac
  fi

  case "$choice" in
    1.*)
      if copy_to_clipboard; then
        printf '\n✓ Copiado para o clipboard!\n'
        sleep 0.5
        exit 0
      else
        read -r -n 1 -p "Pressione qualquer tecla para voltar..." _
      fi
      ;;
    2.*)
      if send_to_agent; then
        printf '\n✓ Enviado para o agente (%s)!\n' "$TARGET_TERMINAL"
        sleep 0.5
        exit 0
      else
        printf '\n✗ Falha ao enviar para %s.\n' "$TARGET_TERMINAL"
        read -r -n 1 -p "Pressione qualquer tecla para voltar..." _
      fi
      ;;
    3.*)
      if save_to_file; then
        exit 0
      fi
      ;;
    4.*)
      continue
      ;;
    *)
      exit 0
      ;;
  esac
done
