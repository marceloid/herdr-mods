// Extracts the last assistant response from the focused agent terminal
// and opens it in the default terminal editor in a right split pane.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  notify,
  props,
  run,
  theme,
} from "herdr";

export default class EditLastReply extends View {
  init(_props, cx) {
    this.statusText = "Extraindo última resposta…";
    if (checking()) return;

    const p = props() ?? {};
    const overlayId = p.overlay;
    const f = focused();
    const targetTerminal = f?.shown ?? f?.terminal ?? null;
    const targetPane = f?.pane ?? null;
    const targetCwd = f?.cwd ?? home();

    if (!targetTerminal) {
      notify({
        title: "Editar última resposta",
        body: "Nenhum terminal focado para extrair a resposta.",
        level: "warning",
      });
      if (overlayId) closeOverlay(overlayId);
      return;
    }

    const modDir = `${appHome()}/mods/edit-last-reply`;
    const extractor = `${modDir}/extract_reply.py`;
    const editorSession = `${modDir}/edit-session.sh`;

    cx.spawn(async (cx) => {
      try {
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

  render(_cx) {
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
