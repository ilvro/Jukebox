# Studio — edição e preparação de áudio

[Ordem de entrega e contratos](README.md) · [Instrumentos](instrumentos.md) · [Música adaptativa](musica-adaptativa.md)

Plano técnico revisto em 12/12/2026, conferido contra o código desta revisão. **Fase 1 (ST01–04) implementada em código e testes automatizados** (ver notas por ficha para validações manuais/navegador pendentes em ST01a, ST01b e ST04a). ST01–14 continuam sendo os marcos usados pelos outros planos; as fichas com sufixo são as unidades de execução. Concluir ST04 significa concluir ST04a–c. Não renumerar referências IN/MA ao dividir uma ficha.

**Objetivo** — abrir um espaço dedicado no Jukebox, montar uma trilha com várias pistas e publicar áudio independente do projeto. Voltar à biblioteca preserva a cena configurada. Salvar o projeto não publica áudio.

**Fluxo** — Biblioteca → Abrir no Studio → Editar cópia → Ouvir → Publicar como faixa, efeito ou cena. A confirmação mostra nome, duração, formato, tamanho, revisão, pico e destino. A primeira entrega usa arquivos locais, funciona sem servidor e inclui reabertura após reiniciar.

## Diagnóstico do código atual

| Ponto conferido | Consequência para a implementação |
| --- | --- |
| `index.html` monta a aplicação com módulos ES; `casca.js` liga ações e navegação a `?casca=1`. Não existe implementação `studio/`. | Montar uma superfície sob demanda na mesma página, sem trocar o documento nem desmontar o player. Atualizar `jsconfig.json`, que hoje não inclui `studio/`. |
| `upload-song.js` registra atalhos 1–9 e Escape no documento; `scenes.js` também tem listener global. | Esconder a biblioteca não isola atalhos. ST01 exige roteamento explícito por superfície, mantendo pedidos externos e parada da sessão disponíveis. |
| `player.js:addSongToPlayer` cria ID de sessão e registra `audioFile`, `audioSource`, handles e URL estática; `ensureSongAudio` cria o áudio sob demanda. | Não usar `songId`, DOM ou `blob:` como identidade persistente. Criar adaptador que copie a mídia sem iniciar a reprodução. |
| `song-state.mjs` limita o pool a 8 áudios e evita análise de waveform acima de 15 MiB ou 600 s. `tests/memoria-lazy.test.mjs` protege esse comportamento. | O Studio precisa de orçamento próprio em bytes; quantidade de elementos de áudio não limita PCM decodificado. Abrir o editor não pode materializar a biblioteca inteira. |
| `mixing/audio-context.js` mantém contexto, barramento mestre e tap de gravação compartilhados. `useAudioContext` recusa outro contexto. `decodeAudioDataSafe` usa decodificação a 44,1 kHz quando há contexto offline. | Não registrar o contexto do Studio nesse módulo nem reutilizar esse decoder para material que exige taxa exata do projeto. A prévia deve ter saída privada e ficar fora da gravação/transmissão da sessão. |
| `mixing/motor.js:criarMotor` e `EffectsRegistry` trabalham sobre elemento de áudio, estado de regiões e contexto compartilhado. Há efeitos que controlam `playbackRate` e eventos. | Reaproveitar semântica e nós compatíveis após auditoria; não tratar o motor atual como renderizador offline de clipes. |
| `scene-build.js:montarCena` produz dados leves; `scenes.js` salva metadados em `localStorage`. | Uma cena salva não garante mídia disponível após reiniciar. ST12 precisa de catálogo persistente de publicações e de resolução das referências antes da prontidão. |
| `upload-song.js` pressupõe `.mp3` em gravação, atualização, exclusão, carga e recepção desktop (`receberMusicaNoPlayer`). | ST13 é migração de leitura e escrita, não apenas extensão no seletor. WAV publicado não pode passar pela recepção atual como MP3. |
| `loop-export.mjs` planeja exportação longa para execução no servidor. O desktop copia o Jukebox estático. | Não depender de Node, FFmpeg, endpoints locais ou desse exportador para o caminho básico do Studio. |

Essas observações são de leitura de código, não medições de áudio ou desempenho. Antes de executar uma ficha, localizar as funções novamente; números de linha não são contrato. Preservar alterações locais que não pertencem à tarefa.

## Decisões de arquitetura

### Documento, tempo e identidade

- Domínio puro em módulos `.mjs`, com `// @ts-check`, sem DOM, Web Audio, IndexedDB ou imports de `player.js`/`upload-song.js`. IDs e relógio entram por argumento nos testes. Interface e adaptadores ficam em `.js`.
- Documento V1: `schemaVersion`, `id`, `revision`, `name`, `sampleRate`, `sources`, `tracks`, `clips`, `markers`, `groups`, `extensions`. A revisão é inteira e cresce por salvamento confirmado. Seleção, zoom, playhead, solo de monitoração e histórico de desfazer ficam fora do documento musical.
- `sampleRate` começa em 48.000 Hz, definida ao criar o projeto e imutável na V1. Fontes mantêm bytes originais e metadados de origem. Uma variante PCM na taxa do projeto é derivado identificado por hash de origem, taxa e versão do conversor. Não arredondar separadamente o mesmo alinhamento em cada pista.
- Tempos editáveis são inteiros seguros em **quadros do projeto**, intervalos `[início, fim)`. `clip = { id, trackId, sourceId, startFrame, sourceOffsetFrame, durationFrames, gain, fadeIn, fadeOut }`; offset refere-se à variante na taxa do projeto. Guardar comprimento original e comprimento convertido separadamente. Sem posição negativa ou duração zero; um clipe não excede sua fonte. Sobreposição é permitida.
- `track = { id, name, gain, pan, muted, parentGroupId, automation, effects }`. Grupo reúne pistas e tem ganho/mudo; hierarquia acíclica. Solo é monitoração temporária, não dado de publicação. Marcadores têm ID, nome e posição; extensões versionadas reservam referências estáveis para estados e camadas IN/MA sem implementar esses domínios agora.
- Fontes são identificadas por hash dos bytes; clipes e pistas por IDs próprios. Fontes homônimas distintas não colidem; o mesmo conteúdo compartilha blob. Dados futuros são preservados sem edição nem publicação. Migrações conhecidas são puras e não sobrescrevem o original antes de salvar uma nova revisão.

### Separação dos módulos e contratos

Os nomes abaixo são destinos planejados, ainda inexistentes. Ajustes que preservem estas fronteiras podem ser registrados na ficha; mudança de contrato exige atualizar o plano antes dos consumidores.

| Módulos em `studio/` | Responsabilidade e contrato principal |
| --- | --- |
| `projeto.mjs`, `validacao.mjs`, `tempo.mjs` | Criar/validar/migrar documento e converter unidades. `validarProjeto` devolve problemas com código e caminho do item, sem corrigir silenciosamente. |
| `comandos.mjs`, `historico.mjs` | `aplicarComando(documento, comando)` devolve próximo documento e inversa, sem I/O. Agrupar arrasto em um comando. |
| `repositorio.js`, `midias.js`, `biblioteca.js` | Persistir revisões e blobs; obter cópia da biblioteca; resolver fonte por hash. Não reproduzir nem alterar preset ao importar. |
| `plano-audio.mjs`, `curvas.mjs`, `recursos.mjs` | Compilar eventos em quadros, calcular ganho em posição arbitrária e estimar memória. Sem `AudioNode`. |
| `transporte.js`, `grafo-audio.js`, `renderizador.js` | Executar o mesmo plano sobre contexto de prévia ou offline. Nós pertencem a uma execução e têm descarte explícito. |
| `picos.js`, `timeline.js`, `editor.js`, `studio.css` | Análise em fila, desenho visível e edição. CSS sob `.studio`; montagem/desmontagem sem listeners globais permanentes. |
| `publicacao.js`, `preset-formato.mjs`, `pacote.js` | Congelar revisão, validar/guardar resultado, integrar biblioteca e transportar projeto. Não importar UI pelo domínio. |

Contratos assíncronos recebem `AbortSignal` e identificador da operação quando aplicável. Resultado atrasado de uma revisão cancelada não altera UI, cache válido ou publicação. `decodeAudioData` e render offline podem não ser interrompíveis: cancelar invalida a operação e descarta o resultado; não prometer liberação imediata de memória.

### Áudio, recursos e escuta

