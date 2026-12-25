# Música adaptativa — preparar estados e conduzir a intensidade

[Ordem de entrega e contratos](README.md) · [Studio](studio.md) · [Instrumentos](instrumentos.md) · [Editor compartilhado](../../Atlas/docs/plano/editor-de-fluxos.md)

Plano técnico revisto em 12/12/2026. **Estado em 14/12/2026:** Fases 1 a 3 (MA01–MA12 e MA14a) implementadas; MA02b, MA03 e MA04b seguem abertas à espera de conferência manual da autoria no navegador e no app desktop. A composição é publicada pelo Studio (pacote e reserva estéreo), viaja no preset e toca nas cenas do Jukebox com o Studio fechado, com cartão, atalhos e reserva para a mesa online; falta a escuta manual e o WebKitGTK dessa parte. Nenhum limite homologado (MA15). **Revisão de 15/12/2026:** a autoria ainda expõe o modelo interno; a nova Fase 4 (MA20–MA23) cria um assistente por momentos e leva a sessão à identidade da plataforma, junto da Fase 6 do [Studio](studio.md). MA13, MA14b–c e MA15 passam a ser a Fase 5, e o editor avançado, a Fase 6. MA01–19 continuam sendo marcos; fichas com sufixo são unidades de execução. A ordem técnica abaixo antecipa a análise de compatibilidade remota de MA14, preservando os IDs existentes.

**Objetivo** — preparar versões musicais no Studio e conduzir intensidade pelo player com áudio pronto, inclusive offline. Durante a sessão não separar, transcrever, sintetizar ou renderizar. O Studio e o canvas podem permanecer fechados.

**Fluxo simples** — importar camadas alinhadas → matriz de ganhos → regras por par de estados → ensaiar → publicar pacote e reserva → iniciar cena → pedir estado, cancelar, agora ou encerrar. Fluxo avançado acrescenta decisões ao mesmo transporte, sem criar um segundo motor de áudio.

## Diagnóstico do código atual

| Ponto conferido | Consequência para a implementação |
| --- | --- |
| `scene-build.js` e `scenes.js` usam listas de faixas convencionais; `resolveSceneTrack` resolve identidades legadas e `estadoDaCena` conta referências faltantes. | Extensão adaptativa deve conservar reserva convencional, mas validar também o pacote completo. Não considerar presença de cena suficiente para iniciar canais. |
| `player.js:getMixSources` só enumera faixas renderizadas com `HTMLAudioElement` e estado tocando/pausado. | `AudioBufferSourceNode` adaptativo não entra automaticamente no mix remoto, na UI ou nos comandos globais. Criar adaptador explícito, sem forjar elemento de áudio. |
| `mixing/audio-context.js` tem contexto e barramento mestre privados; `createRecordingTap` conecta esse barramento. | Adicionar acesso controlado ao barramento para o runtime de sessão. O Studio mantém seu contexto privado; não encaminhar sua prévia a essa saída. |
| `mixing/motor.js:criarMotor` prepara elementos de áudio e registra o contexto compartilhado. | Reusar planejamento puro, curvas e fábricas compatíveis, não invocar esse motor como transporte multifaixa de buffers. |
| `mixing/fades.js:stopAllWithFade`, controles de pausa e parada em `player.js` percorrem faixas convencionais. `mesa.js:pedidoDeParar` usa esse fluxo. | Integrar runtime adaptativo a todos esses comandos antes de habilitar cena publicada. Parada não pode depender apenas do cartão adaptativo. |
| `mesa.js` publica `jukebox.mix` a partir de `getMixSources`; `mix.mjs` descreve áudio, posição, taxa e efeitos de elementos. | Reservar política de compatibilidade remota antes da entrega de sessão. Não anunciar adaptação para o ouvinte como se o contrato atual já a executasse. |
| `song-state.mjs` limita pool de elementos, não memória de canais PCM simultâneos. | Preflight mede bytes reais de todos os canais, buffers anteriores ainda ativos e reserva; recusar antes de interromper a cena anterior. |
| Há módulos locais em andamento de superfície, escuta e documento do Studio; `studio/projeto.mjs` usa extensões com `schemaVersion` e `data`. Importação de stems e integração FG continuam futuras. | Adaptativa ainda não existe; caminhos abaixo são propostos. Dependências significam entregas verificadas, sem importar diretamente código do Atlas nem editar `vendor/`. |

Diagnóstico por leitura; não há medidas de latência, RAM ou estabilidade de áudio adaptativo nesta revisão. Revalidar funções e contratos ao iniciar cada ficha.

## Decisões de arquitetura

### Documento privado e pacote de reprodução

- Extensão `extensions.adaptativa = { schemaVersion: 1, data: { id, revision, groupId, grid, markers, loop, initialStateId, layers, states, transitions, exit, advancedRules? } }`, compatível com o envelope opaco de ST02. Posições são quadros inteiros na taxa do projeto, intervalos `[início,fim)`. IDs de estados/camadas/marcadores não mudam com nomes ou ordem visual.
- Camada referencia fonte/render publicado, ganho de preparação e modo `additive` ou `exclusive`, com `exclusiveGroupId` quando necessário. Uma matriz não pode ativar duas mixagens completas do mesmo grupo exclusivo em ganho pleno; substituição é escolha explícita com crossfade entre versões. Stems somáveis e versões completas não são intercambiáveis.
- Estado tem ID, nome, ícone e ganho linear não negativo por camada; ausência de ganho significa silêncio. UI usa dB e texto, sem persistir `−Infinity` em JSON. Solo é monitoração privada, nunca altera matriz publicada. Validar ganho máximo configurado e pico da soma; não normalizar estados silenciosamente.
- Transição tem ID, origem/destino ou regra padrão, fronteira (`now/beat/bar/marker/cycle`), marcador opcional, duração em quadros ou pulsos declarados, curva e prioridade. Grade inicial usa andamento fixo, numerador/denominador e unidade de pulso explícitos. Alterações de andamento são extensão posterior de MA14b.
- Pacote runtime V1: versão de formato, catálogo e motor, ID/revisão da composição, taxa, origem/quadros, referências/hash/formato dos canais, matriz, regras compiladas, loop, saída e reserva estéreo escolhida. WAV PCM é caminho básico. Layout, notas, receita de instrumentos, fontes privadas, modelos e histórico ficam fora do pacote.
- Pacote privado ST14 e pacote de reprodução MA10 são distintos. Publicação conserva dados e blobs necessários fora do cache reconstruível; IDs de publicação/versão identificam a revisão inteira. Alterar projeto não muda runtime já iniciado. Formato futuro fica indisponível para execução adaptativa, preservando reserva válida.

### Tempo musical e pedidos

- Grade declara `pulseUnit` como denominador de figura: 4 = semínima, 8 = colcheia. BPM mede essa unidade. Em 6/8 inicial, usar pulso de colcheia explicitamente; pulso composto pode ser opção futura, sem interpretar 120 BPM de dois modos. Duração do compasso = `numerator * pulseUnit / denominator` pulsos.
- `firstBeatFrame` ancora a grade, incluindo anacruse declarada. Converter índice musical absoluto para quadros sem acumular deltas arredondados. Loop mapeia posição absoluta para quadro local e ciclo; contador começa em 1 e só reinicia em nova execução, não em troca de estado.
- Pedido guarda ID, execução/revisão, instante recebido, origem/prioridade e destino. Escolher fronteira **não anterior** a `agora + antecedência mínima`; exatamente na borda só é válido se ainda houver margem técnica. Sem marcador futuro, usar a política declarada (próxima visita no loop ou erro), nunca espera infinita.
- Antes da fronteira vale o último pedido de mesma prioridade; destino igual ao atual estável cancela pendência. Pedido idêntico já pendente não duplica agendamento. Durante fade, novo pedido calcula ganhos efetivos naquele instante e começa nova transição na próxima fronteira válida; o estado anterior não é tomado como ganho de partida.
- Prioridade: parada global > saída solicitada > pedido manual > regra automática. Pedidos automáticos de mesma prioridade que conflitam são erro de configuração; não depender da ordem acidental de listeners. “Agora” respeita a menor antecedência técnica e rampa anticlíque, indicada como imediata possível, sem prometer latência zero.
- Pausa congela posição musical e cancela fontes/eventos; retomar recria fontes e recalcula pedidos. Suspensão do contexto entra em pausa explícita. Busca muda playhead na prévia; execução publicada V1 não precisa de seek na interface, mas a reconstrução temporal deve ser testável.

### Motor comum e integração de sessão

| Módulos propostos | Responsabilidade |
| --- | --- |
| `adaptativa/documento.mjs`, `validacao.mjs` | Documento/runtime e validação, sem DOM ou I/O. |
| `adaptativa/tempo.mjs`, `pedidos.mjs`, `curvas.mjs` | Posição, fronteiras, arbitragem e envelope efetivo puro. |
| `adaptativa/recursos.mjs`, `preparo.js`, `pacote.js` | Preflight, resolução de mídia e publicação verificada. |
| `adaptativa/transporte.js`, `grafo.js` | Execução sobre contexto/saída fornecidos; não importar UI do Studio. |
| `adaptativa/sessao.js`, `compatibilidade.mjs` | Dono da execução ativa e adaptação aos comandos/capacidades do player. |
| `studio/adaptativa/matriz.js`, `transicoes.js`, `ensaio.js` | Autoria e escuta privada com comandos/revisões ST06. |
| `studio/adaptativa/fluxos.js`, `catalogo.mjs`, `adaptativa/regras.mjs` | Adaptador FG, catálogo e plano musical sem canvas no runtime. |

Módulos novos usam `// @ts-check`. Incluir `adaptativa/` em `jsconfig.json`; `studio/` já é entrega ST01. Planejamento temporal e validação são puros; adaptadores recebem repositório, relógio, contexto e destino.

