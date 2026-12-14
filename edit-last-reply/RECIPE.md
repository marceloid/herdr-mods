# Edit Last Reply

Extracts the focused coding agent's last response as clean Markdown and opens it in the user's default terminal editor in a right split pane inside Herdr. When the editor exits, an interactive menu lets the user copy the edited text to the clipboard, send it back to the originating agent, save it as a `.md` file, return to the editor, or discard it and close the split.

## What you see

- A compact 320x48 px top popup pill (`#popover` background, 1 px `border`, 8 px radius, accent pencil glyph `✎`, `"Extraindo última resposta…"`) that appears briefly while extraction runs and closes automatically once the split opens.
- A right split terminal pane running the user's default terminal editor (`omarchy-launch-editor --terminal`, falling back to `$VISUAL`, `$EDITOR`, or `nvim`) with the extracted Markdown response.
- After exiting the editor, the split pane closes and a centered 540x492 px native Herdr dialog (`kind: "dialog"`) opens over the workspace with:
  - Header with source label, line count, character count, and `Esc` badge.
  - A compact preview box showing the first 3 non-empty lines of the edited Markdown.
  - Five selectable action cards supporting direct number keys (`1`–`5`), mnemonic letters (`C`/`E`/`S`/`V`/`D`), `↑`/`↓` or `j`/`k` + `Enter`, and mouse clicks:
    1. `1` / `C` — Copy to clipboard (`wl-copy` / `xclip` / `pbcopy`)
    2. `2` / `E` — Send back to the agent (`hc send <terminal> -- <content>`)
    3. `3` / `S` — Save to a `.md` file (inline native `Input` pre-filled with `<cwd>/resposta-YYYYMMDD-HHMMSS.md`, also copying the saved path to the clipboard)
    4. `4` / `V` — Return to editor (reopens the same draft file in the right split)
    5. `5` / `D` — Discard and close

## How it behaves

- Triggered by `ctrl-a e` (`mod.open:edit-last-reply`) or from the command palette (`"Editar última resposta no editor"`).
- Captures the currently focused terminal (`focused().shown ?? focused().terminal`) and pane (`focused().pane`) immediately on open.
- If no terminal is focused, displays a warning toast and closes without opening a split.
- Resolves the focused agent process tree from `hc get <terminal> --json` and extracts the latest assistant text response in priority order:
  - **Antigravity CLI (`agy`)**: finds the exact conversation UUID from `/proc/<pid>/fd` (`conversations/<uuid>.db` or `presence/<uuid>.lock`) and reads the latest non-empty `PLANNER_RESPONSE` from `~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript_full.jsonl` (falling back to `transcript.jsonl`).
  - **Pi (`pi`)**: reads open session `.jsonl` FDs or newest `~/.pi/agent/sessions/<encoded-cwd>/*.jsonl`, joining `text` blocks from the last assistant message (skipping `thinking` and `toolCall`).
  - **Claude Code (`claude`)**: checks `CLAUDE_CONFIG_DIR` from `/proc/<pid>/environ` or `~/.claude`, open FDs, or `projects/<encoded-cwd>/*.jsonl`, joining `text` blocks from the last assistant message.
  - **Codex (`codex`)**: checks `CODEX_HOME` from `/proc/<pid>/environ` or `~/.codex`, open FDs, or `sessions/**/*.jsonl` matching `session_meta.payload.cwd`, extracting `agent_message` or assistant `output_text`.
  - **Universal fallback**: runs `hc read --lines 400 <terminal>` (also used for remote terminals and non-agent shells).
- Writes the extracted text to a temporary `.md` file in `/tmp` and opens the split via `pane.split { direction: "right", pane, argv }` (or `terminal.open { place: "right", ... }` for layout terminal blocks).
- The temporary file is removed on exit; when the wrapper script exits, the split pane closes automatically and focus returns to the agent pane.

## Built from

- Mod folders:
  - `mods/edit-last-reply/` (launcher):
    - `mod.json`: `"place": "none"`, off-screen 1x1 popup, and command palette entry.
    - `main.js`: `View` that captures focused terminal/pane, runs `extract_reply.py`, and opens `edit-session.sh` in a right split.
    - `extract_reply.py`: Python 3 extractor using `hc get`, `/proc/<pid>/{stat,cmdline,environ,fd}`, structured JSONL parsing, and `hc read` fallback.
    - `edit-session.sh`: Bash wrapper running the terminal editor, writing `/tmp/herdr-edit-last-reply-pending.json` (with content inline), and calling `herdr-app do mod.open --name edit-last-reply-menu` right before exiting so the split closes behind the dimmed dialog without any popup swap.
  - `mods/edit-last-reply-menu/` (post-edit native dialog):
    - `mod.json`: `"place": "none"`, centered 540x492 `dialog` overlay.
    - `main.js`: `View` using `gpui-kit` / `gpui-base` (`v_flex`, `h_flex`, `InputState`, `Input`) for the action menu and inline file-save input.
- Keybinding: `keys.json` binds `"ctrl-a e"` in `"global"` to `"mod.open:edit-last-reply"`.

## Watch out

- Process-tree and `/proc/<pid>/fd` inspection is Linux-specific; on other platforms or remote terminals, extraction falls back to `hc read --lines 400`.
- Uses `setsid -f wl-copy` on Wayland so clipboard ownership survives the split pane closing.
- Requires `python3` and `hc` on `PATH`; `gum` and `omarchy-launch-editor` are optional enhancements with clean fallbacks.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/edit-last-reply` passes with zero errors.
- `herdr-app status` reports `"errors": []`.
- Running `python3 mods/edit-last-reply/extract_reply.py <terminal>` on a live agent terminal prints `{"ok": true, ...}` and writes clean Markdown to a temp `.md` file.
- Pressing `ctrl-a e` splits right into the terminal editor and displays all post-edit exit actions after closing the editor.