- Contexto próprio para a prévia, criado por gesto do usuário; não chamar `useAudioContext`, `setMasterVolume` ou `createRecordingTap` do player. Render usa contexto offline separado. Fechar Studio para fontes, cancela agendamentos, revoga URLs e fecha seu contexto; não fecha o da sessão.
- Abrir e editar permanece silencioso. Se há áudio da sessão no mesmo dispositivo, **Ouvir** exige escolha entre cancelar e ouvir simultaneamente com aviso claro. Não parar nem reduzir a sessão automaticamente. Separação de barramentos não significa separação física de dispositivos; seleção de outro dispositivo só se houver capacidade comprovada.
- Plano comum usa posições absolutas e um relógio Web Audio por execução. UI acompanha o transporte; `requestAnimationFrame` não agenda som. Busca recria fontes com offset e automação calculados no instante alvo. Token de execução invalida callbacks antigos.
- Decodificação completa de arquivo comprimido não vira incremental ao usar `Blob.slice`. V1 só decodifica fontes que cabem no orçamento; arquivos maiores podem ser importados e posicionados por metadados, mas análise exata, prévia e render ficam indisponíveis até fornecer uma fonte menor. Não prometer que selecionar poucos segundos resolve a memória do decoder.
- ST03b fixa guardas provisórias centralizadas: 15 MiB de arquivo comprimido por decode e estimativa de trabalho de até 128 MiB, incluindo PCM residente, nova decodificação com margem de cópia, saída e codificação. São tetos conservadores iniciais, **não capacidade medida nem garantia contra OOM**. Taxa/canais/duração desconhecidos bloqueiam decode até inspeção confiável ou conversão externa. ST05b e ST14 medem e podem reduzir esses tetos; aumentá-los exige evidência registrada.
- Uma tarefa pesada por vez; nunca analisar todas as fontes ao montar a tela. Metadados e lista de fontes continuam acessíveis acima do teto. Cache PCM LRU com pin das fontes usadas pelo transporte/render; se não couber o conjunto simultâneo, recusar antes de iniciar. Streaming multifaixa e processador auxiliar são evoluções separadas.

### Persistência e publicação

- IndexedDB `jukebox-studio-v1` com stores `projects` (ponteiro da revisão atual), `revisions` (chave projeto/revisão), `media` (hash/blob/metadados), `derived` (reconstruíveis) e `publications` (manifesto e áudio independente). Não guardar blobs em `localStorage`.
- Operações longas e hashing acontecem antes da transação. Salvamento compara a revisão esperada e grava revisão + ponteiro em uma transação de escrita; só `oncomplete` confirma. Conservar ao menos a revisão anterior íntegra. Blob preparado e ainda sem referência pode ser limpo depois, nunca tratado como documento salvo.
- Conflito entre abas retorna conflito, sem sobrescrever. A segunda aba pode recarregar ou salvar cópia com novo ID. `BroadcastChannel` apenas informa; a comparação transacional da revisão é a autoridade. Nunca manter transação aberta aguardando decode, rede ou confirmação.
- Consulta de quota/persistência do navegador é indicativa. Falha real de escrita preserva a revisão atual. Limpeza só remove derivados e mídias sem referências em projetos recuperáveis ou publicações; não existe exclusão em cascata da publicação ao apagar o projeto.
- Publicação possui ID estável e versões imutáveis com `projectId`, `projectRevision`, hash, formato, canais, taxa, quadros, pico e destino. Salvar áudio e manifesto antes de disponibilizar no player. Atualizar versão em uso exige confirmação; a execução atual conserva a versão que iniciou.
- Não existe transação única entre IndexedDB e `localStorage` das cenas. Usar publicação durável primeiro e registro de integração pendente, repetível por ID. Só anunciar sucesso após integrar e verificar; falha mantém a versão anterior, e reabertura oferece concluir ou descartar a pendência. Não inserir blobs em cenas.

## Ordem de execução e portões de entrega

| Entrega | Ordem interna | Evidência para avançar |
| --- | --- | --- |
| 1. Projeto recuperável | ST01a–b → ST02a–b → ST03a–b → ST04a–c | Duas fontes alinhadas, salvar/reabrir, conflito e fonte ausente tratados. |
| 2. Primeira trilha | ST05a–b → ST06a–b → ST07a–b → ST08a–b → ST11a–b → ST12a–b → ST13a–b | Editar, ouvir, exportar e publicar; reiniciar e tocar faixa/cena/SFX sem servidor. |
| 3. Acabamento e transporte | ST09a–b → ST10a–b → ST14a–c | Mesmo resultado com automação/efeitos; pacote abre em outro perfil e limites medidos. |

ST09–10 vêm depois da primeira publicação para provar o caminho completo cedo. A numeração foi preservada para os planos dependentes. IN02 e MA01 dependem dos contratos de ST02–04; MA02 depende também de IN03 e ST11. Não bloquear a trilha convencional em separação automática, MIDI ou canvas. Dentro de um marco, executar uma ficha por vez. Uma ficha grande deve ser dividida antes de editar, mantendo o sufixo e suas dependências.

Nas fichas, o título e o primeiro passo indicam o objetivo. **Ler**, quando não repetido, significa os contratos acima e os módulos/testes listados em **Arquivos**, incluindo seus consumidores imediatos. O escopo padrão exclui os demais marcos, migração ampla dos monolitos e novas dependências; exceções aparecem em **Não fazer** ou **Como**. Toda entrega de código roda `npm run typecheck` e `npm test`, além da validação específica. Os commits propostos identificam a mudança lógica e não dispensam a autorização e as regras do projeto.

## Fase 1 — Fundação e recuperação

### ST01 — Abrir e fechar o Studio

- [ ] **ST01a — Superfície e foco.**
  - **Depende de:** —. **Ler:** `index.html`, `casca.js:iniciar`, `casca-estado.mjs`, listeners de teclado de `upload-song.js` e `scenes.js`.
  - **Arquivos:** criar `studio/editor.js`, `studio/studio.css`, `superficie.mjs`; mudar `index.html`, `casca.js`, `casca-estado.mjs`, `jsconfig.json` e guardas dos listeners citados. Se exceder o tamanho recomendado, separar roteamento de atalhos da montagem.
  - **Como:** estado explícito biblioteca/Studio; entrada local e na casca carrega o editor por `import()`. Preservar nós, busca, scroll, seleção e cena da biblioteca. Guardar foco de origem, restaurar ao voltar e permitir saída por botão/teclado. Guardas comuns impedem atalhos da biblioteca no Studio, inclusive em conteúdo editável; parada externa continua atendida.
  - **Não fazer:** timeline, contexto de áudio ou novo evento no contrato da Mesa.
  - **Testes:** `tests/studio-superficie.test.mjs` cobre roteamento puro; roteiro manual abre/fecha dez vezes, usa 1–9, Escape e Ctrl K em ambos os modos e em `?casca=1`.
  - **Pronto quando:** navegação mantém a música e cena sem disparos de SFX nem listeners duplicados. **Commit:** `(feature) add isolated studio surface and keyboard routing`.
  - **Nota (12/12/2026):** Implementado em `superficie.mjs`, `studio/editor.js`, `studio/studio.css`, `index.html`, `casca.js`, `casca-estado.mjs`, `jsconfig.json`, `upload-song.js`, `scenes.js`, `quick-search.js` e `tests/studio-superficie.test.mjs`. `npm run typecheck` (0 erros) e `npm test` (8/8 em `studio-superficie.test.mjs`, 186/186 total). Caixa mantida aberta apenas até executar o roteiro manual no navegador/WebKitGTK (abrir/fechar 10x, 1–9, Escape e Ctrl+K em modo normal e `?casca=1`).
- [ ] **ST01b — Ciclo de escuta privada.**
  - **Depende de:** ST01a. **Ler:** `mixing/audio-context.js`, `player.js:getMixSources`, `mesa.js:pedidoDeOuvir`.
  - **Arquivos:** criar `studio/escuta.js`; ligar em `studio/editor.js`.
  - **Como:** implementar dono do contexto e disposers; detectar sessão ativa por adaptador somente leitura. Criar contexto apenas ao ouvir após escolha explícita quando houver sessão. Expor iniciar/parar/fechar para o futuro transporte. Rejeitar retomada tardia depois de fechar.
  - **Testes:** contexto falso verifica descarte idempotente; captura real da sessão confirma que o som de teste da prévia não entra no tap nem no mix remoto.
  - **Pronto quando:** fechar libera a prévia e preserva áudio/volume da sessão. Sem suporte de contexto, editor continua abrindo e explica indisponibilidade. **Commit:** `(feature) isolate studio preview audio lifecycle`.
  - **Nota (12/12/2026):** Implementado em `studio/escuta.js`, integrado em `studio/editor.js` e `studio/studio.css`, com 7 testes em `tests/studio-escuta.test.mjs` (`npm run typecheck`: 0 erros; `npm test`: 186/186). Caixa mantida aberta apenas até confirmar em captura real no navegador/WebKitGTK que a prévia não entra no tap de gravação nem no mix remoto.

