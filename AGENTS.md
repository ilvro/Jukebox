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

## Planejamento e execução

- Os planos próprios ficam em [`docs/`](docs/README.md). Antes de implementar, leia a ficha e os trechos de código que ela indica. Preserve os IDs citados por outros planos; divida tarefas grandes com sufixos.
- Diferencie proposta de produto de plano técnico executável. Antes de chamar um plano de pronto para implementação, confira o código atual e registre diagnóstico, decisões de arquitetura, dependências, fronteiras dos módulos e riscos de integração. Metas propostas não são medições nem capacidades comprovadas.
- Cada ficha executável deve indicar **objetivo, dependências, ler, arquivos, como, fora do escopo, testes, pronto quando e commit**. Campos comuns podem ficar no cabeçalho do marco, sem repetição. Uma preocupação por ficha; referência de tamanho: até cerca de 400 linhas e 6 arquivos, dividindo domínio, adaptadores e UI quando necessário. Exceções justificadas ficam registradas.
- Defina antes dos consumidores os contratos que custam caro para mudar: formato persistido, unidades de tempo, identidade da mídia, propriedade dos recursos, concorrência e recuperação. Separe decisões fixadas de experimentos; cada experimento deve ter pergunta, evidência exigida e decisão que ele libera. Não invente limites medidos ou referências a APIs sem conferir.
- Execute uma ficha por vez, salvo pedido explícito de paralelismo. Não há obrigação de usar subagentes ou modelo específico. Se o código contradisser a ficha, atualize o diagnóstico e a ficha antes de ampliar a implementação; reporte mudanças de escopo relevantes.
- Ao concluir código: `npm run typecheck` e `npm test`; verificar navegador e Mesa/WebKitGTK quando envolver áudio, persistência ou integração desktop. Dublês de Web Audio não comprovam sincronismo nem qualidade de escuta. Marque a ficha somente com evidência e anote comandos, resultados e desvios em `Nota:`. Commits seguem a autorização da tarefa e as regras de `../AGENTS.md`; atualizar desktop ao concluir o lote.

## Fronteiras de áudio e dados

- Módulos novos de domínio são puros e não importam DOM, Web Audio, armazenamento ou os monolitos `player.js`/`upload-song.js`. Adaptadores fazem essa ligação. Não aumentar os monolitos com um editor inteiro.
- O player usa contexto/barramento compartilhado em `mixing/audio-context.js`. Uma prévia privada não deve entrar no volume mestre, gravação ou transmissão da sessão. Esconder uma tela não desativa seus atalhos globais.
- Fontes, projetos e publicações têm identidades próprias. Nunca persistir `blob:` URLs nem usar IDs temporários do player como identidade durável. Cena salva é metadado; áudio reproduzível exige persistência própria.
- Antes de decodificar/renderizar, estimar PCM, cópias e saída e aplicar guardas. `decodeAudioData` normalmente recebe o arquivo comprimido inteiro; recortar a seleção ou dividir o Blob não prova decodificação parcial. Preservar os limites e testes de carga preguiçosa do player.
- Presets legados pressupõem MP3 em vários caminhos de `upload-song.js`. Ao introduzir formato, auditar leitura, escrita, atualização, remoção e recepção desktop. Não renomear WAV como MP3. O Jukebox desktop é estático: servidor, FFmpeg e processadores opcionais não são dependências implícitas.

## O que não ler

- `vendor/mesa-core/` — cópia compilada do `mesa-core` (a fonte está em `../Atlas/mesa-core/`).
- `node_modules/`, `sample/` — dependências e arquivos de áudio de exemplo.
- `player.js` e `upload-song.js` inteiros de uma vez — arquivos grandes; busque o nome da função antes de ler.