- MA06a acrescenta `abrirSaidaDeSessao()` em `mixing/audio-context.js`, nome proposto, que devolve contexto compartilhado e entrada do barramento mestre, criados sob gesto/capacidade de reprodução. O runtime liga soma de camadas → ganho da composição → barramento existente. Não cria outro mestre em paralelo. Tap de gravação passa a incluir essa saída automaticamente e deve ser testado.
- Prévia usa o mesmo transporte com contexto/saída privados do Studio. Não chama `abrirSaidaDeSessao`, não registra execução ativa, não emite prontidão/tocando/mix nem responde a comandos da sessão.
- Uma composição adaptativa ativa por sessão na V1, além dos SFX/ambientes convencionais permitidos. Runtime expõe `preparar`, `iniciar`, `pedirEstado`, `pausar`, `retomar`, `encerrar`, `parar`, `estado` e `descartar`. Nenhum método finge `HTMLAudioElement`. Descartar não fecha o contexto compartilhado.
- Cada execução tem token, revisão congelada, fontes pinadas e disposers. Preparo é cancelável; conclusão tardia não troca cena. Pré-carregar canais admitidos e agendar todos no mesmo relógio; canais com ganho zero continuam em fase. Ganho linear é padrão para sinais correlacionados, potência constante exige escolha explícita para materiais distintos.
- Capturar estado/mix atual não deve salvar canais internos como faixas soltas e depois duplicar áudio ao reativar cena. `Save Current Mix` registra referência do pacote+revisão ou reserva compatível; controles e exportação distinguem composição de faixa convencional.

### Recursos, prontidão e compatibilidade remota

- Reusar cálculo de PCM e guardas ST03, sem presumir que 8 elementos equivalem a 8 canais seguros. Cache de sessão conta buffers de entrada, conversão, cópias e execução anterior; limite inicial conservador vem da política injetada do Studio até MA09 medir um perfil próprio. Não habilitar streaming longo ou decode parcial por fatiar MP3.
- Validar manifesto, hashes, duração, canais, taxa, loop, grade e reserva antes de ativar. Estados de preparo: não carregado/carregando/completo/reserva/indisponível. Erro num canal permite reserva validada com escolha visível, nunca mistura pacote parcial. Troca de cena só para a anterior após o novo caminho estar pronto.
- Handlers síncronos atuais continuam síncronos: iniciar preparo em segundo plano e informar faltante/enfileirado conforme contrato existente, sem retornar Promise como resultado de `pedidoDeCena`. Pedido durante preparo retorna indisponibilidade temporária e exige novo pedido/ação explícita; conclusão não inicia som por conta própria. MA12 define a contagem pública sem inventar um evento novo em `vendor/`.
- **Política inicial para ouvintes remotos:** sessão com protocolo legado usa a reserva estéreo como reprodução convencional para todos; controles de intensidade ficam indisponíveis nesse modo. Não tocar stems localmente e reserva remotamente como se fossem a mesma execução. Registrar limitação antes de iniciar e exigir escolha de modo local adaptativo ou compatível.
- Se um ouvinte for ligado durante modo local adaptativo, não confirmar transmissão como funcional. Mostrar necessidade de migrar para reserva e pedir confirmação para interromper a composição; só após parar suas fontes e iniciar a reserva pelo player habilitar a transmissão. Se o chamador legado não conseguir exibir a recusa/estado, manter modo compatível como requisito para aquela integração. Não afetar SFX independentes.
- MA14a prova essa política **antes de MA12**. Transmissão adaptativa real requer extensão de contrato na fonte do Atlas, executor remoto e testes legados em ficha posterior própria. MA14c pesquisa essa evolução, sem condicionar a entrega local à implementação do protocolo novo.
- **Ensaio remoto (roteiro manual):** (1) com a mesa online aberta e um jogador ouvindo, ativar a cena adaptativa pela Mesa e pelo Jukebox: toca a reserva, com o aviso, e o jogador ouve o mesmo áudio; (2) sem ouvintes, ativar no modo completo e então ligar um jogador: o cartão pede a migração e nada troca sozinho; até migrar, o mix do mestre não traz a cena (`cena: null`) e o jogador não ouve a composição; (3) migrar: o pacote para antes de a reserva começar, sem os dois juntos; (4) desligar o jogador: a reserva continua e o cartão só oferece voltar ao completo; (5) pedir a cena pelo Atlas com o pacote ainda preparando: toca a reserva; pela Mesa: recusa com o motivo; (6) SFX disparados no meio seguem saindo para a sala. O cliente remoto não muda: a reserva é uma faixa comum do `jukebox.mix`, e a ponte do mestre já tira `cena` antes de mandar à sala.

## Cena de referência e ensaio avançado

“Casa vazia”: oito compassos a 120 BPM de semínima em 4/4, ciclo de 16 s/768.000 quadros a 48 kHz. Valores ilustrativos em dB relativos ao preparo das camadas; “—” significa silêncio.

| Estado | Ambiente | Caixa de música | Cordas | Bateria |
| --- | ---: | ---: | ---: | ---: |
| Exploração | 0 | −3 | — | — |
| Tensão | −3 | −6 | −3 | — |
| Combate | −6 | — | 0 | −3 |
| Desfecho | −3 | −3 | — | — |

Pedir tensão aos 5,3 s escolhe 6 s se a antecedência permitir. Pedir perto demais da borda mostra a próxima fronteira válida. Desfecho é saída opcional, não duração máxima de exploração.

No modo avançado, “A caixa de música” escolhe tensão só com caixa nos ciclos 1–2 e caixa+cordas no ciclo 3 em diante. As duas variações estão prontas e alinhadas; a decisão usa fotografia do contador no instante do pedido, não na execução tardia do canvas.

```mermaid
flowchart TD
    A([Pedir tensão]) --> B{Ciclo atual é 3 ou posterior?}
    B -->|Não| C[Escolher caixa de música]
    B -->|Sim| D[Escolher caixa de música e cordas]
    C --> E[Agendar próximo compasso]
    D --> E
    E --> F[Fade de dois tempos]
    F --> G([Concluir intenção])
```

O grafo termina ao produzir intenção; loop pertence ao transporte. Não desenhar ciclo livre para sustentar a música.

## Ordem de execução e portões

| Entrega | Ordem técnica | Evidência |
| --- | --- | --- |
| Autoria simples | MA01a–b → MA02a–b → MA03 → MA04a–b | Matriz e regras salvas/reabertas sem comando à sessão. |
| Tempo e recursos | MA05a–b → MA09a–b → MA06a–b → MA07 → MA08a–b | Impulsos alinhados, cancelamento e preflight sob orçamento. |
| Sessão convencional/adaptativa | MA10a–b → MA14a → MA11a–b → MA12a–b | Reinício offline, controles globais e reserva remota compatível comprovados. |
| Fluxo simples | MA20a → MA20b → MA21 → MA22 → MA23 (depois da ST15a–ST18a do Studio) | Criar, ensaiar e publicar uma composição pelo assistente, sem abrir a matriz. |
| Estrutura e homologação | MA13a–b → MA14b–c → MA15a–b | Introdução/saída, grade variável e limites reais registrados. |
| Canvas opcional | MA16a–b → MA17a–b → MA18a–b → MA19a–b | Simulação e execução compilada equivalentes, sem editor no player. |

MA16 pode começar após MA04 e FG13, sem exigir motor completo. MA17 depende de FG14; MA18 usa FG11–12; MA19 espera FG15 e runtime homologado. Não criar ciclo de dependências exigindo MA19 para concluir FG15: fornecer fixtures candidatas de publicação para ensaio do adaptador, e só liberar a publicação final depois da homologação comum.

Título indica objetivo; `Ler`, quando omitido, inclui contratos acima e módulos/testes de `Arquivos`, mais consumidores imediatos. Escopo padrão exclui outros marcos, modelos/síntese, servidor obrigatório e alterações no core. Dividir ficha grande antes de editar, alvo aproximado 400 linhas/6 arquivos; exceções de integração são registradas. Código exige `npm run typecheck`, `npm test` e validação específica. Mensagens de commit são propostas por entrega.

## Fase 1 — Autoria no Studio

### MA01 — Documento adaptativo

- [x] **MA01a — Modelo e validação pura.**
  - **Depende de:** ST02. **Ler:** contratos de projeto ST02 e grupo IN03.
  - **Arquivos:** criar `adaptativa/documento.mjs`, `validacao.mjs`, `tests/adaptativa-documento.test.mjs`; incluir `adaptativa/` no typecheck.
  - **Como:** extensão e manifesto runtime separados; IDs, referências, intervalos, matriz, exclusividade e grade explícitos. Permitir rascunho incompleto com erros localizados; bloquear publicação inválida. Reserva convencional não legitima manifesto adaptativo corrompido.
  - **Testes/pronto quando:** formato futuro protegido, cena antiga sem extensão, estado inicial ausente, NaN/BPM inválido e destinos inexistentes tratados sem correção silenciosa. **Commit:** `(feature) define versioned adaptive music documents`.
  - **Nota (14/12/2026):** `adaptativa/documento.mjs` (constantes, tipos, envelope, `validarManifestoRuntime`) e `adaptativa/validacao.mjs` (`validarComposicao` → `{ estruturais, publicacao }`, `podePublicar`, `lerExtensaoAdaptativa` com ausente/invalida/futura/valida); fixture `tests/fixtures/adaptativa-casa-vazia.mjs`; 22 testes em `tests/adaptativa-documento.test.mjs`. Campos `grid`, `initialStateId`, `groupId` e `icon` são obrigatórios no rascunho (com `null`); duração da transição é `durationFrames` xor `durationPulses`; marcador com `markerFallback` `cycle`/`error`; manifesto runtime cobre `[originFrame, originFrame + lengthFrames)`. `npm run typecheck`: 0 erros; `npm test`: 730/730.
