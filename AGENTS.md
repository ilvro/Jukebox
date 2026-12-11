# Jukebox

> **Regra mãe:** leia [../AGENTS.md](../AGENTS.md) antes de editar ou commitar (regras da plataforma, estilo e limite diário de commits, `desktop:prep`).

Player de cenas sonoras e efeitos (`sfx`) da plataforma da Mesa.

- `vendor/mesa-core/` é cópia compilada vinda de `../Atlas/mesa-core/`; nunca edite `vendor/` à mão.
- Não mova arquivos da raiz para `src/`: o app desktop (`../Mesa/scripts/fila-de-montagem.mjs`) copia a pasta inteira do Jukebox, exceto `tests`, `.git`, `node_modules`, `.vscode` e arquivos `.md`.

## Mapa do código

- `player.js` — reprodução, montagem das faixas (`createTrackUI`), efeitos de faixa e estado das músicas (~2.180 linhas).
- `mixing/` — motor de mixagem, áudio e edição: `audio-context.js`, `motor.js`, `fades.js`, `waveform.js`, `smooth-skip.js`, `menu-marcador.js`, `marcadores.mjs`, `loop-seam.mjs`, `loop-export-ui.js`, `selection-regions.js`, `context-menu.js`, `effects-registry.js` e `sfx-variation.mjs`.
- `mixing/faixa/` — fábricas extraídas de `createTrackUI`: `zoom.js`, `regioes.js`, `eventos-marcador.js`, `fade-selecao.js` e `loop.js`.
- `mixing/effects/` — nós e cadeia de efeitos Web Audio (`base-effect.js`, `filter-effects.js`, `playback-effects.js`, `preset-effects.js`, `time-effects.js`).
- `upload-song.js` — gerenciamento/envio de faixas, download do YouTube e presets (~2.610 linhas).
- `scenes.js`, `default-scenes.js`, `scene-build.js`, `preset-mescla.js`, `preset-background.mjs`, `default-presets.mjs`, `presets/` — cenas, transições e presets de ambiente.
- `filters.js`, `quick-search.js`, `quick-search-logic.mjs`, `settings.js`, `background-timer.js`, `rotulos.mjs` — filtros, busca rápida, configurações, timer em segundo plano e rótulos de gênero.
- `mix.mjs`, `song-state.mjs`, `playback-guards.mjs`, `loop-export.mjs` — módulos puros de estado de mix/faixa, guardas de reprodução e exportação de loop.
- `mesa.js`, `casca.js`, `casca-estado.mjs`, `ponte.js`, `mesa.json` — integração com o contrato da mesa (`vendor/mesa-core/`), casca (`?casca=1`) e ponte de ferramentas em dev.
- `server.js`, `linux-gui-env.js` — servidor Express local (porta 3000) para download do YouTube (`yt-dlp-exec`) e edição de áudio longo.
- `index.html`, `style.css`, `fontes/`, `images/`, `sample/` — interface, estilos, fontes, ícones e áudios de exemplo.

## Comandos e verificação

- `npm install` — instala dependências (`express`, `cors`, `yt-dlp-exec`, `typescript`).
- `npm start` — inicia o servidor local (`node server.js`, necessário para download do YouTube).
- `npm run typecheck` — `tsc -p jsconfig.json`; checa apenas arquivos com `// @ts-check` (`checkJs: false`), excluindo `server.js` e `node_modules`. Módulo novo nasce com `// @ts-check` e passa sem erros; correções são só em JSDoc, nunca mudança de comportamento. (`player.js`, `upload-song.js` e `server.js` ficam fora.)
- `npm test` — testes unitários (`node --test tests/*.test.mjs`).

## O que não ler

- `vendor/mesa-core/` — cópia compilada do `mesa-core` (a fonte está em `../Atlas/mesa-core/`).
- `node_modules/`, `sample/` — dependências e arquivos de áudio de exemplo.
- `player.js` e `upload-song.js` inteiros de uma vez — arquivos grandes; busque o nome da função antes de ler.