### ST02 — Documento versionado

- [x] **ST02a — Modelo e validação.**
  - **Depende de:** ST01a. **Ler:** contratos deste plano e de `docs/README.md`, `song-state.mjs`, `mixing/marcadores.mjs`.
  - **Arquivos:** criar `studio/projeto.mjs`, `studio/validacao.mjs`, `studio/tempo.mjs`, `tests/studio-projeto.test.mjs`.
  - **Como:** implementar o documento V1 acima, construtor com ID/relógio injetados e erros por caminho. Validar inteiros seguros, ganho não negativo finito, pan em −1…1, fades limitados à duração, IDs únicos, associação de grupo acíclica e referências. Ganhos acima de 1 são válidos e entram na análise de pico. Definir extensão como envelope versionado opaco sem interpretá-la no núcleo.
  - **Testes:** round-trip; duas taxas de origem; extremidades exclusivas; overflow, NaN, fonte ausente no manifesto, grupo cíclico e referência inválida. Fonte declarada com blob temporariamente ausente é problema de disponibilidade, não corrupção do documento.
  - **Pronto quando:** fixture comum conserva os 768.000 quadros e posições sem DOM. **Commit:** `(feature) define versioned studio project and frame validation`.
  - **Nota (12/12/2026):** Implementado em `studio/tempo.mjs`, `studio/projeto.mjs`, `studio/validacao.mjs` e `tests/studio-projeto.test.mjs`. `npm run typecheck`: 0 erros; `npm test`: 11/11 testes de ST02a (incluindo fixture de 768.000 quadros sem DOM) passando.
- [x] **ST02b — Leitura protegida e migrações.**
  - **Depende de:** ST02a. **Arquivos:** `studio/projeto.mjs`, `studio/editor.js`, testes do projeto.
  - **Como:** carregar cópia, classificar versão suportada/futura/inválida e mostrar erros localizáveis. Versão futura permite inspecionar/exportar bytes originais, sem salvar por cima nem publicar. Criar registro de migrações, inicialmente sem inventar versões legadas inexistentes; preservar campos de extensões desconhecidas.
  - **Testes/pronto quando:** abrir/cancelar não altera bytes; versão futura e extensão desconhecida sobrevivem à exportação protegida. **Commit:** `(feature) preserve unsupported studio documents in read-only mode`.
  - **Nota (12/12/2026):** Implementado em `studio/projeto.mjs`, `studio/editor.js`, `studio/studio.css` e `tests/studio-projeto.test.mjs` (16/16 testes passando; `npm run typecheck`: 0 erros).

### ST03 — Importação e recursos

- [x] **ST03a — Adaptador de biblioteca e identidade de mídia.**
  - **Depende de:** ST02b. **Ler:** `player.js:addSongToPlayer`, `getSongSceneSnapshot`, estados `audioFile/audioSource/audioStaticUrl/audioFileHandle` e `upload-song.js:loadPresetSongFiles`.
  - **Arquivos:** criar `studio/biblioteca.js`, `studio/midias.js`, `tests/studio-importacao.test.mjs`; expor adaptador mínimo no código existente se necessário.
  - **Como:** resolver `File/Blob`, handle com permissão ou URL estática acessível sem chamar `ensureSongAudio`; capturar cópia dos metadados. SHA-256 dos bytes identifica origem; fila de um arquivo e guarda de tamanho antes de ler tudo para hash. Arquivo acima do limite de leitura fica pendente de preparação externa; não usar hash de metadados como identidade. Conservar nome/MIME real, hash e regiões compatíveis; efeitos entram como pendências visíveis, nunca já aplicados.
  - **Testes:** mesmo nome/conteúdo diferente, conteúdo igual/nomes diferentes, handle negado, fetch cancelado e faixa removida após copiar. Não duplicar blobs por clipe.
  - **Pronto quando:** importar não toca nem modifica a biblioteca; mídia copiada independe do preset original. Persistência após reinício é concluída em ST04. **Commit:** `(feature) import immutable studio media through library adapters`.
  - **Nota (12/12/2026):** Implementado em `studio/midias.js`, `studio/biblioteca.js` e `tests/studio-importacao.test.mjs` sem alterar `player.js` nem `song-state.mjs`. `npm run typecheck`: 0 erros; `npm test`: 12/12 testes em `studio-importacao.test.mjs` e `memoria-lazy.test.mjs` preservado.
- [x] **ST03b — Metadados, conversão e orçamento.**
  - **Depende de:** ST03a. **Arquivos:** criar `studio/recursos.mjs`, `studio/decodificacao.js`, `tests/studio-recursos.test.mjs`; complementar `studio/midias.js`.
  - **Como:** começar com WAV PCM e MP3 quando o decoder nativo suportar; outros contêineres/codecs só entram após teste de capacidade nos dois ambientes. Inspeção sem decode completo quando possível; distinguir metadados declarados e verificados. Estimar PCM = quadros × canais × 4, somando cópias temporárias, saída e cache. Centralizar as guardas da seção de recursos e limitar também a leitura para hash. Converter fontes admitidas para a taxa do projeto por caminho offline explícito, registrar versão do conversor e cache derivado. Comprimento convertido vem do resultado verificado. Registrar se o navegador já converteu durante decode; não supor taxa original igual à do contexto.
  - **Não fazer:** decoder por fatias de MP3, novo serviço nativo ou aumentar guardas do player.
  - **Testes:** mono/estéreo, 44,1→48 kHz com impulso e silêncio inicial, orçamento com duas fontes residentes, metadados desconhecidos, rejeição antes de alocar e cancelamento sem resultado utilizável.
  - **Pronto quando:** fonte admitida informa taxa/quadros exatos; fonte grande permanece listada com limitação explícita. **Commit:** `(feature) bound studio decoding and normalize source timing`.
  - **Nota (12/12/2026):** Implementado em `studio/recursos.mjs`, `studio/decodificacao.js`, `studio/midias.js` e `tests/studio-recursos.test.mjs`. Guardas centralizadas (15 MiB arquivo, 128 MiB trabalho PCM, `studio-pcm-v1`). `npm run typecheck`: 0 erros; `npm test`: 9/9 testes em `studio-recursos.test.mjs` passando.

### ST04 — Persistência e recuperação

- [ ] **ST04a — Repositório transacional.**
  - **Depende de:** ST03b. **Arquivos:** criar `studio/repositorio.js`, `tests/studio-repositorio.test.mjs`; ligar `studio/midias.js`.
  - **Como:** criar stores definidos acima; API `salvar(projeto, revisaoEsperada)`, `abrir(id)`, `listar()`. Preparar blobs antes e confirmar revisão/ponteiro juntos; comparar versão na mesma transação de escrita. Manter revisão anterior e tratar falha de upgrade/banco bloqueado sem apagar dados.
  - **Testes:** lógica de revisão com armazenamento injetado; IndexedDB real no navegador para abort no meio da transação e duas gravações concorrentes. Dublê não comprova atomicidade real.
  - **Pronto quando:** interrupção conserva o ponteiro íntegro e UI só mostra salvo após commit da transação. **Commit:** `(feature) persist studio revisions atomically`.
  - **Nota (12/12/2026):** Implementado em `studio/repositorio.js` (`jukebox-studio-v1` com os 5 stores), ligado a `studio/midias.js` e coberto por 9 testes em `tests/studio-repositorio.test.mjs` (`npm run typecheck`: 0 erros; `npm test`: 186/186). Caixa mantida aberta apenas até executar o teste de abort no meio da transação e concorrência em IndexedDB real no navegador/WebKitGTK.
- [x] **ST04b — Salvamento e conflitos na interface.**
  - **Depende de:** ST04a. **Arquivos:** `studio/editor.js`, `studio/repositorio.js`; criar `studio/salvamento.js`.
  - **Como:** estados alterado/salvando/salvo/erro/conflito. Salvar explicitamente e autosalvar após 1 s sem comando, serializando escritas por projeto. Edição ocorrida durante escrita continua suja até salvar sua própria revisão. Ao sair, permitir salvar, ficar ou descartar só as mudanças não salvas. Conflito oferece recarregar ou nova cópia; quota não aciona descarte automático.
  - **Testes/pronto quando:** relógio controlado cobre edição durante save; duas abas não perdem alteração silenciosamente; quota esgotada mantém aviso e exportação de emergência dos dados disponíveis. **Commit:** `(feature) expose studio save state and revision conflicts`.
  - **Nota (12/12/2026):** Implementado em `studio/salvamento.js`, `studio/editor.js`, `studio/studio.css` e `tests/studio-salvamento.test.mjs` (5/5 testes passando; `npm run typecheck`: 0 erros).
