# Herdr Mods

Coleção pessoal de mods para o [Herdr](https://herdr.dev) (`herdr-app` + `herdr-core`), organizados no formato oficial de compartilhamento (uma pasta por mod, espelhando `~/.config/herdr-app/`).

## Mods disponíveis

| Mod | Atalho padrão | Descrição |
|---|---|---|
| [`edit-last-reply`](./edit-last-reply/) | `Ctrl+A e` | Extrai a última resposta do agente focado (Antigravity, Pi, Claude Code, Codex ou fallback via `hc read`) e abre no editor padrão de terminal em um split à direita, com menu de saída para copiar (`wl-copy`), enviar de volta ao agente (`hc send`), salvar em `.md` ou descartar. |

## Instalação

### Instalar todos os mods (via symlink, recomendado para desenvolvimento)

```bash
./install.sh
```

### Instalar um mod específico

```bash
./install.sh edit-last-reply
```

### Instalar copiando arquivos (sem symlink)

```bash
./install.sh --copy edit-last-reply
```

O script `install.sh`:
- Instala cada mod em `~/.config/herdr-app/mods/<nome>` (por padrão usando symlink para que edições no repositório atualizem o Herdr ao vivo).
- Valida o mod com `herdr-app check`.
- Faz o merge não destrutivo de `keys.json` do mod em `~/.config/herdr-app/keys.json` (sem sobrescrever atalhos existentes).

## Estrutura do repositório

Cada mod vive em uma pasta própria na raiz do repositório, seguindo o padrão do Herdr:

```text
<mod-name>/
├── RECIPE.md            # Especificação completa do mod
├── keys.json            # Atalhos sugeridos (opcional)
└── mods/
    └── <mod-name>/
        ├── mod.json
        ├── main.js
        └── ...          # Scripts ou assets auxiliares
```

## Adicionando novos mods

1. Crie `<novo-mod>/mods/<novo-mod>/` com `mod.json` e `main.js`.
2. Adicione `<novo-mod>/RECIPE.md` e (opcionalmente) `<novo-mod>/keys.json`.
3. Rode `./install.sh <novo-mod>` para vincular, validar com `herdr-app check` e registrar os atalhos.