- [x] **MA01b — Comandos e persistência da extensão.**
  - **Depende de:** MA01a, ST04 e ST06. **Arquivos:** documento e comandos/editor do Studio; testes da extensão.
  - **Como:** comandos reversíveis criam/renomeiam/removem estados e referências; remoção mostra dependências antes de confirmar. Salvar pela revisão ST04; view state, ensaio e contador ficam fora da definição.
  - **Pronto quando:** editar/desfazer/reabrir mantém IDs, matriz e extensão desconhecida sem perder dados. **Commit:** `(feature) persist reversible adaptive composition edits`.
  - **Nota (14/12/2026):** comando `extensao-adaptativa { envelope }` em `studio/adaptativa/comando.mjs`, integrado a `studio/comandos.mjs` (inversa/direta por diferença, como instrumentos); `aplicarComando` recusa qualquer comando que crie problema estrutural novo na composição (ex.: remover fonte usada por camada), sem bloquear documentos já inválidos que não pioram; versão futura é somente leitura. Operações puras em `studio/adaptativa/edicao.mjs` (estados, camadas, ganhos, estado inicial, `dependenciasDe` e remoção com `{ confirmado: true }` num único comando). `revision` não muda nas edições (fica para a publicação, MA10). Salvar/reabrir conserva a extensão e extensões desconhecidas sem mudança de código. 7 testes em `tests/adaptativa-edicao.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 737/737.

### MA02 — Camadas prontas

- [x] **MA02a — Validação de grupo e mídia.**
  - **Depende de:** MA01, IN03 e ST11. **Arquivos:** criar `adaptativa/preparo.js`; validação e `tests/adaptativa-camadas.test.mjs`.
  - **Como:** importar stems ou versões completas, validar origem/taxa/quadros e exclusividade; registrar pico e intervalo de loop. Converter no Studio e verificar depois de decodificar. Não corrigir deriva esticando ou normalizando camadas em segredo.
  - **Pronto quando:** fixture soma como referência; versão atrasada ou mixagens exclusivas sobrepostas são bloqueadas até correção. **Commit:** `(feature) validate synchronized adaptive music layers`.
  - **Nota (14/12/2026):** camada ganha `analysis { sourceHash, sampleRate, frames, channels, peak }` medida depois da decodificação (`adaptativa/preparo.js:analisarCamada`, decodificador injetado, sem reamostrar); trocar a fonte remove a análise. `adaptativa/camadas.mjs`: `verificarAlinhamento` (grupo IN03 com offsets relativos à origem e `acceptance`; sem grupo, offsets iguais e cobertura do loop), `medirCanais`, `verificarSomaReferencia`. Publicação bloqueada por `CAMADA_NAO_ANALISADA`, `ANALISE_DESATUALIZADA`, `TAXA_DIVERGENTE`, `CAMADA_DESALINHADA`, `GRUPO_NAO_ACEITO`, `FONTE_FORA_DO_GRUPO`; `COMPRIMENTOS_DIVERGENTES` é só aviso. 16 testes em `tests/adaptativa-camadas.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 753/753.
- [ ] **MA02b — Ligação com timeline e instrumentos.**
  - **Depende de:** MA02a e ST08; IN14 somente para camada sintetizada. **Arquivos:** criar `studio/adaptativa/camadas.js`; biblioteca/timeline.
  - **Como:** localizar camada na timeline, substituir fonte por revisão pronta e invalidar só manifesto dependente. Pré-renderizar efeitos/instrumentos antes da publicação; importação manual funciona sem banco/modelo. Mostrar fonte indisponível, sem inventar estado tocável.
  - **Pronto quando:** três estados podem ser preparados só com canais próprios; trocar timbre não destrói versão anterior. **Commit:** `(feature) prepare adaptive layers from studio renders`.
  - **Nota (14/12/2026):** painel "Música adaptativa" na lateral da timeline (`studio/adaptativa/painel.js`, opção `painelAdaptativa` em `studio/timeline.js`, ligação mínima em `studio/editor.js`) com a seção de camadas (`studio/adaptativa/camadas.js`): criar composição, adicionar camada por fonte, renomear, trocar fonte (a anterior continua no projeto), modo aditivo/exclusivo, analisar com o decodificador do Studio, localizar clipes da fonte na timeline e remover com confirmação das dependências; status sem fonte/indisponível/não analisada/desatualizada. 5 testes com DOM falso em `tests/adaptativa-painel.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 758/758. Caixa aberta: sem verificação no navegador nem no WebKitGTK.

### MA03 — Matriz de estados

- [ ] **MA03 — Editar e ouvir a matriz.**
  - **Depende de:** MA02 e ST07–08. **Arquivos:** criar `studio/adaptativa/matriz.js`; comandos/documento e testes da matriz.
  - **Como:** duplicar, nomear, ordenar e escolher ícone; ganhos numéricos em dB, silêncio explícito e exclusividade validada. Prévia usa saída privada; alternância inicial pode parar/reiniciar ensaio até MA06–08 fornecer transições. Rotular essa limitação, sem emular sincronismo por timers de UI.
  - **Testes/pronto quando:** montar referência por teclado/mouse, salvar/desfazer/reabrir e ouvir sem emitir mix/pedido à Mesa. **Commit:** `(feature) add adaptive state matrix authoring`.
  - **Nota (14/12/2026):** seção "Estados" (`studio/adaptativa/matriz.js`): grade estados × camadas em dB com silêncio explícito (chave ausente), recusa acima de +12 dB sem clamp, Enter/Esc, ordenar, duplicar, ícone, estado inicial, remoção com dependências e problemas de publicação por linha; conversões puras em `studio/adaptativa/matriz-formato.mjs`. Ensaio privado mínimo em `studio/adaptativa/ensaio.js` (uma fonte por camada no mesmo `start`, laço `loopStart/loopEnd` do loop da composição, solo só no painel; trocar de estado para e reinicia, limitação rotulada até MA06–08). Só usa a escuta privada do Studio. 5 testes em `tests/adaptativa-matriz.test.mjs` (cena "Casa vazia" montada por interações no DOM falso); `npm run typecheck`: 0 erros; `npm test`: 763/763. Caixa aberta: sem escuta real no navegador; loop/grade ainda sem UI (MA04b).

### MA04 — Transições simples

- [x] **MA04a — Regras e resolução padrão.**
  - **Depende de:** MA03. **Arquivos:** documento/validação; criar `adaptativa/transicoes.mjs`, `tests/adaptativa-transicoes.test.mjs`.
  - **Como:** uma exceção por par, senão regra padrão; IDs e prioridades estáveis. Duração explicitamente em segundos convertidos a quadros ou pulsos da grade. Sem grade, só agora/marcador válido; sem marcador futuro usar fallback declarado ou erro. Rascunho inválido pode salvar, não publicar.
  - **Pronto quando:** cada par tem saída alcançável; conflitos, marcador removido e fronteira indefinida localizados. **Commit:** `(feature) define deterministic adaptive transition rules`.
  - **Nota (14/12/2026):** `adaptativa/transicoes.mjs`: `resolverTransicao` por especificidade (par exato > origem > destino > padrão) e depois prioridade; empate é `CONFLITO_REGRAS`, que só ocorre com duplicata exata de (from, to, priority) e por isso é estrutural. `resumoPares`, `duracaoEmQuadros` (pulsos convertidos do total, sem deriva), `segundosParaDuracaoQuadros` e `compilarTransicoes` (durações em quadros, para MA10). Publicação exige regra para todo par ordenado (`PAR_SEM_REGRA`); `from === to` é estrutural. 9 testes em `tests/adaptativa-transicoes.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 772/772.
- [ ] **MA04b — Editor de regras e prévia das escolhas.**
  - **Depende de:** MA04a. **Arquivos:** criar `studio/adaptativa/transicoes.js`; comandos e testes de conversão de formulário.
  - **Como:** formulário por par, duração/curva, origem/destino e regra efetiva. Exibir intenção musical sem som antes do scheduler; contagem real só depois de MA05–08. Abrir/cancelar não muda a publicação.
  - **Pronto quando:** percorrer ida/volta de todos os pares, ajustar e desfazer, com indicação de padrão/exceção. **Commit:** `(feature) edit simple adaptive music transitions`.
  - **Nota (14/12/2026):** seções "Tempo e loop" (`studio/adaptativa/composicao.js`: loop em segundos com quadros exibidos, seleção da régua ou camada mais curta; grade com unidade de pulso explícita; desligar a grade lista as regras que ficam impublicáveis sem apagá-las; marcadores com remoção bloqueada enquanto usados) e "Transições" (`studio/adaptativa/transicoes.js`: regra padrão, exceções, formulário que só emite comando ao confirmar, erros por campo sem correção silenciosa, tabela de regra efetiva por par com Padrão/Exceção). Conversões puras em `studio/adaptativa/formularios.mjs`; helpers de DOM em `studio/adaptativa/ui.js`; operações de loop/grade/marcadores/transições em `edicao.mjs`. 6 testes em `tests/adaptativa-transicoes-ui.test.mjs` (12 pares da Casa vazia); `npm run typecheck`: 0 erros; `npm test`: 778/778. Caixa aberta: sem verificação no navegador.

## Fase 2 — Tempo, memória e transporte

### MA05 — Relógio musical

- [x] **MA05a — Grade e posição absoluta.**
  - **Depende de:** MA04. **Arquivos:** criar `adaptativa/tempo.mjs`, `tests/adaptativa-tempo.test.mjs`.
  - **Como:** converter quadro↔pulso/compasso/ciclo com origem e unidade explícitas; loop usa índice absoluto sem acumular arredondamento. Separar anacruse, posição local e contador. Retorno de posição traz unidade, não número ambíguo de “tempo”.
  - **Testes/pronto quando:** 4/4, 3/4, 6/8 com pulso de colcheia, BPM fracionário, silêncio inicial e 100 ciclos conservam posição esperada. **Commit:** `(feature) compute adaptive musical position from absolute frames`.
  - **Nota (14/12/2026):** `adaptativa/tempo.mjs`: `criarRelogio({ grid, loop }, sampleRate)`, `materialDaExecucao`/`execucaoDoMaterial` (execução toca `[0, loop.end)` e repete `[loop.start, loop.end)`; ciclo começa em 1 e o fim do loop é exclusivo), `quadroDoPulso`/`quadroDoCompasso` calculados do índice absoluto (`firstBeatFrame + round(i · taxa · 60 / bpm)`, índice negativo na anacruse) e `posicaoMusical` com unidades explícitas (quadros de execução e do material, ciclo, segundos, pulso, compasso, anacruse). 8 testes em `tests/adaptativa-tempo.test.mjs` (4/4, 3/4, 6/8 com pulso de colcheia, 3/8 fracionário, 97,3 BPM, anacruse, introdução, 100 ciclos e ida-e-volta exata até 2^40); `npm run typecheck`: 0 erros; `npm test`: 786/786.
- [x] **MA05b — Fronteiras e antecedência.**
  - **Depende de:** MA05a. **Arquivos:** tempo/transições; `tests/adaptativa-fronteiras.test.mjs`.
  - **Como:** retornar fronteira válida e motivo de adiamento a partir de pedido/relógio/antecedência. Começar com 100 ms centralizados, medidos em MA15; não é promessa de latência. Marcador no loop pode aparecer no ciclo seguinte; fim do ciclo tem semântica exclusiva.
  - **Testes/pronto quando:** 5,3→6 s; pedido em 15,9 s com margem estritamente suficiente; igualdade na borda, atraso de agendador e marcador sem próxima visita. **Commit:** `(feature) select schedulable adaptive transition boundaries`.
  - **Nota (14/12/2026):** `adaptativa/fronteiras.mjs`: `ANTECEDENCIA_PADRAO_SEGUNDOS = 0.1`, `antecedenciaEmQuadros`, `escolherFronteira` (primeira fronteira ≥ quadro atual + antecedência, igualdade válida; motivos `atraso-agendador`, `antecedencia-insuficiente`, `fallback-ciclo`, `marcador-proximo-ciclo`, `proxima`, `imediata-possivel`; cálculo fechado em no máximo dois ciclos) e `fronteiraDaTransicao`. A volta do loop só é fronteira de tempo/compasso se `loop.startFrame` cair na grade; marcador sem próxima visita usa `markerFallback` `cycle` ou falha com `SEM_PROXIMA_VISITA`. `primeiroDaGradeDesde` em `tempo.mjs`. 14 testes em `tests/adaptativa-fronteiras.test.mjs` (5,3 → 6 s; 15,9 s → 16 s na igualdade e 18 s com um quadro a mais; atraso do agendador; marcador no ciclo seguinte e na introdução); `npm run typecheck`: 0 erros; `npm test`: 800/800.