- [x] **ST04c — Religação, backup e limpeza segura.**
  - **Depende de:** ST04b. **Arquivos:** `studio/midias.js`, `studio/repositorio.js`, `studio/editor.js`; criar `tests/studio-recuperacao.test.mjs`.
  - **Como:** abrir parcialmente com clipes indisponíveis identificados; religar bytes pelo hash, nunca só pelo nome. Recuperar revisão anterior como nova revisão. Backup inicial exporta manifesto e arquivos individuais com inventário, suficiente para recuperar antes do pacote ST14. Limpeza percorre referências das revisões conservadas e publicações, incluindo abas ativas; remoção concorrente é adiada.
  - **Testes:** blob faltante, candidato errado, derivados removidos e projeto excluído com publicação ainda referenciada.
  - **Pronto quando:** completar demonstração de projeto recuperável; render bloqueia mídia necessária ausente sem impedir correção do projeto. **Commit:** `(feature) recover missing studio sources and preserve backups`.
  - **Nota (12/12/2026):** Implementado em `studio/recuperacao.js` (módulo auxiliar para coesão), `studio/midias.js`, `studio/repositorio.js`, `studio/editor.js` e `tests/studio-recuperacao.test.mjs` (5/5 testes passando; `npm run typecheck`: 0 erros; `npm test`: 186/186).

## Fase 2 — Edição e primeira trilha

### ST05 — Timeline e análise

- [ ] **ST05a — Geometria e navegação.**
  - **Depende de:** ST04c. **Arquivos:** criar `studio/timeline.js`, `studio/geometria.mjs`, `tests/studio-geometria.test.mjs`; mudar editor/CSS.
  - **Como:** biblioteca à esquerda, régua e pistas centrais, propriedades/mixer recolhíveis. Desenhar somente janela visível; converter pixel↔quadro por funções puras, com zoom ancorado no cursor. Seleção por teclado, foco visível, rótulos textuais e propriedades numéricas oferecem as mesmas operações básicas sem arrasto. Restaurar vista por projeto fora do documento musical.
  - **Testes/pronto quando:** fixtures com posições distantes verificam limites e zoom; navegar em fonte longa só com metadados, sem decode de todas as pistas. **Commit:** `(feature) add frame-based studio timeline navigation`.
  - **Nota (13/12/2026):** Implementado em `studio/geometria.mjs` (conversão pixel↔quadro, zoom ancorado/limites, janela visível, régua, navegação por teclado, vista persistida), `studio/timeline.js` (biblioteca de fontes, régua, pistas só com a janela visível, propriedades/mixer recolhíveis, campos numéricos ir-ao-quadro/zoom), `studio/editor.js` (monta a timeline no slot do documento suportado) e `studio/studio.css`; vista por projeto em `localStorage` (`jukebox-studio-vista:<projectId>`), fora do documento. `tests/studio-geometria.test.mjs` com 13 testes (clipes em 0 e ~1e9 quadros; timeline sem decode comprovada por busca no código-fonte); `npm run typecheck`: 0 erros; `npm test`: 199/199. Propriedades do clipe são somente leitura até ST06a; forma de onda é só placeholder (ST05b). Caixa mantida aberta: **sem validação visual/teclado no navegador** (sem DOM nos testes) nem teste automatizado de montagem do DOM da timeline.
- [ ] **ST05b — Picos progressivos e cache.**
  - **Depende de:** ST05a e ST03b. **Arquivos:** criar `studio/picos.js`, `studio/picos.mjs`, `tests/studio-picos.test.mjs`.
  - **Como:** mínimos/máximos por canal em blocos de 256 quadros, níveis superiores por agregação ×4, chave hash/taxa/versão. Worker de módulo para varredura PCM admitido, contabilizando transferência/cópias. Não transferir o único buffer ainda usado pelo transporte. Priorizar clipe visível e mostrar placeholder quando bloqueado ou em análise.
  - **Testes:** impulso, silêncio, último bloco parcial, mudança de zoom sem reanálise e resultado atrasado descartado. Medir análise da fixture e fonte de 10 minutos; se exceder guardas, comprovar recusa anterior à alocação, sem forçar decode.
  - **Pronto quando:** pan/zoom não bloqueia edição nem inicia trabalhos repetidos. Registrar equipamento, memória estimada e maior tarefa da UI. **Commit:** `(performance) cache studio waveform peaks by zoom level`.
  - **Nota (13/12/2026):** Implementado em `studio/picos.mjs` (pirâmide pura: blocos de 256 quadros, níveis x4, chave `hash@taxa@conversor+picos-v1`, orçamento e `resumirColunas`), `studio/picos.js` (serviço com fila de uma análise por vez só para fontes de clipes visíveis, recusa por orçamento antes de ler blob/decodificar/alocar, cache LRU de 16 MiB de pirâmides, descarte de resultado atrasado por AbortSignal/token, pin do PCM liberado ao fim; executor no lugar em passos de ~1 Mi quadros e executor com Worker), `studio/picos-worker.js`, ligação em `studio/timeline.js` (canvas no lugar do placeholder; estados na-fila/analisando/bloqueado/indisponível/erro mantêm placeholder) e `studio/editor.js`. O worker recebe só uma cópia do PCM (o buffer do transporte nunca é transferido) e a cópia/transferência é contabilizada em `obterEstatisticas()`; se a cópia não cabe no orçamento, usa o executor no lugar. `tests/studio-picos.test.mjs`: 13 testes (impulso, silêncio, último bloco parcial, zoom sem reanálise, resultado atrasado descartado, uma tarefa por vez com prioridade, recusa de 10 min estéreo sem decode/execução, worker com cópia). `npm run typecheck`: 0 erros; `npm test`: 220/220.
  - **Medições** (Node v22.23.4, Intel Xeon E5-2640 v3, 16 threads, 31 GiB, Linux 7.3.8; varredura de seno sintético, não é medição de UI): fixture 10 s estéreo 3,7 MiB de PCM: 52 ms síncrono, 10 ms incremental, maior passo 4,9 ms; 1 min estéreo (22 MiB): 46 ms, maior passo 13,9 ms; 10 min mono (110 MiB): 267 ms síncrono, 318 ms incremental, maior passo 15,3 ms, pirâmide 1,1 MiB; 10 min estéreo (220 MiB): 406 ms síncrono, 474 ms incremental, maior passo 33 ms, pirâmide 2,3 MiB. A pirâmide custa ~1% do PCM. Pelas guardas atuais (128 MiB), 10 min estéreo é recusado já em `estimarOrcamentoDecode` e 10 min mono só entra em memória se já estiver no cache; o worker com cópia dessa fonte (111 MiB) é recusado e cai no executor no lugar. Como o decode completo é o gargalo de memória, as guardas não foram alteradas.
  - **Pendências:** caixa mantida aberta. Sem validação no navegador (worker real, canvas, fluidez de pan/zoom, maior tarefa da UI em equipamento real) e o `picos-worker.js` não foi executado de fato (teste usa worker falso). Cache de picos só em memória (sem persistência em `derived`); decode de fonte visível ocorre ao exibir o clipe, sem confirmação do usuário.

### ST06 — Edição não destrutiva

- [x] **ST06a — Comandos e histórico.**
  - **Depende de:** ST05a. **Arquivos:** criar `studio/comandos.mjs`, `studio/historico.mjs`, `tests/studio-comandos.test.mjs`.
  - **Como:** mover, dividir, aparar, copiar, duplicar, excluir e alinhar. Comandos validam antes de aplicar; falha não produz mudança parcial. Guardar inversas e um checkpoint; limite inicial 100 comandos, sem blobs/PCM nas entradas. Nova edição limpa redo. O desfazer não atravessa reabertura na V1; avisar essa regra.
  - **Testes/pronto quando:** dividir/reunir conserva intervalos de fonte e ganho; aplicar+desfazer restaura documento musical; IDs novos não colidem. **Commit:** `(feature) add reversible studio clip commands`.
  - **Nota (13/12/2026):** Implementado em `studio/comandos.mjs` (`aplicarComando(doc, comando, {gerarId})` -> `{ok,documento,inversa,direta,criados}` ou `{ok:false,erro:{codigo,caminho,mensagem}}`; tipos mover, dividir, reunir, aparar, copiar, duplicar, excluir, alinhar, lote e patch; inversa é um `patch` por ID/índice, sem PCM; validação final com `validarProjeto`, sem mutar a entrada), `studio/historico.mjs` (`criarHistorico`: limite 100, checkpoint, redo limpo por nova edição, recusa binários, `AVISO_HISTORICO_REABERTURA`) e `tests/studio-comandos.test.mjs` (8 testes: dividir/reunir conserva fonte, ganho e fades; aplicar+desfazer+refazer de cada comando com deepEqual; IDs sem colisão com gerador colidente; limite de 100; falha sem mudança parcial). `npm run typecheck`: 0 erros; `npm test`: 207/207. Sem integração na UI (fica para ST06b); divisão zera fadeOut do trecho esquerdo e fadeIn do direito.
