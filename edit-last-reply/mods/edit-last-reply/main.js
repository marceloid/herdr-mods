// Launcher mod for Edit Last Reply.
// Triggered via Ctrl+A e or the command palette: extracts the focused agent's
// last response and opens the default terminal editor in a right split pane.

import { View, div } from "gpui-kit";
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
} from "herdr";

export default class EditLastReplyLauncher extends View {
  init(_props, cx) {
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

    cx.spawn(async () => {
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

        if (overlayId) closeOverlay(overlayId);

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
        if (overlayId) closeOverlay(overlayId);
        notify({
          title: "Editar última resposta",
          body: String(err?.message ?? err),
          level: "error",
        });
      }
    });
  }

  render() {
    return div();
  }
}