### MA09 — Limites de recursos

- [x] **MA09a — Orçamento e preflight.**
  - **Depende de:** MA05 e MA02, ST03. **Arquivos:** criar `adaptativa/recursos.mjs`; preparo e `tests/adaptativa-recursos.test.mjs`.
  - **Como:** estimar canais PCM, conversões/cópias, cache pinado e sobreposição de troca. Reusar política ST03 inicialmente, sem elevar tetos por duração comprimida pequena. Declarar impossibilidade de garantir ausência de OOM; recusas devem ocorrer antes de alocar o que excede estimativa.
  - **Testes/pronto quando:** mono/estéreo, taxa diferente, metadados desconhecidos e cena anterior ativa entram na conta; decisão completa/reserva/erro é determinística. **Commit:** `(feature) preflight adaptive music memory and media requirements`.
  - **Nota (14/12/2026):** `adaptativa/recursos.mjs`: `politicaInicialAdaptativa()` (tetos ST03 de `studio/recursos.mjs`: 128 MiB de trabalho, 15 MiB comprimido por decode), `chaveCache` e `estimarPreparoAdaptativo` determinístico (canais ordenados por `layerId`). Total = PCM residente na taxa do contexto + cópias em `AudioBuffer` + maior transitório de um decode (comprimido + PCM original + convertido quando a taxa difere; canal já pinado não decodifica) + execução anterior ativa. Metadados desconhecidos bloqueiam o caminho completo; decisão `completo` → `reserva` → `erro`, sempre com aviso de que a estimativa não garante ausência de OOM. Casa vazia: 49,152 MB sem decode pendente. 10 testes em `tests/adaptativa-recursos.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 810/810.
- [x] **MA09b — Carregamento cancelável e reserva.**
  - **Depende de:** MA09a. **Arquivos:** preparo; criar `tests/adaptativa-preparo.test.mjs`.
  - **Como:** fila de decode, cache por hash/taxa, pin por execução e token por tentativa. Falha não expulsa fonte ativa; liberar só recursos próprios. Se não houver memória para preparar nova cena com anterior ativa, oferecer reserva ou parada confirmada antes de novo preparo, sem parar automaticamente.
  - **Pronto quando:** cancelar/trocar pedido durante decode não inicia cena antiga depois; fonte corrompida oferece somente reserva validada. **Commit:** `(feature) prepare adaptive packages without interrupting active audio`.
  - **Nota (14/12/2026):** `criarPreparador({ decodificar, politica, estimar })` em `adaptativa/preparo.js`: preflight antes de alocar; sem memória por causa da execução anterior devolve ofertas (`reserva`, `parar-anterior`) sem parar nada; reserva exige `escolha: 'reserva'` explícita; token por tentativa e dono (nova tentativa ou `signal` cancela a anterior, conclusão tardia não entrega nem entra no cache); fila serial de decode; cache por `hash@taxa` com pins por tentativa (removido no último pin); PCM verificado depois do decode (taxa, canais, quadros, amostras finitas); falha num canal falha a tentativa inteira, oferece só reserva válida e não expulsa entradas pinadas por outros donos. 13 testes em `tests/adaptativa-preparo.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 823/823.

### MA06 — Execução sincronizada