- [ ] **ST06b — Gestos, grupos e deslocamento.**
  - **Depende de:** ST06a e ST05b. **Arquivos:** editor/timeline e comandos; testes correspondentes.
  - **Como:** arrasto cria prévia e confirma um único comando; Escape cancela. Modo padrão sobrepõe. Deslocar seguintes é opção explícita, limitada às pistas selecionadas e ao intervalo da edição; mover grupo afeta todos os seus membros. Definir recusa quando o deslocamento produz quadro negativo. Snap a marcador é opcional e nunca altera offsets relativos do grupo.
  - **Testes/pronto quando:** desfazer gesto de grupo restaura todas as posições; teclado e mouse produzem o mesmo comando; arrasto cancelado não salva revisão. **Commit:** `(feature) connect studio editing gestures and grouped moves`.
  - **Nota (13/12/2026):** Implementado em `studio/gestos.mjs` (puro: `planejarMover` com deslocar seguintes explícito/limitado às pistas da seleção e ao que vem depois da edição, snap por deslocamento comum que preserva offsets relativos e recusa de quadro negativo/inseguro; `criarGestoArrasto` com prévia, `confirmar` único e `cancelar`; `planejarMoverPorPasso`, `planejarDividirNoQuadro`, `planejarExcluir`, `planejarDuplicar`, `planejarPropriedade`, `clipesDoGrupo` com subgrupos; `criarSessaoEdicao` que aplica o comando, entrega o documento a `registrarAlteracaoDocumentoStudio` e só então grava a inversa no histórico; `interpretarAtalhoHistorico`), ligado em `studio/timeline.js` (seleção múltipla com Ctrl/Shift+clique e por grupo no mixer, arrasto com prévia e Esc, Alt+setas pelo passo da régua, S divide no playhead, Delete, Ctrl+D, botões equivalentes, campos numéricos editáveis, playhead por clique na régua ou campo, aviso de reabertura nas propriedades) e `studio/editor.js` (sessão por montagem, Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y no host do Studio, histórico reiniciado ao carregar/cancelar documento), mais CSS. `tests/studio-gestos.test.mjs`: 10 testes (desfazer de gesto de grupo restaura posições, teclado = mouse = campo numérico, arrasto cancelado não grava, deslocamento negativo recusado, snap, seguintes, dividir/excluir/duplicar, propriedades, somente leitura). `npm run typecheck`: 0 erros; `npm test`: 251/251 (um `mix.test.mjs` falhou uma vez por tempo e passou ao repetir).
  - **Pendências:** caixa mantida aberta: **nada foi validado no navegador** (arrasto com ponteiro, prévia, Esc durante o arrasto, foco após re-render, atalhos reais); a ligação DOM não tem teste automatizado. Mover entre pistas por arrasto vertical não foi implementado (o plano aceita `novaPistaId`, a UI não o usa); o playhead é local da timeline até o transporte (ST07) assumir. Esc com foco fora da timeline durante um arrasto ainda sai do Studio.

### ST07 — Plano comum e transporte

- [x] **ST07a — Compilar eventos de áudio.**
  - **Depende de:** ST06a e ST03b. **Arquivos:** criar `studio/plano-audio.mjs`, `studio/curvas.mjs`, `tests/studio-plano-audio.test.mjs`.
  - **Como:** `compilarPlano(projeto, { inicioFrame, fimFrame, modo })` devolve eventos com fonte, pista, início relativo, offset, duração, curvas e recursos exigidos. Usar interseção de intervalos, mantendo silêncio inicial e origem da seleção. `modo` distingue escuta de publicação, sobretudo solo. Não criar nós nem arredondar segundos dentro do domínio.
  - **Testes/pronto quando:** seleção no meio de clipe, clipes sobrepostos e soma conhecida; nenhum evento fora da seleção nem referência sem mídia disponível. O plano serve à prévia e ao render. **Commit:** `(feature) compile shared studio audio plans in frames`.
  - **Nota (13/12/2026):** Implementado em `studio/plano-audio.mjs` (`compilarPlano`, retorna `{ ok, modo, sampleRate, inicioFrame, fimFrame, duracaoFrames, eventos, omitidos, problemas, bloqueado, recursos }`; evento com `clipId, sourceId, trackId, inicioFrame` relativo, `offsetFonteFrame, duracaoFrames, curva, pista { id, gain, pan, grupos[] }`), `studio/curvas.mjs` (`criarCurvaDoClipe`, `recortarCurva`, `ganhoNoQuadro`, `FORMAS_CURVA` com `linear` e `potencia-constante`) e `tests/studio-plano-audio.test.mjs` (8 testes: recorte no meio do clipe, silêncio inicial, bordas, fonte indisponível bloqueia, solo/mudo por modo, soma contra referência independente a 1e-12, fixture de 768.000 quadros). `npm run typecheck` (0 erros) e `npm test` (228/228). Pan não entra na soma de referência (fica para ST08a).
- [ ] **ST07b — Agendar e descartar a prévia.**
  - **Depende de:** ST07a, ST06b e ST01b. **Arquivos:** criar `studio/transporte.js`, `studio/grafo-audio.js`, `tests/studio-transporte.test.mjs`.
  - **Como:** pin das fontes antes de tocar; escolher origem de relógio com antecedência mínima centralizada, inicialmente 100 ms. Agendar fontes admitidas pelo mesmo contexto; pausa guarda quadro, busca invalida execução e recria fontes. Repetição agenda fronteiras pelo relógio e índice de ciclo, com janela de antecipação; não acumular durações arredondadas. Definir política de suspensão: pausar transporte e pedir retomada, sem recuperar tempo de parede perdido.
  - **Testes:** contexto falso cobre offsets, cancelamento e callbacks tardios; captura offline de impulsos verifica 100 ciclos. Audição real no Chromium e WebKitGTK cobre pausa, busca e troca de aba. Se a janela não puder ser cumprida, parar a prévia com explicação, sem silêncio apresentado como reprodução normal.
  - **Pronto quando:** fontes alinhadas, parar/fechar sem retomada tardia e zero nós ativos após descarte. **Commit:** `(feature) schedule synchronized studio preview transport`.
  - **Nota (13/12/2026):** Implementado em `studio/transporte.js` (`criarTransporte`, `criarFontesPcmDeMidias`, constantes `ANTECEDENCIA_MINIMA_SEGUNDOS`=0,1, `JANELA_ANTECIPACAO_SEGUNDOS`=1,5), `studio/grafo-audio.js` (`criarExecucaoAudio`: nós pertencem à execução, `cancelar()` para/desconecta tudo) e `pontosDaCurva` em `studio/curvas.mjs`; 13 testes em `tests/studio-transporte.test.mjs` com contexto falso (offsets e instantes exatos, recusas antes de começar, busca/token, pausa/retomada, suspensão, parar/fechar com zero nós e callbacks tardios, confirmação pendente cancelada, repetição de 100 ciclos sem deriva, janela perdida, fim sem repetição). Não há `OfflineAudioContext` no Node: a captura de impulsos foi substituída por simulação do agendamento, comparando cada instante com `t0 + (ciclo * duração + quadro) / taxa`. `npm run typecheck` (0 erros) e `npm test` (251/251). Caixa mantida aberta: falta audição real no Chromium e WebKitGTK (pausa, busca, troca de aba e captura offline de impulsos) e a ligação na UI do editor. Pan e roteamento de grupos ficam para ST08a (aqui o ganho de pista e grupos entra como escala constante da automação).
  - **Nota UI (13/12/2026):** Transporte ligado ao editor e à timeline (**nada validado no navegador**, sem áudio real). Regras puras em `studio/reproducao.mjs` (intervalo a tocar: seleção da régua, senão playhead até o fim dos clipes; fontes necessárias; decisão do Espaço; mensagens de recusa) e controle em `studio/reproducao.js` (decodifica com as guardas existentes só as fontes do intervalo antes de tocar; recusas do transporte viram texto; pedido pendente de "ouvir simultaneamente" é refeito com `permitirSimultaneo`); `tests/studio-reproducao.test.mjs` (11 testes, transporte falso). `studio/editor.js` cria um transporte por montagem sobre a escuta e o registro de mídias, o fecha no descarte do Studio e o para ao carregar/cancelar documento; Espaço alterna tocar/pausar em listener no host (ignora campos editáveis e botões, exceto clipes). `studio/timeline.js`: botões Tocar/Pausar e Parar, Repetir seleção, seleção na régua por arrasto, Shift+clique ou campos início/fim, clique na régua move o playhead e chama `buscar`, o playhead segue `aoMudarPosicao` (atualização leve da linha, vista rola se sair da janela) e mensagens na região aria-live. Decisão: editar (inclusive desfazer/refazer) durante a prévia a PAUSA com aviso; o plano é recompilado ao tocar de novo, na posição em que parou. `npm run typecheck`: 0 erros; `npm test`: 272/272. Pendências: Espaço em clipe deixou de selecionar (Enter seleciona); decode antes de tocar pode consumir a ativação do gesto do usuário em navegadores restritivos (não verificado); pausa por edição não trata o pedido pendente de confirmação.

