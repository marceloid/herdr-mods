// Extracts the last assistant response from the focused agent terminal,
// opens it in the default terminal editor in a right split pane, and shows
// a native Herdr action dialog after editing (copy, send, save, re-edit, discard).

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  notify,
  openOverlay,
  props,
  readTextFile,
  run,
  theme,
} from "herdr";

const PENDING_FILE = "/tmp/herdr-edit-last-reply-pending.json";

function defaultSavePath(cwd) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const base = (cwd || home()).replace(/\/+$/, "");
  return `${base}/resposta-${stamp}.md`;
}

function previewLines(text) {
  const raw = (text || "").split("\n").map((l) => l.trim());
  const nonEmpty = raw.filter(Boolean).slice(0, 3);
  if (!nonEmpty.length) return ["(vazio)"];
  return nonEmpty.map((l) => (l.length > 74 ? `${l.slice(0, 73)}…` : l));
}

export default class EditLastReply extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.mode = p.mode === "menu" ? "menu" : "launch";
    this.statusText = "Extraindo última resposta…";
    this.showLoading = false;
    this.handle = cx.focus_handle();
    this.selected = 0;
    this.saveMode = false;
    this.busy = false;
    this.keepFile = false;
    this.errorText = "";
    this.input = null;
    this.inputFocused = false;
    this.savePath = "";

    if (checking()) return;

    if (this.mode === "menu") {
      this.meta = p;
      this.content = p.content ?? "";
      this.savePath = defaultSavePath(p.cwd);
      this.handle.focus();
      cx.timer.after(120, () => {
        if (!this.saveMode) this.handle.focus();
      });
      return;
    }

    // Launch mode: check whether edit-session.sh left a post-edit handoff first
    const overlayId = p.overlay;
    const f = focused();
    const targetTerminal = f?.shown ?? f?.terminal ?? null;
    const targetPane = f?.pane ?? null;
    const targetCwd = f?.cwd ?? home();

    cx.spawn(async (cx) => {
      try {
        const pendingRaw = await readTextFile(PENDING_FILE);
        if (pendingRaw && pendingRaw.trim()) {
          await exec("rm", ["-f", PENDING_FILE]).catch(() => {});
          let pending = null;
          try {
            pending = JSON.parse(pendingRaw);
          } catch {
            pending = null;
          }
          if (pending?.file) {
            const edited = (await readTextFile(pending.file)) ?? "";
            if (overlayId) closeOverlay(overlayId);
            if (!edited.trim()) {
              await exec("rm", ["-f", pending.file]).catch(() => {});
              return;
            }
            openOverlay({
              mod: "edit-last-reply",
              kind: "dialog",
              width: 540,
              height: 492,
              props: {
                mode: "menu",
                ...pending,
                content: edited,
              },
            });
            return;
          }
        }

        if (!targetTerminal) {
          notify({
            title: "Editar última resposta",
            body: "Nenhum terminal focado para extrair a resposta.",
            level: "warning",
          });
          if (overlayId) closeOverlay(overlayId);
          return;
        }

        cx.timer.after(220, (cx) => {
          this.showLoading = true;
          cx.notify();
        });

        const modDir = `${appHome()}/mods/edit-last-reply`;
        const extractor = `${modDir}/extract_reply.py`;
        const editorSession = `${modDir}/edit-session.sh`;

        const res = await exec("python3", [extractor, targetTerminal], {
          cwd: targetCwd,
          timeout: 15000,
        });

        let payload = null;
        try {
          payload = JSON.parse(res.stdout.trim());
        } catch {
          payload = null;
        }

        if (res.code !== 0 || !payload?.ok) {
          const msg =
            payload?.error ||
            res.stderr.trim() ||
            "Não foi possível extrair a última resposta.";
          notify({
            title: "Editar última resposta",
            body: msg,
            level: "error",
          });
          if (overlayId) closeOverlay(overlayId);
          return;
        }

        const argv = [
          editorSession,
          payload.file,
          payload.terminal,
          targetPane || "",
          payload.cwd || targetCwd,
          payload.source || "agente",
        ];

        if (overlayId) closeOverlay(overlayId);

        if (targetPane) {
          run("pane.split", {
            direction: "right",
            pane: targetPane,
            argv,
          });
        } else {
          run("terminal.open", {
            place: "right",
            folder: payload.cwd || targetCwd,
            name: "Editar resposta",
            argv,
          });
        }
      } catch (err) {
        notify({
          title: "Editar última resposta",
          body: String(err?.message ?? err),
          level: "error",
        });
        if (overlayId) closeOverlay(overlayId);
        cx.notify();
      }
    });
  }

  async close(_cx) {
    if (this.input) {
      try {
        this.input.release();
      } catch {}
      this.input = null;
    }
    if (this.mode === "menu" && !this.keepFile && this.meta?.file) {
      await exec("rm", ["-f", this.meta.file]).catch(() => {});
    }
  }

  actions() {
    const term = this.meta?.terminal ?? "agente";
    return [
      {
        id: "copy",
        num: "1",
        key: "c",
        title: "Copiar para o clipboard",
        desc: "Copia o texto editado via wl-copy",
      },
      {
        id: "send",
        num: "2",
        key: "e",
        title: "Enviar de volta ao agente",
        desc: `Envia o texto para o terminal ${term} via hc send`,
      },
      {
        id: "save",
        num: "3",
        key: "s",
        title: "Salvar em arquivo (.md)",
        desc: "Escolhe o caminho e salva em disco",
      },
      {
        id: "reedit",
        num: "4",
        key: "v",
        title: "Voltar para o editor",
        desc: "Reabre este rascunho no editor à direita",
      },
      {
        id: "discard",
        num: "5",
        key: "d",
        title: "Descartar e fechar",
        desc: "Remove o arquivo temporário sem enviar",
      },
    ];
  }

  restoreFocus() {
    const cur = focused();
    if (this.meta?.pane && cur?.pane !== this.meta.pane) {
      run("pane.focus", { pane: this.meta.pane });
    } else if (!this.meta?.pane && this.meta?.terminal && cur?.terminal !== this.meta.terminal) {
      run("pane.focus", { terminal: this.meta.terminal });
    }
  }

  finishAndClose() {
    const overlayId = props()?.overlay;
    if (overlayId) closeOverlay(overlayId);
    this.restoreFocus();
  }

  enterSaveMode(cx) {
    this.saveMode = true;
    this.errorText = "";
    if (!this.input) {
      this.input = InputState.new({ value: this.savePath });
      const lastSlash = this.savePath.lastIndexOf("/");
      if (lastSlash >= 0 && lastSlash + 1 < this.savePath.length) {
        this.input.set_selected_range({
          start: lastSlash + 1,
          end: this.savePath.length,
        });
      }
      this.input.on("change", (_e, cx) => {
        this.savePath = this.input.value();
        cx.notify();
      });
      this.input.on("submit", (_e, cx) => this.confirmSave(cx));
      this.input.on("focus", (_e, cx) => {
        this.inputFocused = true;
        cx.notify();
      });
      this.input.on("blur", (_e, cx) => {
        this.inputFocused = false;
        cx.notify();
      });
    }
    this.inputFocused = true;
    this.input.focus();
    cx.timer.after(60, () => {
      if (this.saveMode && this.input) this.input.focus();
    });
    cx.notify();
  }

  leaveSaveMode(cx) {
    this.saveMode = false;
    this.errorText = "";
    if (this.input) {
      try {
        this.input.blur();
      } catch {}
    }
    this.handle.focus();
    cx.notify();
  }

  confirmSave(cx) {
    if (this.busy) return;
    const rawDest = (this.savePath || "").trim();
    if (!rawDest) {
      this.errorText = "Informe um caminho de arquivo válido.";
      cx.notify();
      return;
    }
    const dest = rawDest.startsWith("~/")
      ? `${home()}/${rawDest.slice(2)}`
      : rawDest === "~"
        ? home()
        : rawDest;

    this.busy = true;
    this.errorText = "";
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const res = await exec(
          "bash",
          [
            "-c",
            'set -euo pipefail; mkdir -p "$(dirname "$2")"; cp "$1" "$2"; if command -v wl-copy >/dev/null 2>&1; then printf "%s" "$2" | setsid -f wl-copy >/dev/null 2>&1 || true; fi',
            "_",
            this.meta.file,
            dest,
          ],
          { timeout: 10000 },
        );
        if (res.code !== 0) {
          this.busy = false;
          this.errorText = res.stderr.trim() || "Falha ao salvar o arquivo.";
          cx.notify();
          return;
        }
        notify({
          title: "Resposta salva",
          body: `${dest} (caminho copiado)`,
          level: "success",
        });
        this.finishAndClose();
      } catch (err) {
        this.busy = false;
        this.errorText = String(err?.message ?? err);
        cx.notify();
      }
    });
  }

  runAction(actionId, cx) {
    if (this.busy) return;

    if (actionId === "save") {
      this.enterSaveMode(cx);
      return;
    }

    if (actionId === "discard") {
      this.finishAndClose();
      return;
    }

    if (actionId === "reedit") {
      this.keepFile = true;
      const overlayId = props()?.overlay;
      if (overlayId) closeOverlay(overlayId);
      const editorSession = `${appHome()}/mods/edit-last-reply/edit-session.sh`;
      const argv = [
        editorSession,
        this.meta.file,
        this.meta.terminal,
        this.meta.pane || "",
        this.meta.cwd || home(),
        this.meta.source || "agente",
      ];
      if (this.meta.pane) {
        run("pane.split", {
          direction: "right",
          pane: this.meta.pane,
          argv,
        });
      } else {
        run("terminal.open", {
          place: "right",
          folder: this.meta.cwd || home(),
          name: "Editar resposta",
          argv,
        });
      }
      return;
    }

    if (actionId === "copy") {
      this.busy = true;
      this.errorText = "";
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          const res = await exec(
            "bash",
            [
              "-c",
              'set -euo pipefail; if command -v wl-copy >/dev/null 2>&1; then setsid -f wl-copy < "$1" >/dev/null 2>&1 || wl-copy < "$1"; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard < "$1"; elif command -v pbcopy >/dev/null 2>&1; then pbcopy < "$1"; else echo "Clipboard não disponível" >&2; exit 1; fi',
              "_",
              this.meta.file,
            ],
            { timeout: 10000 },
          );
          if (res.code !== 0) {
            this.busy = false;
            this.errorText = res.stderr.trim() || "Falha ao copiar para o clipboard.";
            cx.notify();
            return;
          }
          notify({
            title: "Copiado para o clipboard",
            body: `${this.content.length} caracteres copiados.`,
            level: "success",
          });
          this.finishAndClose();
        } catch (err) {
          this.busy = false;
          this.errorText = String(err?.message ?? err);
          cx.notify();
        }
      });
      return;
    }

    if (actionId === "send") {
      this.busy = true;
      this.errorText = "";
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          const res = await exec(
            "bash",
            [
              "-c",
              'set -euo pipefail; content="$(cat "$1")"; hc send "$2" -- "$content"',
              "_",
              this.meta.file,
              this.meta.terminal,
            ],
            { timeout: 20000 },
          );
          if (res.code !== 0) {
            this.busy = false;
            this.errorText =
              res.stderr.trim() || `Falha ao enviar para ${this.meta.terminal}.`;
            cx.notify();
            return;
          }
          notify({
            title: "Enviado ao agente",
            body: `Texto enviado para ${this.meta.terminal}.`,
            level: "success",
          });
          this.finishAndClose();
        } catch (err) {
          this.busy = false;
          this.errorText = String(err?.message ?? err);
          cx.notify();
        }
      });
    }
  }

  onKey(e, cx) {
    const k = (e.key || "").toLowerCase();
    const mods = e.modifiers || {};
    const hasMod = Boolean(mods.control || mods.alt || mods.platform);

    if (this.saveMode) {
      if (k === "escape") {
        this.leaveSaveMode(cx);
        cx.stop_propagation();
      }
      return;
    }

    const list = this.actions();

    if (k === "escape") {
      this.finishAndClose();
      cx.stop_propagation();
      return;
    }
    if (k === "down" || (!hasMod && k === "j")) {
      this.selected = (this.selected + 1) % list.length;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (k === "up" || (!hasMod && k === "k")) {
      this.selected = (this.selected + list.length - 1) % list.length;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (k === "enter") {
      this.runAction(list[this.selected].id, cx);
      cx.stop_propagation();
      return;
    }

    if (!hasMod) {
      const match = list.find((a) => a.num === k || a.key === k);
      if (match) {
        this.selected = list.indexOf(match);
        this.runAction(match.id, cx);
        cx.stop_propagation();
      }
    }
  }

  renderMenu(cx) {
    const t = theme();
    const list = this.actions();
    const text = this.content || "";
    const lineCount = text ? text.replace(/\n$/, "").split("\n").length : 0;
    const charCount = text.length;
    const srcLabel = this.meta?.source || "agente";
    const snippet = previewLines(text);

    const kbd = (label) =>
      div()
        .px(7)
        .py(2)
        .rounded(5)
        .bg(t.surface)
        .border_1()
        .border_color(t.border)
        .text_size(10.5)
        .font_medium()
        .text_color(t.muted)
        .child(label);

    const button = (id, label, primary, onClick) =>
      h_flex()
        .id(id)
        .h(34)
        .px(14)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .text_size(12.5)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(onClick)
        .child(label);

    const header = h_flex()
      .items_center()
      .gap(10)
      .child(
        h_flex()
          .w(30)
          .h(30)
          .rounded(8)
          .items_center()
          .justify_center()
          .bg(t.selected)
          .text_color(t.accent)
          .text_size(14)
          .child("✎"),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            div()
              .text_size(15)
              .font_semibold()
              .text_color(t.foreground)
              .child(this.saveMode ? "Salvar resposta em arquivo" : "O que fazer com a resposta?"),
          )
          .child(
            div()
              .text_size(11.5)
              .text_color(t.dim)
              .truncate()
              .child(`${srcLabel} · ${lineCount} linhas · ${charCount} chars`),
          ),
      )
      .child(kbd("Esc"));

    const preview = v_flex()
      .w_full()
      .px(12)
      .py(8)
      .gap(2)
      .rounded(8)
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .children(
        snippet.map((line) =>
          div().text_size(11.5).text_color(t.muted).truncate().child(line),
        ),
      );

    const body = this.saveMode
      ? v_flex()
          .flex_1()
          .min_h(0)
          .pt(6)
          .gap(10)
          .child(
            div()
              .text_size(12)
              .font_medium()
              .text_color(t.muted)
              .child("Caminho do arquivo (.md)"),
          )
          .child(
            Input.new(this.input)
              .h(38)
              .px(10)
              .rounded(9)
              .border_1()
              .border_color(this.inputFocused ? t.accent : t.input)
              .bg(t.background)
              .text_size(12.8)
              .text_color(t.foreground),
          )
          .child(
            div()
              .text_size(11.5)
              .text_color(t.dim)
              .child("Pastas inexistentes serão criadas. O caminho salvo também vai para o clipboard."),
          )
          .when(Boolean(this.errorText), (el) =>
            el.child(div().text_size(12).text_color(t.blocked).child(this.errorText)),
          )
          .child(div().flex_1())
          .child(
            h_flex()
              .justify_end()
              .gap(8)
              .child(button("elr-back", "Voltar (Esc)", false, (_e, cx) => this.leaveSaveMode(cx)))
              .child(button("elr-save", this.busy ? "Salvando…" : "Salvar (Enter)", true, (_e, cx) => this.confirmSave(cx))),
          )
      : v_flex()
          .flex_1()
          .min_h(0)
          .gap(6)
          .children(
            list.map((item, idx) => {
              const active = idx === this.selected;
              return h_flex()
                .id(`elr-act-${item.id}`)
                .h(48)
                .px(11)
                .gap(11)
                .items_center()
                .rounded(9)
                .border_1()
                .border_color(active ? t.accent : t.border)
                .bg(active ? t.selected : t.raised)
                .cursor_pointer()
                .hover((s) => s.bg(active ? t.selected : t.hover))
                .on_click((_e, cx) => {
                  this.selected = idx;
                  this.runAction(item.id, cx);
                })
                .child(
                  h_flex()
                    .w(24)
                    .h(24)
                    .rounded(6)
                    .items_center()
                    .justify_center()
                    .bg(active ? t.accent : t.surface)
                    .text_color(active ? t.accent_foreground : t.foreground)
                    .text_size(12)
                    .font_semibold()
                    .child(item.num),
                )
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(1)
                    .child(
                      div()
                        .text_size(13)
                        .font_medium()
                        .text_color(t.foreground)
                        .truncate()
                        .child(item.title),
                    )
                    .child(
                      div()
                        .text_size(11)
                        .text_color(t.dim)
                        .truncate()
                        .child(item.desc),
                    ),
                )
                .child(kbd(item.key.toUpperCase()));
            }),
          )
          .when(Boolean(this.errorText), (el) =>
            el.child(div().pt(4).text_size(12).text_color(t.blocked).child(this.errorText)),
          );

    const footer = h_flex()
      .pt(2)
      .items_center()
      .justify_between()
      .text_size(11)
      .text_color(t.dim)
      .child(
        this.saveMode
          ? "Enter salvar · Esc voltar ao menu"
          : "1–5 ou C/E/S/V/D atalho direto · ↑↓ + Enter · Esc fechar",
      )
      .child(this.busy ? "Executando…" : "");

    return v_flex()
      .id("edit-last-reply-dialog")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .rounded(10)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(header)
      .child(preview)
      .child(body)
      .child(footer);
  }

  render(cx) {
    if (this.mode === "menu") return this.renderMenu(cx);
    if (!this.showLoading) return div();
    const t = theme();
    return h_flex()
      .id("edit-last-reply")
      .size_full()
      .items_center()
      .px(14)
      .gap(8)
      .rounded(8)
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .text_size(13)
      .text_color(t.foreground)
      .child(div().text_color(t.accent).child("✎"))
      .child(div().truncate().child(this.statusText));
  }
}