- [x] **MA06a — Saídas e propriedade do áudio.**
  - **Depende de:** MA09 e ST07. **Ler:** `mixing/audio-context.js`, `motor.js`, `player.js:getMixSources` e tap de gravação.
  - **Arquivos:** criar `adaptativa/grafo.js`, adaptar API de barramento em `mixing/audio-context.js`, `tests/adaptativa-saida.test.mjs`; adaptar ensaio privado.
  - **Como:** implementar contrato de saída definido acima e conectar ganho da composição ao mestre compartilhado; manter prévia em contexto privado injetado. Sem fechar contexto do player, criar `HTMLAudioElement` falso ou duplicar barramento mestre. Separar extração da API de sua integração se exceder a ficha.
  - **Testes/pronto quando:** mestre/duck e tap incluem composição de sessão, prévia fica ausente; descarte não afeta SFX ou faixas antigas. Captura real é obrigatória. **Commit:** `(feature) route adaptive session audio through the shared master bus`.
  - **Nota (14/12/2026):** `abrirSaidaDeSessao()` em `mixing/audio-context.js` devolve o contexto compartilhado e o `mainGainNode` (sem mestre paralelo; o tap de gravação já o captura); `adaptativa/grafo.js` (`criarGrafoComposicao`): fonte → ganho da camada → ganho da composição → destino injetado, com `descartar()` que só solta os próprios nós. O ensaio do Studio usa o mesmo grafo com o destino privado. 5 testes em `tests/adaptativa-saida.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 828/828.
  - **Nota (14/12/2026, captura):** `scripts/validar-adaptativa.mjs` e `scripts/validar-adaptativa-webkitgtk.py` gravam o tap do player com áudio ao vivo: a sessão aparece na gravação (tons de 440 e 660 Hz a -20 dB, trocando com o estado), o mestre em 0 a silencia, parar a silencia sem fechar o contexto e o ensaio privado não aparece. Igual no Chromium 145, Firefox 146 e WebKitGTK 2.54.3. O botão Abafar (`mixing/fades.js`) anima esse mesmo mestre por `setMasterVolume`, então vale para a composição; o clique no botão com a sessão tocando fica para a MA11.
- [x] **MA06b — Fontes, loop e reconstrução.**
  - **Depende de:** MA06a e MA05. **Arquivos:** criar `adaptativa/transporte.js`, `tests/adaptativa-transporte.test.mjs`.
  - **Como:** mesmo contexto/start para todas as fontes, offsets em quadros convertidos só na borda Web Audio. Agendar janela de antecipação por relógio; manter canais silenciosos em fase. Recriar fontes ao retomar/buscar, invalidando tokens antigos; em atraso irrecuperável pausar com erro, sem reiniciar música escondido.
  - **Testes/pronto quando:** render de impulsos de teste prova alinhamento de 100 ciclos dentro de um quadro; saída real em segundo plano e suspensão é validada em MA15. **Commit:** `(feature) schedule phase-aligned adaptive layers and loops`.
  - **Nota (14/12/2026):** `criarTransporteAdaptativo` em `adaptativa/transporte.js`: mesmo `start` para todas as fontes, alinhado ao quadro do dispositivo, posição derivada de `currentTime` e conversão para segundos só na borda. **Desvio:** o laço é o nativo da fonte (`loopStart`/`loopEnd`), então não há janela de antecipação por ciclo e a aba em segundo plano não atrasa a música. Pausa, busca e retomada recriam as fontes (rampa de 8 ms contra clique) e trocam a geração; contexto suspenso pausa na posição; início atrasado além da antecedência pausa com `JANELA_PERDIDA`; canal que não cobre o loop é recusado sem tocar parcial. 10 testes em `tests/adaptativa-transporte.test.mjs` e render real de 100 ciclos de impulsos (`node scripts/validar-adaptativa.mjs chromium firefox` e `python3 scripts/validar-adaptativa-webkitgtk.py`): desvio 0 quadro a 48 kHz e até 0,25 quadro em contexto de 44,1 kHz, no Chromium 145, Firefox 146 e WebKitGTK 2.54.3.
  - **Nota (14/12/2026, correção):** repetindo o render no WebKitGTK, 19 de 150 execuções separaram uma camada das outras em 128 quadros até o fim: lá cada fonte pode perder um bloco isoladamente. O transporte passou a juntar todas as camadas num `AudioBuffer` multicanal tocado por **uma fonte só**, com divisor de canais (até 32 canais, taxas iguais; o resto é recusado com erro). Em 300 renders nenhuma camada se separou; em 15 deles a música inteira deslizou de 128 a 1.280 quadros em relação ao relógio das transições, no render offline acelerado. O desvio em tempo real fica para a sessão longa da MA15. 11 testes no transporte.

### MA07 — Curvas de transição

- [x] **MA07 — Aplicar ganhos contínuos.**
  - **Depende de:** MA06. **Arquivos:** criar `adaptativa/curvas.mjs`; grafo e `tests/adaptativa-curvas.test.mjs`.
  - **Como:** função pura de ganho efetivo por camada em qualquer instante; scheduler usa a mesma curva. Cancelar eventos futuros e ancorar valor calculado antes de substituir envelope. Linear padrão para correlacionados; potência constante explícita para distintos, com pico potencial mostrado. Uma camada compartilhada não ganha fonte duplicada durante fade.
  - **Testes/pronto quando:** ganho final igual à matriz, interrupção no meio contínua, cruzamento do loop e nota sustentada sem salto técnico; clipping da soma detectado. **Commit:** `(feature) apply continuous adaptive layer transition envelopes`.
  - **Nota (14/12/2026):** `adaptativa/curvas.mjs`: a execução tem uma linha de envelopes em quadros; `ganhoEfetivo` responde em qualquer instante e `verticesDesde` dá as rampas que o transporte agenda (`aplicarLinha`), então cálculo e som são a mesma polilinha. Potência constante por `hypot(de·cos, para·sen)` em 64 segmentos, sem subir camada que não muda. Interromper um fade ancora no valor calculado antes de cancelar o futuro. `picoPotencial` dá o limite superior da soma e aparece por par no painel do Studio, com aviso acima de 0 dBFS. 8 testes em `tests/adaptativa-curvas.test.mjs` e 1 na UI; render real com fade interrompido na volta do loop, inclusive com troca durante o render: erro máximo de 7,5e-7 contra a função pura no Chromium 145 e no WebKitGTK 2.54.3 (o Firefox 146 não tem `OfflineAudioContext.suspend`, só o caso agendado antes). `npm run typecheck`: 0 erros; `npm test`: 847/847.

### MA08 — Pedidos e cancelamento

- [x] **MA08a — Máquina de estados pura.**
  - **Depende de:** MA07. **Arquivos:** criar `adaptativa/pedidos.mjs`, `tests/adaptativa-pedidos.test.mjs`.
  - **Como:** estados preparado/tocando/pausado/transicionando/encerrando/parado, mais destino pendente; aplicar prioridades definidas. Cada redução produz intenções de agendamento/cancelamento e novo estado, sem tocar áudio. Distinguir estado estável de mistura intermediária para retorno durante fade.
  - **Testes/pronto quando:** tensão→combate→exploração antes da mesma borda mantém só última intenção; duplicata é idempotente; parada vence saída e automação. **Commit:** `(feature) arbitrate adaptive music requests deterministically`.
  - **Nota (14/12/2026):** `adaptativa/pedidos.mjs`: `congelarComposicao` (cópia imutável) e `reduzir(composicao, estado, evento)` puro, com fases `preparado/tocando/transicionando/pausado/encerrando/parado` e intenções `iniciar/reprogramar/pausar/retomar/parar`. Prioridade parada > saída > manual > regra; duas regras com destinos diferentes no mesmo instante são `CONFLITO_AUTOMATICO` em qualquer ordem. Um pedido é trocável até faltar a antecedência para a fronteira; depois está confirmado e só pode ser sucedido. Fade interrompido resolve a regra a partir do destino em curso e marca `de: null` (mistura). Encerrar passa pelo estado de saída, se houver, e faz fade de 2 s na próxima volta do loop, até a MA13 trazer seções. 12 testes em `tests/adaptativa-pedidos.test.mjs`; `npm run typecheck`: 0 erros; `npm test`: 860/860.
- [x] **MA08b — Ligar estado e scheduler.**
  - **Depende de:** MA08a. **Arquivos:** transporte/pedidos; criar `adaptativa/sessao.js` e testes de execução.
  - **Como:** aplicar intenções com token/revisão e snapshot dos ganhos; pausa remove eventos e retoma com posição congelada. Parada invalida qualquer pedido futuro antes de soltar nós; descarte repetido é seguro. Edição do projeto não muda a execução congelada.
  - **Pronto quando:** parar no fade e trocar projeto não ressuscitam fontes; ensaio e sessão usam mesma lógica com donos distintos. **Commit:** `(feature) bind adaptive request state to cancellable audio scheduling`.
  - **Nota (14/12/2026):** `adaptativa/sessao.js`: `criarExecucaoAdaptativa` aplica as intenções da máquina ao transporte (atraso irrecuperável ou contexto suspenso pausam com mensagem) e `criarSessaoAdaptativa` acrescenta preparo com token, revisão congelada, uma composição ativa e troca que só solta a anterior depois que a nova está agendada; parar invalida também um início que ainda espera o navegador liberar o áudio. O ensaio do Studio usa a mesma execução com o destino privado: "Ouvir" com a música tocando pede a transição, com trocar agora, cancelar, pausar, encerrar e contagem até a fronteira; só esse bloco é refeito, sem tirar o foco da edição. A posse global (comandos do player e cenas) continua na MA11. 11 testes em `tests/adaptativa-sessao.test.mjs` e o do ensaio em `tests/adaptativa-matriz.test.mjs`; painel conferido no Chromium 145 com áudio real. `npm run typecheck`: 0 erros; `npm test`: 871/871.

## Fase 3 — Publicação e integração de sessão

### MA10 — Pacote independente

- [x] **MA10a — Compilar e validar manifesto.**
  - **Depende de:** MA08 e ST12–13. **Arquivos:** criar `adaptativa/pacote.js`; documento/validação e `tests/adaptativa-pacote.test.mjs`.
  - **Como:** congelar composição/revisão, extrair só runtime e áudio pronto, verificar taxa/quadros/hashes após decode admitido. Reserva estéreo explicitamente escolhida é obrigatória. Não considerar hash de arquivo prova suficiente de alinhamento.
  - **Pronto quando:** pacote sem modelos abre em validador independente; falta de canal, reserva, ID ou versão tem erro localizável. **Commit:** `(feature) compile self-contained adaptive playback packages`.
  - **Nota (14/12/2026):** `adaptativa/pacote.js`: `compilarPacote({ projeto, reserva: { stateId }, obterPcm, aoArquivo, signal })` lê a revisão já validada (`podePublicar`), compila as transições para quadros e gera um WAV PCM 16-bit por camada e a reserva estéreo, entregando cada arquivo a `aoArquivo` assim que fica pronto (quem grava não guarda todos na memória). Todo canal cobre `[0, loop.endFrame)` com o deslocamento da camada já embutido (`originFrame` 0, mesmo comprimento); o que passa do fim do loop fica fora. Camada com pico acima de 1 é dividida pelo pico e o fator vai para `gain`, para o WAV não cortar. A reserva é a soma, em float, do loop `[startFrame, endFrame)` no estado escolhido (mono vai aos dois lados), e o estado é obrigatório (`RESERVA_AUSENTE`). Arquivos nomeados pelo conteúdo (`adaptativa-<hash>.wav`). O manifesto V1 ganhou `grid`, `markers`, `channels[].name`/`gain` e `fallback.stateId`/`frames`/`channelCount`, todos validados em `validarManifestoRuntime` (fronteira de grade sem grade e marcador inexistente também). `verificarPacote({ manifesto, obterArquivo })` confere um pacote sem o projeto: manifesto, reserva, presença, hash e cabeçalho de cada arquivo (canais, quadros e taxa conferidos à parte do hash). `pedidoDeSessao(manifesto)` monta o pedido de `criarSessaoAdaptativa.preparar`. `tests/adaptativa-pacote.test.mjs` (7 testes, com fixture de PCM real em `tests/fixtures/adaptativa-pacote.mjs`), incluindo um pacote que prepara e toca uma sessão sozinho. `npm run typecheck`: 0 erros; `npm test`: 878/878.
- [x] **MA10b — Persistir e transportar.**
  - **Depende de:** MA10a. **Arquivos:** pacote/publicação ST12, formato de preset ST13 e testes de persistência.
  - **Como:** guardar manifesto e blobs duráveis antes de referência de cena, integração pendente idempotente como ST12. Exportação de preset inclui canais e reserva por nome explícito/hash; leitor legado só precisa da reserva convencional. Não apagar arquivo compartilhado nem substituir execução ativa por edição.
  - **Testes/pronto quando:** outro perfil com inventário completo, disco/quota e interrupção entre mídia/manifesto mantêm publicação anterior válida. **Commit:** `(feature) persist portable adaptive publications and stereo fallback`.
  - **Nota (14/12/2026):** A publicação da composição (`adaptativa/publicacao.js`, `publicarComposicao`) compila o pacote, grava cada canal pelo hash (`gravarArquivoAdaptativo`, registro `arquivo-adaptativo:<hash>` imutável e compartilhado, nunca apagado), só então cria a versão (o WAV da versão é a reserva estéreo e o manifesto ganha `adaptativa`, aceito só com destino `cena` e reserva igual ao WAV) e por fim registra e integra a cena como no ST12. A versão é recusada se algum canal não está gravado, então quota ou interrupção no meio deixam a versão anterior intacta. A cena guarda `adaptativa { publicacaoId, versao, compositionId, revision, modo }`, toca a reserva em loop para quem não conhece a extensão e preserva o modo escolhido ao receber nova versão. No preset, o item da reserva leva `midia.adaptativa = { versao: 1, publicacao }` e os canais vão como arquivos `adaptativa-<hash>.wav`, gravados uma vez, compartilhados entre itens e nunca removidos pela limpeza; o leitor legado só vê a reserva. Ao abrir o preset em outro perfil, `importarVersao` traz a mesma versão (mesmo ID e número; outro áudio com o mesmo número é `CONFLITO_VERSAO`) e a cena é refeita em segundo plano; sem algum canal, a reserva continua tocando como faixa comum. `tests/adaptativa-publicacao.test.mjs` (7 testes). A tela de publicar a composição no Studio entra com a MA12. `npm run typecheck`: 0 erros; `npm test`: 885/885.

### MA14 — Compatibilidade antecipada e evoluções

- [x] **MA14a — Provar política remota antes de liberar sessão.**
  - **Depende de:** MA10. **Ler:** `mesa.js:pedidoDeOuvir/montarMixAtual`, `mix.mjs`, executor remoto em Mesa e formato de `jukebox.mix` na fonte do Atlas, sem ler cópia compilada.
  - **Arquivos:** criar `adaptativa/compatibilidade.mjs`, `tests/adaptativa-compatibilidade.test.mjs`; adaptar ligação `mesa.js` e documentar ensaio remoto. Mudança de cliente remoto necessária exige ficha no projeto anfitrião antes de homologar essa integração.
  - **Como:** provar reserva convencional para todos no modo remoto legado; habilitação tardia solicita migração visível. Não reconhecer transmissão funcional enquanto pacote local estiver fora do protocolo. Identificar suporte do chamador à recusa/aviso; sem suporte comprovado, exigir modo compatível naquela sessão.
  - **Testes/pronto quando:** ouvinte antes e depois do início, desconexão, reserva ausente e cliente legado sem extensão; nunca reserva+stems simultâneos nem áudio divergente anunciado como sincronizado. **Commit:** `(feature) gate adaptive sessions on verified remote compatibility`.
  - **Nota (14/12/2026):** `adaptativa/compatibilidade.mjs` decide, sem DOM: `decidirModo` (com ouvinte remoto, sempre a reserva para todos, ou recusa se ela não carregou; pacote em preparo recusa com motivo a quem mostra recusas, `local` e `mesa`, e toca a reserva para o Atlas e chamadores desconhecidos, que ignoram a resposta), `mudancaDeOuvinte` (ouvinte que liga durante o modo completo pede migração visível, nada troca sozinho; ao desligar só se oferece voltar), `estadoDaTransmissao`, `cenaDoMix` e `fontesDoModo` (nunca reserva e pacote juntos). `mesa.js` ganhou `registrarSessaoAdaptativa` (a sessão diz o modo atual e recebe os avisos de ouvinte), `remotoAtivo` e `montarMixAtual` exportado; com o pacote completo tocando, o mix sai com `cena: null`. `pedidoDeCena` passa `evento.app` a `activateSceneById(id, { chamador })`, que a MA12 usa. Lido o contrato `jukebox.mix` na fonte (`Atlas/mesa-core/src/eventos.ts`): a ponte do mestre já tira `cena` antes da sala e a reserva é uma faixa comum, então o cliente remoto não precisa mudar e nenhuma ficha no projeto anfitrião foi aberta. Roteiro do ensaio remoto em "Recursos, prontidão e compatibilidade remota"; a sessão se registra na MA11a. `tests/adaptativa-compatibilidade.test.mjs` (6 testes, incluindo a ligação real no `mesa.js`). `npm run typecheck`: 0 erros; `npm test`: 892/892.
- [ ] **MA14b — Grade variável manual.**
  - **Depende de:** MA13. **Arquivos:** tempo/validação/editor de transições e testes de grade.
  - **Como:** âncoras explícitas de andamento/compasso por quadro com ordem estrita, continuidade de pulsos e política na emenda do loop. Recalcular fronteiras a partir de segmentos, nunca deformar áudio automaticamente. Migração conhecida conserva grade fixa anterior.
  - **Pronto quando:** fixture com mudança de BPM, busca e transição perto da âncora conserva posicionamento e contagem; sem grade válida, publicação bloqueada. **Commit:** `(feature) support explicit adaptive tempo map anchors`.
- [ ] **MA14c — Pedidos externos e evolução remota.**
  - **Depende de:** MA14a–b e MA12. **Arquivos:** compatibilidade/pedidos e relatório `docs/adaptativa-integracao.md`.
  - **Como:** avaliar pedido externo com composição/revisão/token e rejeitar versão antiga. Especificar eventual transporte adaptativo remoto com executor, capacidades, relógios e fallback; alterações de contrato só na fonte `Atlas/mesa-core` com compatibilidade legada. Sem acordo/teste entre projetos, preservar modo reserva; relatório não conta como protocolo implementado.
  - **Pronto quando:** matriz de capacidades e decisão de implementar em ficha posterior ou manter limitação, com erro de pedido obsoleto testado. **Commit:** `(docs) specify adaptive external requests and remote protocol evolution`.

### MA11 — Controles de sessão

- [x] **MA11a — Dono do runtime e controles globais.**
  - **Depende de:** MA10 e MA14a. **Ler:** `player.js` controles globais, `mixing/fades.js`, `mesa.js:pedidoDeParar`, `scenes.js:captureCurrentMix`.
  - **Arquivos:** sessão e adaptadores pontuais em player/fades/mesa/scenes; testes de integração. Dividir comandos globais e captura de cena em commits separados se necessário.
  - **Como:** registrar composição como fonte de sessão com interface explícita. Pausar/retomar/parar/duck e trocar cena afetam runtime; tap captura saída; `Save Current Mix` guarda pacote ou reserva sem repetir canais. Não adulterar o significado de `getMixSources` para fingir áudio convencional; transmissão usa política MA14a.
  - **Pronto quando:** controles locais e pedido da Mesa não deixam áudio residual; faixas antigas, ambientes pinados e SFX continuam operando. **Commit:** `(feature) integrate adaptive playback with global session controls`.
  - **Nota (14/12/2026):** `mixing/fonte-sessao.mjs` é o registro de fontes de sessão (áudio no mestre que não é faixa do player): `pararFontesDeSessao({ ms })`, `haFonteDeSessaoTocando` e `capturarFontesDeSessao`; `getMixSources` continua só com faixas convencionais. Os comandos globais param também essas fontes: `stopAllWithFade` (botão de fade geral e `jukebox.parar` da Mesa) com o mesmo fade, "Parar tudo" e `clearAllSongs` (abrir preset) na hora, `fadeTo` em fade e `cutTo` na hora (trocar de música pelo atalho), e trocar ou desligar cena com o fade das faixas. `playSong` (SFX por cima) não mexe na composição. `adaptativa/runtime.js` (`criarRuntimeAdaptativo`) é o dono da sessão no player: um ganho próprio ligado ao mestre (volume mestre, duck e tap de gravação seguem valendo) desce até o silêncio no fade e só então para a execução; um `iniciar` no meio desfaz o fade velho. Ele se registra como fonte de sessão e na Mesa (`registrarSessaoAdaptativa`, modo `completo` enquanto toca). "Salvar mix atual" e "Atualizar cena" (`captureCurrentMix`, agora exportado) guardam `adaptativa` com a faixa da reserva uma vez só, mesmo se ela também está no player. A instância do navegador, com decodificação dos arquivos publicados, entra com a MA12; pausar e retomar ficam no cartão da MA11b. `tests/adaptativa-runtime.test.mjs` (5 testes). `npm run typecheck`: 0 erros; `npm test`: 897/897.
- [x] **MA11b — Cartão e atalhos.**
  - **Depende de:** MA11a. **Arquivos:** criar `adaptativa/controles.js`; UI/CSS de cenas e testes de mapeamento puro.
  - **Como:** estado atual, mistura em transição, destino/contagem pendente, cancelar, agora e encerrar. Texto além de cor; atalhos configuráveis sem capturar teclas de SFX ou do Studio. Modo reserva mostra limitação e desativa intensidade. Interface segue relógio, não agenda áudio.
  - **Pronto quando:** teclado/mouse operam Studio fechado; SFX durante fade e troca de cena não reativam composição anterior. **Commit:** `(feature) add adaptive scene controls and conflict-free shortcuts`.
  - **Nota (14/12/2026):** `adaptativa/controles.js` (puro): atalhos por letra (estados em Q, W, E, R…; Trocar agora A, Cancelar X, Encerrar Z), configuráveis e guardados por composição em `jukebox-adaptativa-atalhos-v1`; números, `/`, Escape e letras de outra ação são recusados com o motivo, e salvos inválidos voltam ao padrão. `decidirTeclaAdaptativa` só age na biblioteca (Studio aberto, campo editável, modificador ou repetição passam adiante, então Ctrl+K e os números das faixas e SFX seguem como antes); no modo reserva a tecla de estado mostra a limitação. `modeloDoCartao` escreve o estado atual, a transição (“Calmo → Tenso”), o próximo estado com a fronteira e a contagem, e marca atual e pendente também por texto. `adaptativa/cartao.js` monta o cartão antes da lista de cenas (estados com tecla e `aria-pressed`, Trocar agora, Cancelar troca, Pausar/Retomar, Encerrar, editor de atalhos e aviso de transmissão divergente); a contagem fica fora do `role=status` e é atualizada no tique, sem agendar áudio. O runtime ganhou `inscrever`, `composicao()` (nome, modo e estados) e `definirReserva` (modo reserva, informado à mesa como `reserva`). CSS nos dois temas. O cartão passa a ser montado com a instância do navegador na MA12. `tests/adaptativa-controles.test.mjs` (5 testes, incluindo troca de cena e SFX durante o fade sem reativar a composição). `npm run typecheck`: 0 erros; `npm test`: 902/902.

### MA12 — Cenas e prontidão

- [x] **MA12a — Identidade e prontidão real.**
  - **Depende de:** MA11. **Arquivos:** scene-build/scenes/mesa e pacote/preparo; testes de cenas/prontidão existentes e novos adaptativos.
  - **Como:** cena convencional referencia reserva e extensão opcional do pacote. Resolver publicação por ID/versão; classificações locais completo/reserva/indisponível. No protocolo legado, contar referências convencionais da reserva, mas só indicar zero faltantes quando o modo escolhido estiver validado. Handlers síncronos usam estado preparado; preparo ainda em andamento não inicia automaticamente.
  - **Pronto quando:** cena antiga intacta; pacote parcial só toca reserva explicitamente selecionada; prontidão não depende de Studio aberto. **Commit:** `(feature) validate adaptive scene readiness before activation`.
  - **Nota (14/12/2026):** A cena continua convencional (faixa da reserva em loop e companheiras) e `adaptativa { publicacaoId, versao, compositionId, revision, modo }` aponta o pacote. `adaptativa/cena.mjs` (puro): `prontidaoAdaptativa` conta as faixas convencionais, mas no modo completo só zera os faltantes com o pacote preparado (preparando, não carregado ou com falha deixam ao menos uma pendência, com motivo); com ouvinte remoto ou modo reserva, vale a reserva. `decidirAtivacaoAdaptativa` (usada na MA12b) junta a política da MA14a: pacote que falhou não cai na reserva sem ela ser escolhida. `adaptativa/runtime-navegador.js`: o adaptador da página resolve a publicação por ID e versão, confere o pacote inteiro (`verificarPacote`) e prepara a sessão sem tocar, decodificando os WAV publicados e convertendo para a taxa do contexto (`converterTaxaOffline`, agora exportado); classifica cada cena como pronta, preparando, com falha ou não carregada, e um preparo substituído não vale. `scenes.js` ganhou `registrarCenasAdaptativas`; `estadoDaCena` (e com ele `jukebox.prontidao`) usa a prontidão adaptativa e começa o preparo em segundo plano quando alguém pergunta, sem iniciar som; a lista de cenas mostra a situação do pacote e a escolha Completa/Reserva, escrita além de cor. O boot do catálogo liga o adaptador na página (sem Studio). `tests/adaptativa-cena.test.mjs` (5 testes, com publicação real, pacote parcial e cena antiga). `npm run typecheck`: 0 erros; `npm test`: 907/907.
- [x] **MA12b — Ativação, substituição e falha.**
  - **Depende de:** MA12a. **Arquivos:** cenas/sessão/publicação/preset; testes de integração.
  - **Como:** preparar antes de substituir, iniciar estado inicial correto e manter revisão antiga em execução até troca explícita. Excluir/importar/atualizar cena respeita publicações compartilhadas. Não usar ativação legada parcial para começar só alguns canais. Token invalida preparo cancelado ou cena já trocada.
  - **Pronto quando:** iniciar/parar pela Mesa, falha de decode/quota e atualização em uso conservam a cena anterior ou deixam erro claro sem dupla reprodução. **Commit:** `(feature) activate adaptive scenes atomically after preparation`.
  - **Nota (14/12/2026):** `scenes.js` ativa a cena adaptativa por `decidirAtivacaoAdaptativa` (pelo `jukebox.tocar` da Mesa com `evento.app`, ou pelo clique, como `local`): com o pacote preparado, a cena vira a ativa na hora e o pacote começa quando o navegador libera o áudio; só então as faixas da cena anterior saem em fade e as companheiras entram (a reserva não toca junto). Sem o pacote pronto, a Mesa recebe a recusa com o motivo e o preparo segue em segundo plano sem iniciar som ao terminar; o Atlas, que ignora recusas, recebe a reserva; o clique local prepara e toca. Um token invalida a ativação substituída (outra cena, parar tudo, desligar), e `runtime.parar` agora cancela também um início que ainda espera o áudio. Falha ao iniciar (áudio bloqueado) devolve a cena anterior como ativa, com erro claro; pacote com canal faltando recusa a ativação completa até a reserva ser escolhida. Nova versão publicada com a cena tocando é preparada à parte e só vale na próxima ativação. Excluir a cena ativa para a composição e mantém a publicação. Modo reserva: a cena toca pelas faixas, o cartão mostra a limitação, e migrar de completo para reserva (botão “Tocar a reserva para todos” no cartão, quando alguém ouve pela mesa online) para o pacote antes de a reserva entrar. `adaptativa/runtime-navegador.js` monta o cartão e os atalhos da MA11b na página e avisa quando um ouvinte liga ou desliga; a ponte do assistente considera a composição como algo tocando. No Studio, a seção “Publicar para as cenas” (`studio/adaptativa/publicar.js`) escolhe o estado da reserva, publica nova versão da mesma cena ou outra cena e pode ser cancelada sem perder a versão anterior; usa a instância única de publicações, sem mexer em `editor.js`. `tests/adaptativa-cena.test.mjs` (12 testes) e `tests/adaptativa-publicar-ui.test.mjs` (2). `npm run typecheck`: 0 erros; `npm test`: 916/916. Fumaça no Chromium (Playwright, app real e IndexedDB): publicar, cena “pronta”, ativar, cartão com “Tocando: Calmo”, tecla W agendando Tenso com contagem e fade geral calando a composição, sem erros no console; sem escuta manual nem WebKitGTK.

## Fase 4 — Fluxo simples de autoria

Planejada em 15/12/2026. A autoria das Fases 1–3 expõe o modelo interno: camadas aditivas ou exclusivas, matriz de ganhos, regras padrão e exceções por par, prioridade, marcadores, grade com numerador, denominador e unidade de pulso. Para criar uma música adaptativa, o usuário precisa entender esse modelo antes de ouvir qualquer coisa. Esta fase cria um **assistente** que gera o mesmo documento (`extensions.adaptativa`) a partir de poucas perguntas. O editor atual continua no modo Avançado do Studio (ST16a). **O documento, o motor, o pacote e as cenas não mudam.**

### Decisões

- **"Momento" na interface, `state` no documento.** O usuário escolhe momentos como Calmo, Tenso e Combate. Camada, matriz, regra, fronteira e marcador só aparecem no avançado.
- **Dois jeitos de preparar, perguntados no começo.** **Versões da mesma música** (um arquivo completo por momento) viram camadas exclusivas, um momento por camada a 0 dB. **Partes que se somam** (stems) viram camadas aditivas: o usuário marca quais partes tocam em cada momento. Os dois caminhos geram matriz e regra padrão válidas por `validarComposicao`.
- **Trocar de momento em três escolhas.** **Suave** (cruzamento de 3 s, fronteira `now`), **No próximo compasso** (fronteira `bar` com cruzamento de um tempo; exige ritmo) e **Corte seco** (fronteira `now`, 50 ms). A escolha vale para todos os pares; exceções por par ficam no avançado.
- **Ritmo sem jargão.** Para "No próximo compasso", o usuário toca a música e **bate no ritmo** (tap tempo), confere com um clique de metrônomo sobre a música e escolhe 3 ou 4 tempos. O primeiro tempo se ajusta arrastando uma marca sobre a onda. Não há detecção automática de BPM nesta fase: a medição exigiria um experimento próprio.
- **A reserva estéreo se escolhe sozinha.** É o primeiro momento, e pode ser trocada em "Publicar". O loop padrão é a música inteira; marcar um trecho é opcional.
- **Executores.** MA20–MA22 vão ao Sonnet. A MA23 é visual e fica com o Opus. A interface segue as regras da [Fase 6 do Studio](studio.md#fase-6--fluxo-do-usuário-e-identidade): componentes `mc-*`, tempo em `m:ss` e mensagens do catálogo `studio/mensagens.mjs`.

### MA20 — Assistente "Criar música adaptativa"

- [ ] **MA20a — Gerar a composição a partir das respostas.**
  - **Depende de:** MA12; ST16a. **Ler:** `adaptativa/documento.mjs` (`validarComposicao`, `FRONTEIRAS`), `studio/adaptativa/edicao.mjs`, `studio/adaptativa/comando.mjs`.
  - **Arquivos:** criar `adaptativa/assistente.mjs` e `tests/adaptativa-assistente.test.mjs`.
  - **Como:** `composicaoDoAssistente(respostas, ids)` recebe `{ tipo: 'versoes' | 'partes', momentos: [{ nome, fontes, partes? }], loop: null | {inicio, fim}, troca: 'suave' | 'compasso' | 'corte', grade?: { bpm, tempos, primeiroTempo } }` e devolve a extensão completa ou problemas com código. Nomes repetidos ou vazios, fontes de comprimentos diferentes e "compasso" sem grade viram problemas com frase pronta, nunca correções silenciosas. Aplicar ao projeto por um único comando reversível. `respostasDaComposicao(extensao)` faz o caminho inverso quando a composição ainda cabe no assistente, e senão devolve `null` ("editada no avançado").
  - **Não fazer:** interface ou mudança de formato.
  - **Pronto quando:** o ida e volta é estável para os dois tipos e as três trocas, e a composição gerada toca no runtime da Fase 2 (teste com contexto falso). **Commit:** `(feature) build adaptive compositions from simple answers`.
- [ ] **MA20b — Passos do assistente.**
  - **Depende de:** MA20a, ST18a. **Arquivos:** criar `studio/adaptativa/assistente.js`; mudar `studio/adaptativa/painel.js` e `studio/guias.mjs` (tarefa "Criar música adaptativa").
  - **Como:** o guia da ST18 conduz seis passos sobre o editor:
    1. **Como são seus arquivos?** — Versões da mesma música / Partes que se somam.
    2. **Escolha os momentos** — para cada um: nome (sugestões Calmo, Tenso e Combate) e a faixa da biblioteca ou do projeto, ou as partes ligadas.
    3. **Conferir** — mostra se as faixas têm a mesma duração. Se não tiverem, oferece "Usar a duração da mais curta" ou explica por que não dá.
    4. **Repetição** — "A música inteira" ou "Só um trecho", marcado na onda.
    5. **Como trocar** — Suave, No próximo compasso ou Corte seco, cada um com um botão "Ouvir exemplo" que usa o ensaio da MA06.
    6. **Ensaiar** — um botão por momento, com o atalho visível, tocando na escuta privada.
    
    O passo 7 é o **Publicar** da MA10b ("Publicar para as cenas"), já com o nome do projeto.
  - **Pronto quando:** com duas faixas da biblioteca, criar, ensaiar e publicar não exige abrir o avançado. **Commit:** `(feature) step-by-step adaptive music assistant in the studio`.

### MA21 — Ritmo pelo ouvido

- [ ] **MA21 — Bater no ritmo e conferir com o metrônomo.**
  - **Depende de:** MA20b. **Arquivos:** criar `adaptativa/batida.mjs` e `tests/adaptativa-batida.test.mjs`; mudar `studio/adaptativa/assistente.js`.
  - **Como:** `estimarAndamento(toques)` usa a mediana dos intervalos, descarta toques fora de ±25 % e pede pelo menos 6 toques. Devolve BPM com uma casa e a confiança. Na tela: "Toque a música e aperte Espaço no ritmo", com o BPM ao vivo, depois "Ouvir com o metrônomo" (clique só na escuta privada) e uma marca do primeiro tempo arrastável sobre a onda. Gera `grid` com semínima e 3 ou 4 tempos.
  - **Pronto quando:** sequências sintéticas com jitter de ±20 ms dão o BPM a ±0,5, e o clique fica alinhado na captura da escuta privada. **Commit:** `(feature) set adaptive tempo by tapping along`.

### MA22 — Painel da composição

- [ ] **MA22 — Lista de momentos no modo simples.**
  - **Depende de:** MA20b. **Arquivos:** `studio/adaptativa/painel.js`, `ui.js`, `matriz.js`, `transicoes.js`, `camadas.js`.
  - **Como:** no simples, o painel mostra só a lista de momentos (nome, faixas ou partes, volume, Ouvir), "Como trocar", "Repetição" e "Publicar para as cenas". "Editar no assistente" reabre os passos com as respostas da `respostasDaComposicao`. Matriz, exceções, prioridade, marcadores e grade ficam no avançado. Uma composição editada no avançado de um jeito que o assistente não representa aparece com "Editada no modo avançado" e só o ensaio e a publicação.
  - **Pronto quando:** alternar de modo não perde edições, e o teste de UI cobre os dois tipos. **Commit:** `(feature) adaptive panel lists moments in simple mode`.

### MA23 — Sessão com a identidade (Opus)

- [ ] **MA23 — Cartão e linha da cena.**
  - **Depende de:** ST15a. **Arquivos:** `adaptativa/cartao.js`, `adaptativa/controles.js` (textos), `scenes.js` (linha adaptativa), `style.css`, `style-classico.css`.
  - **Como:** o cartão vira `mc-papel mc-papel--leve`, com os momentos como botões de recorte, o atual em `--sinal`, a tecla em `mc-tecla`, a contagem até a troca em itálico e "Trocar agora", "Cancelar" e "Encerrar" como `mc-botao-leve`. Os textos falam em "momento". Capturas nos três temas, avulso e embutido.
  - **Pronto quando:** o cartão parece parte da aba Cenas, e os atalhos e testes da MA11b continuam passando. **Commit:** `(visual) adaptive session card follows the platform identity`.

## Fase 5 — Estrutura horizontal e homologação

As telas desta fase seguem a Fase 4: introdução e desfecho entram no assistente como um passo opcional ("A música tem uma introdução? Um final?") e o restante fica no avançado. A MA15b passa a alimentar o roteiro de conferência da ST20.

### MA13 — Introdução, ciclo e saída

- [ ] **MA13a — Máquina de seções.**
  - **Depende de:** MA12. **Arquivos:** documento/tempo/pedidos; criar `tests/adaptativa-secoes.test.mjs`.
  - **Como:** introdução uma vez, ciclo sustentado e desfecho uma vez; transições e acento opcionais referenciam áudio pronto. Definir pedidos durante intro/passagem: manter último destino para próxima fronteira válida; saída cancela mudança comum, parada global interrompe tudo. Confirmar compatibilidade de origem/taxa/duração de cada seção.
  - **Pronto quando:** relógio simulado cobre saída no último tempo, intro cancelada e passagem interrompida; nenhuma seção reinicia por callback antigo. **Commit:** `(feature) define adaptive intro loop passage and exit sections`.
- [ ] **MA13b — Tocar e editar seções.**
  - **Depende de:** MA13a. **Arquivos:** transporte/grafo/editor/controles; testes de render de seções.
  - **Como:** programar seções no mesmo relógio com cauda e margem declaradas; UI mostra próximo trecho e motivo de adiamento. Encerrar toca saída apenas quando disponível, senão fade de parada configurado. Não duplicar camada entre fim do ciclo e passagem.
  - **Pronto quando:** captura de nota sustentada e cauda final confere continuidade; desfecho termina e libera recursos sem reiniciar loop. **Commit:** `(feature) play and author adaptive musical sections`.

### MA15 — Ensaio integrado

- [ ] **MA15a — Capturas e limites por ambiente.**
  - **Depende de:** MA13 e MA14. **Arquivos:** criar `docs/adaptativa-validacao.md`, harness em `tests/` ou `scripts/` com comando documentado.
  - **Como:** Chromium e Mesa/WebKitGTK, três tamanhos de pacote, uma sessão de 30 min com mudanças rápidas e outra em segundo plano. Registrar SO/versões/CPU/RAM/dispositivo, taxa, memória estimada/observada, atraso de pedido e falhas de áudio. Ajustar antecedência/tetos só com evidência; recusas não contam como suporte ao pacote.
  - **Pronto quando:** matriz abaixo comprovada com captura/escuta real; dublê não substitui saída de áudio nem prova de modo remoto legado. **Commit:** `(test) validate adaptive playback timing and resource limits`.
- [ ] **MA15b — Tutorial e liberação simples.**
  - **Depende de:** MA15a. **Arquivos:** tutorial, este plano, README e relatório de capacidades.
  - **Como:** documentar preparo, cancelamento, reserva remota, compatibilidade e limites. Ensaiar roteiro comum sem processador, reiniciar e tocar sem Studio. Pendência de ambiente/escuta mantém homologação pendente, mesmo com testes puros verdes.
  - **Pronto quando:** typecheck/testes, ensaio de navegador/desktop, evidências e `desktop:prep` registrados. **Commit:** `(docs) document verified adaptive session workflows`.

## Fase 6 — Editor avançado opcional

### MA16 — Integração e conversão

- [ ] **MA16a — Montar editor sob demanda.**
  - **Depende de:** MA04 e FG13. **Ler:** contrato do editor compartilhado FG01–05/13, montagem/desmontagem ST01.
  - **Arquivos:** criar `studio/adaptativa/fluxos.js`; adaptadores/UI e teste de montagem.
  - **Como:** usar distribuição compilada pelo processo da plataforma, sem importar fonte do Atlas ou editar `vendor/`. Carregar só ao abrir avançado, estilos isolados e recursos locais. Guardar seleção, zoom, playhead e escuta da timeline; fechar libera editor e callbacks sem parar sessão.
  - **Pronto quando:** abrir/fechar dez vezes em navegador/desktop estático sem CDN, listeners duplicados ou som involuntário. **Commit:** `(feature) mount the optional musical flow editor in studio`.
- [ ] **MA16b — Conversão por regra.**
  - **Depende de:** MA16a e FG02. **Arquivos:** fluxos/transições/documento; `tests/adaptativa-conversao.test.mjs`.
  - **Como:** projetar regra selecionada em rascunho, manter ID/matriz/demais regras; só salvar troca representação ativa. Equivalência exige destino, fronteira, curva, duração e prioridade iguais. Ramo incompatível impede volta direta e oferece resumo/cópia simplificada desativada; abrir/cancelar não grava.
  - **Pronto quando:** duas idas/voltas mantêm semântica; layout não muda execução; regra simples e avançada nunca disparam juntas. **Commit:** `(feature) preserve musical transition semantics across flow conversion`.

### MA17 — Catálogo e decisões

- [ ] **MA17a — Catálogo tipado e limites.**
  - **Depende de:** MA16, MA05–08 e FG14. **Arquivos:** criar `studio/adaptativa/catalogo.mjs`, `adaptativa/regras.mjs`, `tests/adaptativa-regras.test.mjs`.
  - **Como:** eventos pedido/visita a marcador/fim de ciclo; condições estado/contador; sorteio ponderado com semente; saídas destino/passagem/fade/encerrar. Tipos e referências validados, sem scripts ou nós de processamento. Política inicial: até 256 nós e 1.024 passos por avaliação, ajustável só com teste; recusar ciclos livres e paralelismo de comandos musicais.
  - **Pronto quando:** regra inválida informa nó/porta; duas intenções incompatíveis são erro antes de agendar qualquer som. **Commit:** `(feature) define typed musical flow decisions and execution limits`.
- [ ] **MA17b — Eventos e arbitragem no tempo musical.**
  - **Depende de:** MA17a. **Arquivos:** regras/pedidos/tempo; testes de eventos e catálogo.
  - **Como:** snapshot do pedido guarda ciclo/estado/revisão; uma visita de marcador identificada por execução+ciclo+ID dispara no máximo uma vez. Resolver no máximo uma intenção por ocorrência; decisões automáticas não reavaliam em loop sem avanço musical. Parada/saída/manual prevalecem e cancelam intenções inferiores.
  - **Pronto quando:** exemplo caixa de música nos ciclos 1/2/3, dois pedidos rápidos e marcador removido não geram áudio duplicado nem sequência infinita. **Commit:** `(feature) resolve musical flow events into prioritized transition intents`.

### MA18 — Simulação e escuta

- [ ] **MA18a — Relógio e ensaio silencioso.**
  - **Depende de:** MA17 e FG11–12. **Arquivos:** criar `studio/adaptativa/ensaio.js`; regras/tempo e testes de simulação.
  - **Como:** mesmo avaliador com relógio controlado, semente fixa e adaptador sem efeitos; avançar passo/tempo/compasso/marcador/ciclo. Mostrar caminho, valores, destino, instante previsto e motivo de adiamento. Semente e histórico de ensaio ficam privados e separados de contadores da sessão.
  - **Pronto quando:** 5,3→6 s e repetição com mesma semente dão resultado idêntico; nenhum pedido/barramento/áudio real é emitido. **Commit:** `(feature) simulate musical flows with deterministic time and choices`.
- [ ] **MA18b — Escuta privada equivalente.**
  - **Depende de:** MA18a e MA08. **Arquivos:** ensaio e transporte privado do Studio; testes de cancelamento/integração.
  - **Como:** intenções da simulação são executadas no contexto privado pelo mesmo scheduler; relógio do canvas só desenha. Reiniciar ensaio recria tokens/contadores; sair encerra fontes privadas e restaura timeline. Não registrar runtime de sessão no ensaio.
  - **Pronto quando:** simulação e captura privada concordam em fronteira/destino/fade; fechar não altera sessão ao vivo. **Commit:** `(feature) audition musical flow simulations through private transport`.

### MA19 — Publicação sem canvas

- [ ] **MA19a — Compilar regras e validar pacote.**
  - **Depende de:** MA18, MA10–15 e FG15. **Arquivos:** regras/pacote/validação; testes de compilação.
  - **Como:** plano musical versionado só com operações autorizadas e áudio pronto; separar versão de catálogo/motor/formato. Remover layout, comentários e histórico. Validar destinos, passos máximos, fallback e políticas de eventos antes de gravar publicação. Não incluir runtime de edição no pacote.
  - **Pronto quando:** fixture compilada percorre os dois caminhos com mesmo resultado do ensaio; formato incompatível recusa adaptação e identifica reserva válida. **Commit:** `(feature) compile validated musical flows into playback packages`.
- [ ] **MA19b — Runtime independente e regressões.**
  - **Depende de:** MA19a. **Arquivos:** sessão/regras/preparo e harness de validação.
  - **Como:** executar sem carregar editor/Studio/modelos, congelando revisão e semente de execução. Atualizar publicação só afeta próxima ativação confirmada. Repetir MA15 com regras automáticas, modos simples/avançado e reserva remota; verificar por rede/módulos carregados que UI do canvas não entrou no player.
  - **Pronto quando:** desktop offline reinicia e toca ambos os caminhos; parar invalida todos os eventos; cliente legado conserva reserva. **Commit:** `(test) verify adaptive flow playback without authoring dependencies`.

## Matriz de validação

| Caso | Resultado esperado |
| --- | --- |
| Pedido 5,3 s em 120 BPM/4/4 | Próxima barra em 6 s se antecedência suficiente, igual no domínio, prévia e runtime. |
| Loop de 16 s, pedido aos 15,9 s | Fronteira de 16 s só quando margem técnica permitir; caso contrário adiar e indicar motivo. |
| Busca/pausa/suspensão e 100 ciclos de impulsos | Canais alinhados até um quadro no teste de referência; áudio real sem retomada inesperada. |
| Destinos sucessivos e retorno ao estado atual | Último pedido prevalece antes da borda, pendência cancelada quando apropriado; fade interrompido parte dos ganhos efetivos. |
| Parada global no meio do fade/desfecho | Todas as fontes/eventos da composição cancelados; SFX e comportamentos globais legados conforme comando solicitado. |
| Canal ausente/corrompido, reserva válida ou ausente | Reserva explicitamente selecionada ou indisponibilidade; nenhum pacote parcial toca. |
| Studio/processador fechado e projeto revisado | Publicação congelada continua tocando sem autoria; nova revisão só após troca explícita. |
| Nova cena excede memória disponível | Cena anterior não interrompida automaticamente; reserva ou parada confirmada antes do preparo. |
| Gravação e ouvinte remoto antes/depois do início | Gravação inclui saída de sessão; prévia ausente; legado usa reserva para todos, sem divergência anunciada como sincronismo. |
| Pacote/preset antigo, formato futuro e nomes iguais | Identidade por publicação/revisão e fallback convencional preservados; futuro não executa regras desconhecidas. |
| Grade variável, anacruse, 6/8 e marcador sem próxima visita | Unidade explícita, sem deriva acumulada ou espera sem saída. |
| Simples↔avançado, sorteio e limites | Equivalência ou impedimento explicado, semente reproduzível, uma intenção por ocorrência e execução finita. |

## Registro de execução e limites

Adicionar **Nota:** em cada ficha com arquivos reais, versões, comandos/resultados, captura/escuta e desvios. Testes puros em `tests/*.test.mjs`; harness real tem comando documentado e fixtures próprias. Não preencher medidas por estimativa nem marcar homologação de áudio a partir de dublês.

Primeira entrega não promete transmissão adaptativa remota pelo protocolo legado, camadas de duração arbitrária por streaming, edição colaborativa ou síntese durante sessão. A reserva é funcionalidade de compatibilidade explícita; não prova execução adaptativa no cliente antigo. Capacidades futuras exigem fichas próprias e preservação de publicações existentes.