### ST08 — Mixer

- [ ] **ST08a — Ganhos, fades e precedência.**
  - **Depende de:** ST07b. **Arquivos:** plano/curvas/grafo; criar `tests/studio-mix.test.mjs`.
  - **Como:** ordem fonte → ganho/fade do clipe → soma da pista → ganho/pan da pista → grupos → mestre privado. Mudo de pista ou ancestral prevalece sobre solo; solo abre pista e ancestrais necessários apenas na escuta. Publicação usa mudo persistido e ignora solo. Crossfade é comando explícito sobre dois clipes: linear para correlacionados, potência constante como alternativa; não adicionar fade oculto a toda sobreposição. Definir panorama com `StereoPannerNode`; capacidade ausente bloqueia esse processamento com mensagem.
  - **Testes/pronto quando:** silêncio, ganho acumulado, solo+mudo, centro mono/estéreo e curvas nas bordas têm resultados conhecidos. **Commit:** `(feature) define studio mix routing and clip crossfades`.
  - **Nota (13/12/2026):** Implementado: grafo real por pista em `studio/grafo-audio.js` (fonte → ganho/fade do clipe → barramento da pista com ganho → `StereoPannerNode` quando `pistaPrecisaPanner` → nós de grupo encadeados → mestre privado; `verificarCapacidadesMix` bloqueia com `MENSAGEM_PAN_INDISPONIVEL`); plano com `pistas[]` e `canais` (`studio/plano-audio.mjs`); referência pura `studio/mix-referencia.mjs` (`avaliarMix`, `ganhosDePan`) para testes e ST11a; comando `crossfade` em `studio/comandos.mjs` (dois clipes da mesma pista com sobreposição parcial; fades cobrem a sobreposição; `curva` `linear` ou `potencia-constante`; reversível); campos opcionais `fadeInCurve`/`fadeOutCurve` no clipe (`projeto.mjs`, `validacao.mjs` com `CURVA_FADE_INVALIDA`); `estimarOrcamentoReproducao` em `studio/recursos.mjs` (PCM pinado + cópias em `AudioBuffer`) usado pelo transporte antes de criar o contexto. Decisão de pan: mono centrado a −3 dB; barramento estéreo com pan 0 é identidade e dispensa o nó; fonte mono em pista com fonte estéreo é duplicada em L/R antes do pan; mais de 2 canais fica limitado a 2 (downmix do navegador, fora da referência). `tests/studio-mix.test.mjs` (10 testes) e `npm run typecheck` (0 erros), `npm test` (261/261). Caixa mantida aberta até ouvir no navegador (fades de potência constante são automação linear em 16 passos, não curva exata) e confirmar o pan em Chromium e WebKitGTK.
- [ ] **ST08b — Controles e medição.**
  - **Depende de:** ST08a. **Arquivos:** editor/grafo/CSS; criar `studio/mixer.js`.
  - **Como:** ganho em dB na UI, linear no documento; pan, solo, mudo, grupos e peak hold com reset. Medir pico de amostra, não chamar de true peak. Avisar sobre soma saturada; não normalizar nem limitar silenciosamente. Medidor visível não grava comandos nem dispara autosave.
  - **Testes/pronto quando:** soma de pistas correlacionadas acima de 1 sinaliza clipping; ajustar valor numérico é reversível. Render fará análise completa antes de confirmar publicação. **Commit:** `(feature) add studio mixer controls and sample peak meters`.
  - **Nota (13/12/2026):** Implementado em `studio/mixer.mjs` (puro: dB<->linear, leitura/formatação de dB e pan, `planejarAjusteMixer`, `planejarCrossfade`, `criarPeakHold`, `analisarSoma` sobre `avaliarMix`, `avisoDeSaturacao`), `studio/mixer.js` (linhas de pista e grupo com mudo, solo, ganho em dB, pan, medidor com pico de amostra e peak hold, botão "Zerar picos", aviso aria-live de soma saturada; loop de leitura só enquanto toca), `studio/comandos.mjs` (novo comando `mixer` com `ajustes` de ganho/pan/mudo de pistas e grupos; a inversa restaura os valores antigos, em `lote` quando clipes também mudam; escolhido no lugar de `patch` porque o `patch` existente só cobre clipes), `studio/grafo-audio.js` (AnalyserNode por pista e no mestre como tap de leitura, sem mudar o roteamento; janela de 4096 amostras; `lerPicos()`), `studio/transporte.js` (apenas `lerPicos()` exposto), `studio/timeline.js` (mixer no painel, curva e botão de crossfade com dois clipes selecionados) e `studio/editor.js` (conjunto de solo passado ao transporte por `obterSolo`). O ganho continua linear no documento; cada ajuste confirmado é uma entrada de histórico/autosave; o medidor só lê e nunca passa pela sessão. Nada é normalizado nem limitado: a soma >1 só gera aviso. `tests/studio-mixer.test.mjs`: 9 testes (conversões, pistas correlacionadas 0,7+0,7 sinalizam saturação e baixar uma pista a resolve, ajuste aplica/desfaz/refaz, recusas sem mudança parcial, lote com mixer, peak hold e medidor sem registro, tap de medição com contexto falso incluindo desligamento com zero nós, contexto sem AnalyserNode, crossfade linear e de potência constante com desfazer). `npm run typecheck`: 0 erros; `npm test`: 290/290.
  - **Pendências:** caixa mantida aberta: **nada validado no navegador nem com áudio real** (medidores, loop de leitura, foco ao reconstruir o mixer). O medidor lê a janela de 4096 amostras mais recente e pode perder picos entre leituras muito espaçadas; é pico de amostra, não true peak. Editar ganho/mudo/solo durante a prévia a pausa (o plano é recompilado ao tocar); ajuste ao vivo dos nós ficou fora. O pico é medido depois do pan da pista e antes dos grupos.

## Fase 3 — Primeira publicação

### ST11 — Renderização

- [ ] **ST11a — Render offline e codificação WAV.**
  - **Depende de:** ST07–08 completos. **Ler:** `loop-export.mjs` apenas para distinguir o fluxo de servidor existente.
  - **Arquivos:** criar `studio/renderizador.js`, `studio/wav.mjs`, `tests/studio-wav.test.mjs`; usar plano/grafo comuns.
  - **Como:** render de seleção, mix ou grupo isolado explícito. Output estéreo da mix; stems por pista/grupo compartilham origem e quadros, incluindo silêncio. WAV PCM 16-bit little-endian, sem dither na V1 e com quantização/saturação documentadas. Pré-analisar float, mostrar pico e pedir correção/confirmação de clipping antes da publicação. Limite de RIFF de 32 bits validado antes da alocação; RF64 fora do escopo. Orçamento inclui buffer offline, PCM residente e WAV; render de stems um por vez.
  - **Testes:** cabeçalho, canais, extremos PCM, arredondamento, silêncio inicial e duração; comparar float com soma de referência até 1e−6 e PCM até 1 LSB para fixtures sem efeitos. Mesmo plano e curvas em prévia e offline; dublês de nós não substituem render real.
  - **Pronto quando:** arquivo independente toca com taxa/quadros corretos; falha não deixa publicação parcial. **Commit:** `(feature) render studio mixes and aligned stems as wav`.
  - **Nota (13/12/2026):** Implementado em `studio/wav.mjs` (`codificarWavPcm16`, `quantizarAmostra`, `calcularTamanhoWav`, `analisarPicos`; PCM 16-bit LE, sem dither, arredondamento ao mais próximo com empate para +∞ e saturação em [−32768, 32767]; RIFF de 32 bits validado antes de alocar), `studio/renderizador.js` (`criarRenderizador({ criarContextoOffline, fontesPcm, limiteBytesTrabalho })` com `renderizar({ projeto, inicioFrame, fimFrame, alvo })` para mix, pista ou grupo, e `renderizarStems` um por vez; usa `compilarPlano` em `'publicacao'`, o mesmo `grafo-audio.js` e um contexto offline próprio por render; resultado traz `canais`, `analise` (pico de amostra, clipping) e `gerarWav({ confirmarClipping })`, que recusa saturação não confirmada), `isolarAlvo` em `plano-audio.mjs` e `estimarOrcamentoRender` em `recursos.mjs` (PCM pinado + buffers de áudio + saída float + WAV, recusado antes de criar o contexto). `tests/studio-wav.test.mjs` (9 testes: cabeçalho, canais, extremos, arredondamento, silêncio inicial, duração, limite RIFF, clipping, orçamento e recusas, stems somando a mix, float até 1e−6 e PCM até 1 LSB da referência `avaliarMix`); `npm run typecheck` (0 erros) e `npm test` (281/281). Os testes usam um contexto offline FALSO que executa o grafo (fonte, ganho com rampas lineares, pan, soma), e dublês não substituem render real: caixa mantida aberta até rodar em `OfflineAudioContext` no Chromium e WebKitGTK (incl. arredondamento do início das fontes ao quadro e verificação de que o arquivo toca com taxa/quadros corretos). Fades de potência constante são automação linear em 16 passos (até ~2e−4 da curva exata), medido no teste.
- [ ] **ST11b — Jobs, cancelamento e caudas.**
  - **Depende de:** ST11a. **Arquivos:** renderizador/editor/recursos; criar `tests/studio-render-job.test.mjs`.
  - **Como:** um job com revisão congelada, seleção, estimativa, estado e token. Edição posterior não muda o render em curso. Antes dos efeitos, cauda é zero; preparar política corte exato/preservar cauda para ST10. Progresso por etapas, sem percentual fictício do `startRendering`. Cancelamento descarta saída e impede cadastro, mesmo que render nativo termine depois.
  - **Pronto quando:** estimativa excedida recusa antes de criar contexto; seleção menor só é oferecida se também couber a decodificação das fontes completas. Testar cancelar e iniciar outro job. **Commit:** `(feature) manage bounded studio render jobs and cancellation`.

### ST12 — Catálogo persistente e integração

- [ ] **ST12a — Guardar e reabrir publicações.**
  - **Depende de:** ST11b e ST04. **Arquivos:** criar `studio/publicacao.js`, `tests/studio-publicacao.test.mjs`; repositório.
  - **Como:** congelar revisão e guardar WAV, hash e manifesto validados em `publications`; não depender de `derived`. API listar/resolver por publicação/versão/hash. Exclusão de projeto não remove publicação. URL de reprodução nasce ao resolver e é revogada ao liberar, nunca persistida. Preparar integração pendente com operação idempotente por ID.
  - **Testes/pronto quando:** reiniciar sem fontes/rascunho ainda resolve WAV publicado; quota e cancelamento mantêm versão anterior. **Commit:** `(feature) persist immutable studio audio publications`.
- [ ] **ST12b — Adaptar faixa, SFX e cena.**
  - **Depende de:** ST12a. **Ler:** `player.js:addSongToPlayer/ensureSongAudio`, `scenes.js:getSongIdentity/matchesSceneTrack/resolveSceneTrack`, `scene-build.js`, `mesa.js:pedidoDeCena/pedidoDeProntidao/pedidoDeEfeito`, `upload-song.js`.
  - **Arquivos:** publicação e adaptador de biblioteca; alterações pontuais em player/scenes/mesa/upload; `tests/scene-build.test.mjs`, `tests/prontidao.test.mjs` e teste de publicação. Dividir registro de faixa e ligação de cena se ultrapassar uma mudança lógica.
  - **Como:** carregar catálogo leve ao iniciar sem decodificar áudios. Registro do player associa ID de sessão ao ID persistente; adicionar resolução opcional por publicação antes do fallback legado por título. Registrar faixa/SFX com efeitos impressos desativados. Cena usa `montarCena` e mantém referência leve. Resolver disponibilidade da mídia em segundo plano antes de anunciar prontidão; os handlers síncronos atuais contam a referência como faltante enquanto não estiver resolvida, em vez de retornar sucesso antecipado ou mudar o protocolo para uma Promise. Mudança de versão em reprodução só vale para próxima ativação após confirmação.
  - **Como recuperar:** mídia durável precede cena; repetir integração pendente sem duplicar faixa/cena. Se `localStorage` falhar, mostrar pendência e preservar cena/versão anterior; não anunciar êxito durável. Não mudar protocolo `mesa-core` para satisfazer status local.
  - **Testes/pronto quando:** reiniciar, tocar faixa, SFX por atalho e cena pela Mesa sem abrir Studio; nomes iguais não trocam identidade; cena antiga funciona; remover fonte não afeta publicação. **Commit:** `(feature) resolve studio publications in player scenes and readiness`.

### ST13 — Presets e desktop estático

- [ ] **ST13a — Contrato de mídia explícito e leitura legada.**
  - **Depende de:** ST12b. **Ler:** todos os caminhos `.mp3` em `upload-song.js`, inclusive `savePresetBrowserFallback`, `savePreset`, `loadPresetSongFiles`, `receberMusicaNoPlayer` e remoção/renomeação.
  - **Arquivos:** criar `studio/preset-formato.mjs`, `tests/studio-preset-formato.test.mjs`; ajustar leitores no upload.
  - **Como:** definir metadado versionado opcional com nome de arquivo, formato/MIME, publicação/versão e hash quando disponível. Ausente, usar exatamente a resolução legada MP3/JPG. Não exigir metadados novos de presets antigos. Novo áudio WAV mantém extensão e MIME corretos; rejeitar extensão/cabeçalho incompatíveis com indicação do item. Não converter arquivo só renomeando.
  - **Pronto quando:** fixtures antigas, novas e com títulos iguais resolvem arquivos corretos, sem iniciar áudio nem exigir servidor. **Commit:** `(feature) read explicit preset audio formats with legacy fallback`.
- [ ] **ST13b — Escrita, atualização e recepção.**
  - **Depende de:** ST13a. **Arquivos:** upload e contrato de preset; testes de formato e publicação.
  - **Como:** migrar escritor com handle, fallback do navegador, atualização, exclusão e importação desktop para usar o nome explícito. Planejar operações antes de escrever; só referenciar mídia nova após escrita confirmada. Não apagar arquivo compartilhado por outro item. Recepção legada continua MP3; extensão para WAV deve negociar metadados com o chamador, ou recusar esse caminho e oferecer importação local compatível. Não pressupor que chamador externo já foi atualizado.
  - **Não fazer:** codificador MP3 novo; WAV é saída básica. Servidor pode ser opção futura identificada por capacidades, sem requisito de publicação.
  - **Testes/pronto quando:** salvar/reimportar preset antigo e novo, atualizar e apagar, simular falha entre arquivos e manifesto, receber legado e rejeitar WAV mal declarado. Testar no navegador sem File System Access e no desktop sem servidor. **Commit:** `(feature) preserve audio formats across preset write and update paths`.

## Fase 4 — Acabamento

### ST09 — Automação

- [ ] **ST09a — Curvas e avaliação temporal.**
  - **Depende de:** ST13 e ST08. **Arquivos:** projeto/validação/curvas/plano; criar `tests/studio-automacao.test.mjs`.
  - **Como:** pontos por pista em quadros absolutos, parâmetro ganho linear ou pan, interpolação degrau/linear. Um ponto por parâmetro/quadro; último comando substitui o existente explicitamente. Antes do primeiro ponto usa valor base; depois do último mantém valor. Em degrau de ganho, rampa técnica de até 5 ms, limitada ao próximo evento; a mesma função define valor efetivo após busca e render. Automação substitui valor base da pista; ganho do clipe e do grupo continuam multiplicativos.
  - **Testes/pronto quando:** buscar dentro de curva/rampa coincide com executar desde o início. Copiar clipe mantém fades e não duplica automação absoluta da pista. **Commit:** `(feature) evaluate studio track automation consistently`.
- [ ] **ST09b — Edição de envelopes.**
  - **Depende de:** ST09a. **Arquivos:** timeline/editor/comandos e testes.
  - **Como:** faixa de automação visível por parâmetro, edição numérica, selecionar/mover/apagar pontos, escolha de interpolação e desfazer em lote. Diferenciar fades de clipe e automação de pista visualmente e nos controles.
  - **Pronto quando:** editar por teclado/mouse, salvar/reabrir e comparar prévia/render sem mudanças na sessão. **Commit:** `(feature) add editable studio automation lanes`.

### ST10 — Efeitos compatíveis com render

- [ ] **ST10a — Auditoria e fábrica de nós.**
  - **Depende de:** ST09a e ST11. **Ler:** registro, `base-effect.js`, `filter-effects.js`, `time-effects.js`, `playback-effects.js` e testes de motor/speed/reverse.
  - **Arquivos:** criar `studio/efeitos.js`, `studio/efeitos-catalogo.mjs`, `tests/studio-efeitos.test.mjs`; extrair fábrica em `mixing/effects/` só se compartilhamento for seguro.
  - **Como:** tabela por efeito com parâmetros, dependência de elemento/eventos, latência, cauda e suporte offline. Contrato fábrica recebe contexto, entrada, saída e parâmetros; não altera singleton nem `HTMLAudioElement`. Ordem inicial: efeitos da pista após ganho/pan e antes do grupo; mestre/grupo sem efeitos na V1. Habilitar filtros, depois eco e reverb após prova de equivalência. Impulso de reverb é mídia/derivado identificado e determinístico, sem sorteio novo a cada render. Compensar atraso conhecido por pista, sem deslocar clipes.
  - **Testes/pronto quando:** impulso e seno verificam cadeia nos dois contextos; efeitos antigos do player continuam passando. Se não houver equivalência, manter efeito bloqueado e registrar motivo, sem simular suporte. **Commit:** `(refactor) separate renderable studio effect node factories`.
- [ ] **ST10b — Interface, caudas e bloqueios.**
  - **Depende de:** ST10a e ST09b. **Arquivos:** catálogo/editor/plano/renderizador; testes de efeitos/render.
  - **Como:** ordem, bypass e parâmetros persistidos; nenhum parâmetro só de UI. Registrar latência/cauda por efeito e acumular pela cadeia. Cauda de eco usa limiar −60 dB e teto de 30 s, com indicação quando truncada; feedback fora da faixa estável é inválido. Loop exato corta no quadro final; preservar cauda estende a saída e mostra nova duração. `speed`, pitch, reverse e presets ficam bloqueados até política de duração/pré-render específica, sem reinterpretar offsets automaticamente.
  - **Testes/pronto quando:** reverb longo e eco nas bordas, busca no meio e troca de ordem; render incompatível informa item e permite desativar ou cancelar. Revalidar ST11–13 com cadeia ativa. **Commit:** `(feature) expose studio effect chains and explicit tail rendering`.

## Fase 5 — Portabilidade e homologação

### ST14 — Pacote e entrega do editor

- [ ] **ST14a — Formato de pacote e importação defensiva.**
  - **Depende de:** ST13 e ST10. **Arquivos:** criar `studio/pacote.mjs`, `studio/pacote.js`, `tests/studio-pacote.test.mjs`.
  - **Como:** pacote `.jukebox-studio` em contêiner ZIP com manifesto JSON versionado e mídia sob hash; escolher biblioteca pequena com import/export incremental e licença compatível nesta ficha, registrando tamanho e justificativa antes de adicionar dependência. Sem carregar biblioteca no boot. Incluir documento privado e fontes/derivados não reconstruíveis necessários, inclusive edições IN/MA opacas; excluir PCM temporário, picos e histórico de ensaio. Publicações só entram se escolhidas explicitamente e listadas no inventário.
  - **Como validar:** conferir versão, entradas duplicadas, caminhos absolutos/`..`, contagem, tamanho descomprimido acumulado e por entrada, hash e referências antes de ativar. Tetos do pacote usam quota disponível e orçamento do importador; números devem ser definidos e testados antes de habilitar importação. Extrair para estágio, só criar projeto quando todos os itens obrigatórios estiverem válidos. Nunca sobrescrever projeto existente por ID sem criar cópia/confirmar substituição.
  - **Pronto quando:** pacote válido abre em outro perfil sem originais; corrompido/excessivo/traversal é recusado sem projeto parcial. **Commit:** `(feature) package portable studio projects with verified media`.
- [ ] **ST14b — Medições e regressões reais.**
  - **Depende de:** ST14a e todos os marcos anteriores. **Arquivos:** criar `docs/studio-validacao.md` e roteiro reprodutível em `tests/` ou `scripts/`, sem depender dos arquivos locais não versionados.
  - **Como:** executar a matriz abaixo no Chromium e na Mesa/WebKitGTK. Registrar SO, versões, CPU/RAM, taxa/dispositivo de áudio, tamanho das fontes, tempos, estimativas PCM e memória observada quando mensurável. Testar abertura/fechamento dez vezes e sessão de 30 min. Limite excedido com recusa clara é resultado esperado; não marcar suporte ao caso recusado.
  - **Pronto quando:** evidências de escuta, alinhamento, recuperação e limites acompanhadas dos comandos/fixtures; nenhuma falha de integridade pendente. Typecheck/testes e `desktop:prep` concluídos; falha de ambiente explicitamente registrada não vira aprovação de áudio. **Commit:** `(test) validate studio publication and recovery across desktop targets`.
- [ ] **ST14c — Tutorial e encerramento.**
  - **Depende de:** ST14b. **Arquivos:** tutorial em `docs/`, este plano e `docs/README.md`.
  - **Como:** documentar atalhos, escuta simultânea, quota, religação, cópia de segurança, limites medidos, diferença salvar/publicar e formato de preset. Registrar desvios de arquitetura, sem reclassificar limitações como funcionalidade pronta. Marcar marcos apenas quando todas as fichas e aceites estiverem comprovados.
  - **Pronto quando:** executar o roteiro comum sem consultar código; publicar e reabrir em outro perfil com Studio fechado. **Commit:** `(docs) document studio workflow and verified limits`.

## Matriz de validação

Os testes puros entram em `tests/*.test.mjs`, já cobertos por `npm test`; não criar suite que o comando padrão ignore sem registrar seu comando. Adaptadores exigem testes de erro e I/O real no ambiente apropriado. Não instalar harness E2E novo só para documentação: escolher/reusar ao executar ST01 e registrar como rodá-lo.

| Caso | Evidência esperada |
| --- | --- |
| Fixture comum: 8 compassos, 120 BPM, 48 kHz, 16 s | 768.000 quadros; soma conhecida, silêncio inicial e posição de todos os impulsos preservados. |
| Origem 44,1 kHz, mono/estéreo | Conversão verificada sem deriva; metadado original não confundido com taxa do projeto. |
| Fonte longa e mistura que excede orçamento | Navegação por metadados; decode/render recusados antes de alocar. Registrar tamanho aceito e recusado, sem prometer edição ilimitada. |
| Busca, pausa, loop, suspensão e retorno | Fontes continuam alinhadas; callbacks cancelados não ressuscitam áudio. |
| Salvar interrompido, quota e duas abas | Revisão anterior íntegra, conflito explícito e indicador de salvamento verdadeiro. |
| Mídia ausente, hash errado e cache limpo | Abrir parcialmente e religar; publicação independente continua disponível. |
| Sessão ativa, prévia e captura/transmissão | Prévia ausente do mix da sessão; volume e cena preservados; escolha de escuta explícita. |
| WAV, stems, automação e efeitos | Taxa/cabeçalho/quadros, tolerâncias de referência, clipping e caudas conferidos. |
| Reinício sem servidor ou Studio aberto | Faixa, SFX e cena publicados resolvidos; prontidão falha se mídia obrigatória faltar. |
| Preset legado/novo, recepção desktop e nomes iguais | Identidade correta e formato real preservado em leitura, escrita, atualização e remoção. |
| ZIP inválido, importação cancelada, outro perfil | Sem ativação parcial, caminhos rejeitados e projeto recuperável sem fontes externas. |

## Integrações futuras e limites

Ao selecionar composição adaptativa, **Transições** oferece matriz simples (MA03–04) e editor avançado compartilhado (MA16–19, FG13–15). Timeline continua responsável por cortes, notas, mixagem, automação e efeitos; grafo escolhe versões prontas. ST02 reserva IDs/extensões; ST14 preserva a definição privada sem exigir editor avançado instalado. Ao voltar do canvas, restaurar seleção, zoom, playhead e escuta privada. Nenhum ensaio envia áudio ou comando à sessão.

Fora desta entrega: gravação multipista ao vivo, hospedagem de plugins, colaboração, streaming multifaixa de duração arbitrária, RF64, codificador MP3 obrigatório, separação/transcrição e execução do canvas. Esses limites não eliminam a obrigação de publicação convencional, recuperação e compatibilidade legada.

## Registro de execução

Ao fechar cada ficha, anexar **Nota:** com alterações reais, comandos/resultados, evidências de escuta quando aplicável e desvios. Não marcar teste manual como executado com base apenas em leitura de código. Esta revisão detalha o planejamento; ainda não há medições nem suporte homologado do Studio.
