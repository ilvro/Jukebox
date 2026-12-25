# Separação e substituição de instrumentos

[Ordem de entrega e contratos](README.md) · [Studio](studio.md) · [Música adaptativa](musica-adaptativa.md)

Plano técnico revisto em 12/12/2026, conferido contra o código atual. **Estado em 15/12/2026:** as cinco fases implementadas em código (abertas: `IN01b`, até outro ambiente reproduzir as medidas, e `IN04b` e `IN18a`, à espera de escuta e de um separador real), com testes unitários/integração, harnesses de benchmark/homologação técnica, tutorial e inventário de suporte. **A interface ainda não tem entrada para separar ou transcrever:** os módulos das Fases 3–5 são domínio, adaptadores e harness, e o caminho visível ao usuário é a ST19 do [Studio](studio.md). Caminho manual aprovado tecnicamente em Linux x64 CPU (`GPU: nao-testada`); nenhum alvo automático aprovado para uso padrão; escuta cega humana (`>= 3` ouvintes) segue pendente. IN01–18 são marcos estáveis; fichas com sufixo são as unidades de execução. Não marcar um marco antes de concluir suas fichas e evidências.

**Objetivo** — escolher um trecho, ouvir uma parte isolada e recriar sua execução com outro timbre. Preparação acontece no Studio; publicação contém áudio pronto e toca sem modelo, sintetizador, banco de sons ou conexão.

**Fluxo** — selecionar região → fornecer canal ou avaliar separação → importar/criar/revisar notas → escolher timbre → comparar com acompanhamento → aplicar como edição reversível → publicar. A primeira entrega usa stems e MIDI conhecidos. A separação automática não bloqueia esse caminho.

| Material disponível | Caminho e limite visível |
| --- | --- |
| MIDI e acompanhamento sem a parte original | Renderizar outro timbre; qualidade depende de execução e banco. |
| Canal isolado e demais stems | Importar/transcrever notas e substituir o canal, com revisão. |
| Música estéreo pronta | Separar e avaliar antes de transcrever; pode haver vazamento/perda do fundo. |
| MIDI e mistura ainda contendo o instrumento | Obter acompanhamento primeiro ou oferecer sobreposição claramente identificada. |
| Vários instrumentos no mesmo canal | Não prometer isolamento individual de uma seção ou nota de acorde. |
| Bateria | Revisar ataques/peças; altura estimada não basta para identificar cada peça. |

## Diagnóstico do código atual

| Ponto conferido | Consequência para a implementação |
| --- | --- |
| `package.json` não declara parser MIDI, sampler, separador ou transcritor; não existem módulos de instrumentos. | Definir contratos e fixtures antes de adicionar bibliotecas. Não confundir efeitos de pitch do player com transcrição ou síntese de notas. |
| Há implementação local em andamento de `studio/editor.js`, `escuta.js`, `projeto.mjs`, `tempo.mjs` e `validacao.mjs`; persistência, comandos e publicação continuam dependências futuras. O envelope de extensão atual usa `schemaVersion` e `data`. | Reusar esses contratos após a entrega ST correspondente. Módulos de instrumentos abaixo ainda são propostos; existência de arquivo não comprova conclusão/homologação do marco. |
| `mixing/motor.js` e `EffectsRegistry` usam elementos de áudio e o contexto compartilhado. | A escuta de notas deve passar pelo contexto privado do Studio; não criar voz no player nem alterar seu volume ou seus efeitos. |
| `song-state.mjs` protege o player contra carga e decode grandes; o Studio prevê orçamento próprio e recusa antes de alocar. | Modelos podem trabalhar por janelas fora do navegador; isso não elimina o custo de ler, transferir ou decodificar o resultado na UI. |
| `server.js` tem rotas de edição/exportação com FFmpeg e dependências locais. Não fornece protocolo de jobs de modelos. | Não executar modelos pelas rotas genéricas nem presumir que servidor/FFmpeg estejam no desktop. |
| `../Mesa/scripts/fila-de-montagem.mjs` copia o Jukebox inteiro com exclusões específicas, sem excluir qualquer diretório de modelos automaticamente. | Pesos, ambientes Python, bancos grandes e caches ficam fora da árvore copiada. Novo código auxiliar exige empacotamento explícito, não uma pasta solta na raiz. |
| Presets pressupõem MP3 em vários caminhos de `upload-song.js`; ST13 prevê formato explícito com compatibilidade legada. | Instrumentos publicam pelo catálogo ST12–13; não criar segundo caminho que renomeie WAV ou dependa de receita para tocar. |

Diagnóstico por leitura, sem benchmark ou escuta. As fontes primárias consultadas são referências de pesquisa, não aprovação de suporte: o repositório original do [Demucs está arquivado e descreve limitações no piano](https://github.com/facebookresearch/demucs); [Basic Pitch recomenda material de um instrumento por vez](https://github.com/spotify/basic-pitch). Revalidar manutenção, licença e versões ao executar IN04/IN10.

## Decisões de arquitetura

### Documento, notas e proveniência

- Extensão privada `extensions.instrumentos = { schemaVersion: 1, data: { groups, takes, scores, recipes } }` dentro do documento ST02, compatível com `criarEnvelopeExtensao` e o validador atuais. IDs estáveis e revisões próprias dos resultados. Dados de job, progresso e seleção não entram na definição musical.
- Grupo sincronizado identifica composição, fontes, origem comum, taxa do projeto, comprimento em quadros e papéis musicais. Deslocamento/atraso é inteiro com sinal; comprimento final inclui padding de silêncio. Fontes originais não são alteradas. Correção de deriva exige decisão explícita, sem time-stretch automático.
- Tomada de análise guarda hash da origem, intervalo `[startFrame,endFrame)`, contexto extra, versão do protocolo, ferramenta/modelo, hash dos pesos, parâmetros, semente quando suportada, compensação medida e hashes das saídas. Marcar origem manual/estimada e avaliação aceita/rejeitada separadamente.
- Partitura editável: `{ id, revision, sourceTakeId?, sampleRate, notes, controls, midiOrigin? }`. Nota tem ID, `startFrame`, `durationFrames`, altura MIDI 0–127, velocidade 1–127, canal 0–15 e origem manual/inferida. Controles temporais têm quadros e valores tipados. Confiança só existe quando fornecida pelo modelo; ausência não equivale a certeza.
- MIDI original conserva bytes, divisão temporal, eventos e mapa de tempo. Edição musical canônica usa quadros do projeto; exportar reconverte com um mapa explícito. Não arredondar incrementos sucessivos. Mapa MIDI não muda automaticamente a grade adaptativa MA01.
- Receita de síntese referencia revisão de notas, instrumento/banco por hash, parâmetros, taxa, latência e cauda. Chave de derivado usa todos esses dados; trocar timbre reutiliza notas e separação; editar nota invalida só síntese dependente. Nova análise não substitui correções manuais.
- Dependências de derivados formam DAG validado. Publicação conserva áudio independente; projeto portátil deve incluir notas, receitas, fontes necessárias e banco quando redistribuível, ou indicar banco ausente. Um projeto abre para edição de notas mesmo sem conseguir sintetizar.

### Fronteiras de módulos

Todos os caminhos são propostos sob `studio/instrumentos/`. Núcleo `.mjs` puro com `// @ts-check`; adaptadores `.js` isolam I/O. Incluir subdiretório no typecheck pelo caminho `studio/` de ST01.

| Módulos | Responsabilidade |
| --- | --- |
| `documento.mjs`, `derivados.mjs`, `alinhamento.mjs` | Extensão, validação, invalidação e grupos em quadros; sem áudio ou armazenamento. |
| `midi.mjs`, `tempo-midi.mjs`, `notas.mjs` | Importação/exportação, conversão de tempo e comandos de notas, com erros por item. |
| `sintese-plano.mjs`, `instrumentos.mjs` | Catálogo de capacidades e plano determinístico de vozes/controles. |
| `sintese.js`, `bancos.js` | Carregar banco admitido e executar plano no contexto privado/offline fornecido. |
| `processador.js`, `jobs.mjs`, `cache.js` | Cliente de capacidades, máquina de estados e resultados verificados. Transporte não vaza para o domínio. |
| `piano-roll.js`, `comparacao.js`, `troca.js` | UI, comandos e aplicação de resultado como nova pista/clipe. |
| `separacao.mjs`, `transcricao.mjs`, `articulacao.mjs` | Normalizar resultados, escolher regiões e políticas musicais explícitas. |

### Processador opcional e orçamento

- Cliente comum: `capacidades()`, `registrarMidia(blob, hash, signal)`, `iniciarJob(request)`, `estado(jobId)`, `cancelar(jobId)` e `obterResultado(jobId, signal)`. Pedido contém IDs opacos, tipo da operação, intervalo na taxa declarada, ferramenta/versionamento e parâmetros permitidos. Não recebe comandos de shell ou caminhos do cliente.
- Resposta de capacidades declara versão de protocolo, operações/alvos, formatos, limites de bytes/duração, CPU/GPU disponível e modelos instalados com hashes. Sem processador, importação manual, piano roll e renderizador básico continuam disponíveis. Instalar é fluxo separado e consentido; não instalar modelo ao abrir um projeto.
- IN05 compara ponte nativa e serviço loopback e registra a escolha antes de IN06. Se HTTP, validar origem, sessão e tamanho, autenticar o cliente, restringir CORS e loopback; não presumir que loopback por si autoriza qualquer página. Usar allowlist de operações e diretório privado de trabalho. Sem áudio enviado a serviço remoto.
- Uma execução pesada por vez inicialmente; estados `queued/running/cancelling/cancelled/failed/completed`. Cancelar não apaga correções nem aceita conclusão tardia. Jobs sobreviventes a reinício são reconciliados por ID; resultado só entra no projeto após hashes, duração, canais e alinhamento verificados.
- Arquivo grande que o Studio não consegue copiar/hashear/decodificar continua bloqueado pelo orçamento ST03. IN05 deve provar registro/transferência em streaming ou preparação externa antes de habilitar esse caminho; não montar `arrayBuffer` gigante para contornar a guarda. Resultado longo também passa pelas mesmas guardas de importação.
- Instalação, runtime, pesos e temporários ficam em área de dados externa à pasta copiada do app. Medir disco/RAM/VRAM por operação; tetos iniciais são os do Studio para UI e os declarados pelo processador para jobs. Não aumentar limites para fazer um teste passar. Se não couber, oferecer trecho menor apenas quando a cadeia de leitura e decode também couber.

### Síntese e troca

- Começar por plano offline e um sampler simples de amostras WAV locais com mapeamento explícito por nota/faixa, envelope e loop opcional. Um timbre simples de teste pode provar contrato e escuta; não deve ser apresentado como piano realista aprovado.
- IN13a avalia implementação de bancos SF2/SFZ, custo de distribuição e recursos efetivamente suportados; habilitar importação só para formato/subconjunto comprovado. Síntese básica não depende de modelo neural ou processador. Banco escolhido e amostras são identificados por hash, sem CDN.
- Plano de vozes define note-on/off, velocidade, controles, canal, pitch bend e latência/cauda. Limites de notas, polifonia e tamanho são capacidades, não descarte silencioso. Em excesso, bloquear ou pedir simplificação explícita, sem voice stealing não declarado. Render e escuta usam a mesma receita e agendamento.
- Troca integral exclui o canal original, mantendo acompanhamento; sobreposição é modo distinto visível. Troca de região define margens de transição, pedal e caudas de notas que cruzam limites. Publicação tem áudio seco intacto fora da seleção mais margens declaradas; efeitos globais podem mudar a cauda e precisam ser comparados separadamente.

## Ordem de execução e portões

| Entrega | Ordem de fichas | Evidência |
| --- | --- | --- |
| Base verificável | IN01a–b → IN02a–b → IN03a–b | Fontes e grupo alinhados, proveniência e reabertura corretas. |
| Troca manual | IN09a–b → IN13a–b → IN11a–b → IN12 → IN14a–b | MIDI conhecido vira outro timbre e publicação independente. IN13 vem antes da escuta do piano roll. |
| Pesquisa opcional | IN04a–b → IN05a–b → IN06a–b | Decisão por alvo, instalação limpa e protocolo local comprovados. Pode começar após IN01 sem bloquear o caminho manual. |
| Música estéreo | IN07a–b → IN08a–b → IN10a–b → IN15a–b | Separar amostra, revisar notas e trocar região sem destruir correções. |
| Casos difíceis e entrega | IN16a–b → IN17 → IN18a–b | Bateria/articulações avaliadas e limites documentados. |

O título de cada ficha indica o objetivo. `Ler`, quando não repetido, inclui contratos acima e módulos/testes de `Arquivos`, mais os consumidores imediatos. Escopo padrão exclui outros marcos, mudança de protocolo da Mesa e novas dependências não aprovadas pelo experimento da ficha. Executar uma ficha por vez; dividir antes de editar se exceder aproximadamente 400 linhas/6 arquivos. Código exige `npm run typecheck`, `npm test` e evidência específica. Commits abaixo são sugestões para a entrega correspondente.

## Fase 1 — Material, documento e canais

### IN01 — Conjunto de avaliação

- [x] **IN01a — Fixtures reproduzíveis.**
  - **Depende de:** —. **Ler:** roteiro comum em `README.md` e testes de áudio existentes.
  - **Arquivos:** criar `scripts/gerar-fixtures-instrumentos.mjs`, inventário em `tests/fixtures/instrumentos/README.md` e fixtures pequenas de notas/metadados.
  - **Como:** gerar a cena de 16 s/48 kHz, versão 44,1 kHz, silêncio inicial e cauda; incluir baixo, acordes/pedal, vibrato, bateria e sobreposição difícil. Guardar seed, fontes/bancos licenciados e comandos de geração. Áudio volumoso é gerado localmente fora de `sample/`, sem entrar na cópia desktop; não baixar modelos no teste padrão.
  - **Testes/pronto quando:** inventário confere hashes, canais, notas e 768.000 quadros da versão seca de 48 kHz. **Commit:** `(test) add reproducible instrument replacement fixtures`.
  - **Nota:** `scripts/gerar-fixtures-instrumentos.mjs` (seed 20261213, mulberry32, síntese procedural própria sem bancos de terceiros), `tests/fixtures/instrumentos/{cena.json,piano.mid,README.md}` e `tests/instrumentos-fixtures.test.mjs`. Variantes `seca-48000` (768.000 quadros), `seca-44100` (705.600), `silencio-48000` (+24.000) e `cauda-48000` (+192.000, Schroeder RT60 2,5 s). Duas execuções deram os 28 hashes SHA-256 idênticos; WAVs (62 MB) ficam em `~/.cache/jukebox/fixtures-instrumentos`, e o gerador recusa saída dentro do repositório. O teste padrão confere hashes das variantes secas; silêncio/cauda só com `INSTRUMENTOS_FIXTURES_COMPLETO=1` (11/11 em ~6 s).
- [ ] **IN01b — Protocolo e baseline manual.**
  - **Depende de:** IN01a. **Arquivos:** criar `docs/instrumentos-validacao.md`, `scripts/avaliar-instrumentos.mjs`.
  - **Como:** separar material de ajuste/avaliação; registrar baseline de troca manual conhecida, tempo de correção e rejeição válida em mistura difícil. Definir pareamento determinístico de notas e normalização de comparação sem alterar fontes. Executar protocolo ao fim deste plano, sem preencher resultados presumidos.
  - **Pronto quando:** outro ambiente reproduz medidas e ordem de escuta a partir do inventário. **Commit:** `(test) define instrument evaluation and manual baseline`.
  - **Nota:** `docs/instrumentos-validacao.md` e `scripts/avaliar-instrumentos.mjs` com `tests/instrumentos-avaliacao.test.mjs`. Pareamento guloso estável (|Δataque|, |Δduração|, índices) com janela inclusiva de 50 ms; erros de oitava contados à parte; SI-SDR com silêncio por erro absoluto; ordem de escuta Fisher-Yates com seed 20261214. Baselines e rejeição válida estão **pendentes**: nenhum resultado foi presumido. Falta reproduzir as medidas em outro ambiente para fechar a ficha.

### IN02 — Documento e rastreabilidade

- [x] **IN02a — Extensão e validação pura.**
  - **Depende de:** IN01b, ST02 e ST04. **Ler:** `studio/projeto.mjs`, `validacao.mjs` previstos em ST02.
  - **Arquivos:** criar `studio/instrumentos/documento.mjs`, `derivados.mjs`, `tests/instrumentos-documento.test.mjs`.
  - **Como:** implementar envelopes e IDs definidos acima; validar referências, intervalos, DAG e distinção dado ausente/erro estrutural. Preservar extensões futuras em leitura protegida; não armazenar blobs nem estado de jobs no JSON musical.
  - **Testes/pronto quando:** round-trip, ciclo e referência inválida localizados; hashes/revisões mudam somente derivados dependentes. **Commit:** `(feature) define versioned instrument editing documents`.
  - **Nota:** `studio/instrumentos/documento.mjs` (tipos, validação com caminhos, leitura `ausente/suportada/invalida/futura`, chaves proibidas de blob/job/seleção) e `derivados.mjs` (SHA-256 síncrono puro conferido com `node:crypto`, serialização canônica, grafo e detecção de ciclo localizada, invalidação só de dependentes); `tests/instrumentos-documento.test.mjs` e `tests/instrumentos-exemplos.mjs`.
- [x] **IN02b — Salvar análises e correções sem sobrescrever.**
  - **Depende de:** IN02a. **Arquivos:** documento/derivados e repositório ST04; criar `tests/instrumentos-revisoes.test.mjs`.
  - **Como:** incorporar análises como novas tomadas; revisão manual e inferência bruta têm identidades distintas. Atualização de receita não remove áudio publicado. Comandos de extensão passam pelo histórico ST06 quando ele estiver disponível; salvamento usa conflito transacional de ST04.
  - **Testes/pronto quando:** reanalisar e cancelar não apaga notas editadas; abrir sem modelo/banco conserva documento e identifica indisponibilidade. **Commit:** `(feature) preserve instrument analysis and manual revisions`.
  - **Nota:** `studio/instrumentos/revisoes.mjs`: análise nova sempre vira nova tomada; partitura inferida bruta é imutável e a revisão manual é outra partitura (`derivedFromScoreId`); `atualizarReceita` cria receita com `supersedes` e conserva saídas publicadas; `listarIndisponibilidades` só lê. Comando `extensao-instrumentos` integrado a `studio/comandos.mjs` e ao histórico ST06 (desfazer/refazer com `deepEqual`). `tests/instrumentos-revisoes.test.mjs`.

### IN03 — Stems e alinhamento

- [x] **IN03a — Operações de grupo em quadros.**
  - **Depende de:** IN02b, ST06 e ST08. **Arquivos:** criar `studio/instrumentos/alinhamento.mjs`, `tests/instrumentos-alinhamento.test.mjs`.
  - **Como:** escolher origem, converter pela variante ST03 e aplicar deslocamento/padding explícitos. Comprimento comum é união dos intervalos após ajuste. Preservar offsets relativos em cortes de grupo; medir atraso com impulsos conhecidos, sem inferir correção só por nome/duração.
  - **Testes/pronto quando:** soma PCM conhecida coincide até 1e−6 em float; grupos com silêncio e taxas diferentes não acumulam deriva. **Commit:** `(feature) align synchronized instrument stems in project frames`.
  - **Nota:** `studio/instrumentos/alinhamento.mjs` e `tests/instrumentos-alinhamento.test.mjs`. Membro ocupa `[offsetFrames, offsetFrames+lengthFrames)` na linha do grupo, com `trimStartFrames` e `variantKey` (`criarChaveDerivadoPcm`); conversão sempre do valor absoluto por `converterQuadrosEntreTaxas` (1000 cortes 44,1→48 kHz sem deriva; encadeado daria 477 quadros); atraso por correlação direta em janela declarada (O(janela × amostras não nulas), adequado a impulsos; FFT fica para depois). Validação exige que o grupo cubra os membros (`GRUPO_NAO_COBRE_MEMBROS`).
- [x] **IN03b — Importação e revisão visual.**
  - **Depende de:** IN03a. **Arquivos:** criar `studio/instrumentos/comparacao.js`; integrar biblioteca/timeline ST05–08.
  - **Como:** selecionar referência, nomear papéis, deslocar por quadro ou marcador; solo/mudo privados e soma conjunta. Mostrar deriva medida e impedir aceitação como sincronizado quando exceder tolerância. Não esticar automaticamente.
  - **Testes/pronto quando:** salvar/reabrir grupo, remover piano e conservar baixo/percussão; desfazer restaura todas as pistas. **Commit:** `(feature) review and group imported instrument stems`.
  - **Nota:** comandos `inserir-estrutura`/`remover-estrutura` em `studio/comandos.mjs` (inversa exata, recusa de referência pendente); planejador `studio/instrumentos/comparacao.mjs` (importar, deslocar, remover, trocar origem, papel, medir e aceitar, sempre um lote); painel `studio/instrumentos/comparacao.js` na lateral da timeline, com solo e mudo privados (`mudoPrivado` em `plano-audio.mjs`/`transporte.js`, só na escuta). Aceitação recusada sem medição ou com deriva acima de 1 quadro. `tests/instrumentos-comparacao.test.mjs` e caso IN03b em `scripts/validar-studio.mjs` (9/9 no Chromium 145 headless). Sem escuta física nem WebKitGTK; a importação pelo input do editor real não foi exercitada no roteiro.

## Fase 2 — MIDI, síntese e primeira troca

### IN09 — Notas e tempo MIDI

- [x] **IN09a — Parser e mapa temporal.**
  - **Depende de:** IN03 e ST06. **Arquivos:** criar `midi.mjs`, `tempo-midi.mjs`, `notas.mjs` sob `studio/instrumentos/`, `tests/instrumentos-midi.test.mjs`.
  - **Como:** SMF tipo 0/1 com PPQ, seleção de pista/canal, tempos, compassos, note-on/off, velocidade, CC64 e pitch bend; note-on de velocidade zero é note-off. Tempo padrão anterior ao primeiro evento é 500.000 µs/semínima. Integrar segmentos com precisão racional e arredondar só ao converter o instante absoluto para quadros. Preservar eventos não editáveis e bytes originais. Tipo 2 e divisão SMPTE ficam em leitura protegida com explicação, sem conversão silenciosa. Limitar bytes, eventos e varints antes de alocar; registrar tetos no módulo e testes.
  - **Testes/pronto quando:** pausa inicial, andamento variável, acorde, pedal, eventos simultâneos, running status, truncamento e nota sem fechamento geram resultado ou erro explícito. **Commit:** `(feature) parse midi scores with explicit project time conversion`.
  - **Nota:** `studio/instrumentos/midi.mjs` (parser SMF tipo 0/1, limites de bytes/eventos/varints, leitura protegida para tipo 2 e SMPTE), `tempo-midi.mjs` (integração racional em `BigInt`, arredondamento único para quadros), `notas.mjs` e `tests/instrumentos-midi.test.mjs`. Commit `5445ee9`.
- [x] **IN09b — Importar, criar e exportar.**
  - **Depende de:** IN09a. **Arquivos:** MIDI/notas e editor; criar `tests/instrumentos-midi-roundtrip.test.mjs`.
  - **Como:** ancorar primeira nota; criar partitura manual vazia; exportar com mapa/PPQ escolhidos e preservação de eventos compatíveis. Recurso não representável bloqueia exportação ou exige escolha de simplificar, mantendo cópia anterior. Avisar curvas de altura sem faixa de bend conhecida; não presumir semitons. Controles de canal afetam todas as notas daquele canal, não bends independentes por nota.
  - **Testes/pronto quando:** reimportação conserva ataques até um tick MIDI e controles suportados; mudanças de mapa não deslocam áudio sem comando explícito. **Commit:** `(feature) import and export editable midi performances`.
  - **Nota:** `studio/instrumentos/midi-exportar.mjs`, `revisoes.mjs` (`importarMidi`, `criarPartituraVazia`), `notas.mjs`, `documento.mjs` e `tests/instrumentos-midi-roundtrip.test.mjs`. Exportação bloqueia sobreposição no mesmo canal/altura com opção explícita de simplificar. Commit `368acaa`.

### IN13 — Renderizador de instrumentos

- [x] **IN13a — Contrato e experimento de banco.**
  - **Depende de:** IN09 e ST11. **Arquivos:** criar `studio/instrumentos/instrumentos.mjs`, `sintese-plano.mjs`, `docs/instrumentos-bancos.md`, `tests/instrumentos-sintese-plano.test.mjs`.
  - **Como:** compilar notas/controles em vozes com ordem estável, envelopes, latência, cauda e orçamento. Provar sampler WAV pequeno; comparar suporte SF2/SFZ por compatibilidade, licença, tamanho e comportamento offline no WebKitGTK. Registrar decisão e subconjunto antes de escolher dependência; falha de formato avançado não bloqueia sampler básico.
  - **Testes/pronto quando:** acordes, pedal e pitch bend respeitam capacidade declarada; polifonia excedida gera erro reproduzível. **Commit:** `(feature) define deterministic instrument synthesis plans and capabilities`.
  - **Nota:** `studio/instrumentos/instrumentos.mjs`, `sintese-plano.mjs`, `docs/instrumentos-bancos.md` (decisão: sampler WAV próprio sem dependência SF2/SFZ nesta fase) e `tests/instrumentos-sintese-plano.test.mjs`. Polifonia excedida e notas fora da extensão são erros explícitos sem roubo de voz. Commits `10417a6` e `1b6e819` (suporte a revisões manuais).
- [x] **IN13b — Executar, importar banco e ouvir notas.**
  - **Depende de:** IN13a, ST07 e ST11. **Arquivos:** criar `studio/instrumentos/sintese.js`, `bancos.js`, `tests/instrumentos-sintese.test.mjs`; adicionar dependência somente conforme decisão de IN13a.
  - **Como:** banco local por hash, descarte de vozes e buffers, cancelamento e cache por receita. Um plano para contexto privado e offline, sem hardware MIDI. Preparar três timbres de referência: piano, caixa de música e cordas, com origem/direitos registrados. Habilitar banco próprio apenas nos formatos comprovados; voz de teste não conta como validação de timbre realista.
  - **Testes/pronto quando:** mesma frase nos três timbres renderizada offline; banco ausente e notas fora da extensão são explícitos. Medir alinhamento com impulso/ataque de referência e garantir parada de todas as vozes. **Commit:** `(feature) render and audition local instrument banks`.
  - **Nota:** `studio/instrumentos/bancos.js`, `sintese-render.mjs`, `sintese.js`, `timbres-referencia.mjs` (três timbres de referência gerados por código para teste: `piano-teste`, `caixa-de-musica-teste` e `cordas-teste`, sem arquivos de terceiros) e `tests/instrumentos-sintese.test.mjs`. Sem escuta física nem homologação em WebKitGTK (pendente para IN18). Commit `33ef499`.

### IN11 — Piano roll

- [x] **IN11a — Comandos de notas.**
  - **Depende de:** IN09 e IN13. **Arquivos:** notas/documento e histórico ST06; criar `tests/instrumentos-notas.test.mjs`.
  - **Como:** desenhar, mover, apagar, dividir, unir notas compatíveis, transpor, selecionar por altura e editar velocidade/duração. Validar antes do lote e produzir inversa; manter procedência e IDs nas notas editadas. Unir canais/alturas diferentes exige conversão explícita.
  - **Testes/pronto quando:** corrigir oitava, duplicata e nota ausente; desfazer restaura notas e controles sem tocar fonte bruta. **Commit:** `(feature) add reversible instrument note editing commands`.
  - **Nota:** `studio/instrumentos/notas-comandos.mjs`, `revisoes.mjs` e `tests/instrumentos-notas.test.mjs`. Edição de canal preserva ID e procedência (`1b6e819`). Commit `5ad1fa2`.
- [x] **IN11b — Visualização e escuta privada.**
  - **Depende de:** IN11a e ST05. **Arquivos:** criar `studio/instrumentos/piano-roll.js`; editor/CSS do Studio.
  - **Como:** sobrepor notas e waveform disponível, zoom/seleção sincronizados, edição numérica e teclado, loop de frase e escuta de nota via IN13b. Confiança inferida é textual além de cor. Trocar de tela cancela notas de teste; não altera player nem publicação.
  - **Testes/pronto quando:** mesmos comandos por mouse/teclado; salvar/reabrir conserva correções e vista; cancelar gesto não deixa voz tocando. **Commit:** `(feature) add accessible instrument piano roll and private audition`.
  - **Nota:** `studio/instrumentos/piano-roll-geometria.mjs`, `piano-roll-desenho.js`, `piano-roll-dom.js`, `piano-roll.js`, `studio/editor.js`, `studio/timeline.js`, `studio/studio.css`, `tests/instrumentos-piano-roll.test.mjs` e caso `IN11b` em `scripts/validar-studio.mjs` (Chromium 145 headless). Commits `aca089b` e `7dd5e7c`. Sem escuta física nem WebKitGTK.

### IN12 — Interpretação

- [x] **IN12 — Transformações opcionais.**
  - **Depende de:** IN11. **Arquivos:** notas/tempo-midi/piano-roll; criar `tests/instrumentos-interpretacao.test.mjs`.
  - **Como:** quantização com força 0…1 em grade escolhida, filtro de notas curtas, legato, pedal e dinâmica por comandos com prévia. Força zero é identidade. Perfil monofônico aponta acordes; escolher voz principal preserva cópia e lista notas removidas, sem ocultá-las. Não substituir microtempo pela grade durante importação.
  - **Testes/pronto quando:** execução neutra conserva quadros; transformação e inversa reconstituem partitura; seleção parcial não muda notas externas. **Commit:** `(feature) preserve and explicitly transform instrument expression`.
  - **Nota:** domínio puro em `studio/instrumentos/interpretacao.mjs` + `tests/instrumentos-interpretacao.test.mjs` (`f0f2a1a`); painel com prévia visual (fantasmas, removidas riscadas, acordes e faixa de pedal) em `piano-roll-interpretacao.mjs`, `piano-roll-interpretacao.js`, `piano-roll-desenho.js` e `piano-roll.js` (`a1cbe9d`); validado em `tests/instrumentos-piano-roll.test.mjs` e no caso `IN12/IN14` de `scripts/validar-studio.mjs`.

### IN14 — Troca integral e publicação

- [x] **IN14a — Receita aplicada ao acompanhamento.**
  - **Depende de:** IN11, IN12, IN13 e ST12. **Arquivos:** criar `studio/instrumentos/troca.js`; documento/derivados/comandos.
  - **Como:** nova pista com áudio sintetizado, fonte/receita identificadas e estado original preservado. Escolha explícita entre substituir e dobrar; substituição silencia apenas o alvo original na versão editada. Compensar latência medida, não duração do ataque artístico. Comparar volumes com ajuste de monitoração, sem normalização destrutiva.
  - **Testes/pronto quando:** trocar piano por caixa de música sem duplicar melodia; original/resultado/desfazer mantêm sincronismo e fontes. **Commit:** `(feature) replace instrument stems through reversible render recipes`.
  - **Nota:** `studio/instrumentos/troca.mjs`, `troca.js` e `tests/instrumentos-troca.test.mjs` (`82a6203`); painel "Troca de instrumento e receitas" em `studio/instrumentos/piano-roll-troca.js` (`f292678`), com confirmação explícita de clipping (sem normalização). Desvio documentado em `troca.js`: codificação WAV usa PCM16 (`studio/wav.mjs`) por ausência de codificador float/24-bit no Studio.
- [x] **IN14b — Publicação e recuperação sem banco.**
  - **Depende de:** IN14a, ST13; efeitos adicionais exigem ST10. **Arquivos:** troca/publicação ST12 e testes de publicação.
  - **Como:** publicar WAV ou cena pelo catálogo existente; efeitos já impressos não reaplicam. Salvar projeto conserva notas/receita; sem banco oferece religação para nova síntese, mantendo áudio publicado. Falha de quota/render não substitui versão anterior.
  - **Testes/pronto quando:** reiniciar sem processador/banco, tocar faixa/cena/SFX e reabrir edição de notas. **Commit:** `(feature) publish instrument replacements independently of synthesis assets`.
  - **Nota:** `diagnosticarRecuperacao` e `planejarReligacao` em `studio/instrumentos/troca.mjs`, `religar` em `troca.js` e `tests/instrumentos-publicacao.test.mjs` (`d7210a6`); UI de religação e alerta de receita sem banco em `piano-roll-troca.js` (`f292678`, `e1ad57b`). Verificação final da Fase 2: `npm run typecheck` (0 erros), `npm test` (619 aprovados, 0 falhas, 2 pulados intencionalmente), `node scripts/validar-studio.mjs` (11/11 no Chromium 145 headless, 0 erros) e `python3 scripts/validar-webkitgtk.py` (WebKitGTK 2.54.3 nativo sobre `Mesa/dist-desktop/Jukebox` em `?casca=1`: `OfflineAudioContext`, IndexedDB, interpretação, troca, recuperação sem banco e religação aprovados com 0 erros). Escuta auditiva física segue pendente (homologação humana).

## Fase 3 — Pesquisa e processador opcional

### IN04 — Comparação de separadores

- [x] **IN04a — Harness e candidatos fixados.**
  - **Depende de:** IN01. **Arquivos:** criar `scripts/avaliar-separadores.mjs`, entradas em `docs/instrumentos-validacao.md`.
  - **Como:** comparar baseline de quatro fontes e candidato especializado mantido na execução. Demucs é referência histórica, não escolha automática. Fixar versão, hashes dos pesos, parâmetros e ambiente; manter instalações/outputs fora da cópia desktop. Registrar licença de código, pesos e redistribuição separadamente. Proibir normalização independente oculta dos stems; registrar ganho aplicado para comparação/soma.
  - **Pronto quando:** um comando reproduz tempo por minuto, disco, pico RAM/VRAM e saída por alvo. Sem GPU, medir CPU e marcar GPU não testada. **Commit:** `(test) add reproducible source separation benchmark harness`.
  - **Nota:** `scripts/avaliar-separadores.mjs` (Node ESM puro, `// @ts-check`), `tests/instrumentos-separadores-harness.test.mjs` (9/9 aprovados) e seção 8 em `docs/instrumentos-validacao.md`. Catálogo fixado com `htdemucs-4stems` (referência histórica arquivada), `audio-separator-bs-roformer` (especializado mantido) e `controle-identidade` (piso determinístico sem pesos), com licenças de código, pesos e redistribuição registradas separadamente. Normalização oculta proibida; saída recusada dentro de `Jukebox/` (padrão `~/.cache/jukebox/bench-separadores`).
- [ ] **IN04b — Decisão por instrumento.**
  - **Depende de:** IN04a. **Arquivos:** relatório de validação e inventário de capacidades proposto.
  - **Como:** avaliar isolamento, fundo e resíduos contra IN01, no material reservado; ouvir vazamento e artefatos. Não usar soma por subtração como prova de isolamento. Aprovar só alvos que atendam ao protocolo; registrar recusa e manter modo experimental quando necessário. Escolher candidato por qualidade e custo medidos, sem prometer piano por suportar baixo.
  - **Pronto quando:** decisão por alvo tem amostras, medidas, tempo de correção e limites; pode aprovar nenhum. **Commit:** `(docs) record source separation quality and deployment decisions`.
  - **Nota (15/12/2026):** caixa reaberta na revisão. As medidas registradas cobrem só o piso `controle-identidade`; nenhum separador real foi executado, e a ficha exige ouvir vazamento e artefatos. A decisão negativa vale como estado atual (nenhum alvo aprovado), mas o marco fecha só com a escuta e um candidato real medido.
  - **Nota:** seção 9 em `docs/instrumentos-validacao.md`. Executado `node scripts/avaliar-separadores.mjs --candidato controle-identidade` em Linux x64, Node v22.23.4, 16 CPUs, GPU `nao-testada`: `126385,8 ms` total (`31335,3 ms/min`), pico RAM `334,36 MB`, disco `23464 bytes`, SI-SDR piso em `seca-48000` (compassos 5-8 reservados) de `-7,66 dB` (piano), `-3,05 dB` (baixo), `-7,60 dB` (bateria) e `-4,81 dB` (sobreposição), com resíduo RMS `0,000000`. Decisão honesta registrada: **nenhum alvo aprovado para uso padrão** nesta etapa (todos permanecem `nao-aprovado` até instalação local consentida de pesos e escuta humana cega).

### IN05 — Processo auxiliar

- [x] **IN05a — Prova de transporte e empacotamento.**
  - **Depende de:** IN04 e IN02. **Ler:** build desktop da Mesa e rotas de `server.js`.
  - **Arquivos:** cliente `studio/instrumentos/processador.js` com backend fictício; relatório `docs/instrumentos-processador.md`. Mudanças nativas necessárias viram ficha própria no repositório da Mesa, antes da implementação desse backend.
  - **Como:** provar descoberta de capacidades, handshake, registro de mídia e job mínimo por ponte nativa ou loopback autenticado. Comparar navegador e desktop estático; validar CSP/origem quando aplicável. Medir transferência de fonte grande sem duplicação integral no JS. Decidir transporte, local dos dados e mecanismo de execução antes de IN05b/IN06.
  - **Pronto quando:** contrato cliente é testável sem instalar modelo; decisão mostra limites e arquivos externos envolvidos. Não anunciar backend completo a partir do mock. **Commit:** `(docs) specify optional instrument processor transport and packaging`.
  - **Nota:** `studio/instrumentos/processador.js` (`criarClienteProcessadorMock`, `criarClienteProcessadorHttp`, `criarClienteIndisponivel`, SHA-256 incremental O(1), upload em chunks via `blob.slice()`), `docs/instrumentos-processador.md` (decisão por loopback HTTP autenticado em `127.0.0.1` com token Bearer, allowlist de `Origin`/operações e dados fora de `Jukebox/` em `$XDG_DATA_HOME/jukebox-processador`; especificação de ficha futura na Mesa para inicialização nativa). Medição real de streaming de 32 MiB em 32 chunks de 1 MiB (`577,6 ms`, maior chunk JS `1,00 MiB`, `heapUsed +2,54 MiB`, SHA-256 conferido em disco).
- [x] **IN05b — Instalação e ciclo de vida.**
  - **Depende de:** IN05a. **Arquivos:** adaptador/instalador no local aprovado por IN05a, cliente e teste de integração isolado.
  - **Como:** instalação consentida, versões fixadas, hashes, atualização com rollback e remoção preservando publicações. Capacidades não disponíveis ficam desabilitadas, com importação manual funcional. Não pôr Python/pesos/cache em `Jukebox/`; instalação limpa não presume dependências globais.
  - **Testes/pronto quando:** CPU sem internet após instalação, modelo ausente/corrompido, update falho e desinstalação com áudio publicado íntegro. Registrar ambientes suportados; não declarar todos por testar um. **Commit:** `(feature) manage optional local instrument processor lifecycle`.
  - **Nota:** domínio puro `studio/instrumentos/instalador.mjs` (apenas `linux-x64-cpu` declarado como suportado, recusa de caminhos em `Jukebox/` e sobreposição com publicações), processo auxiliar loopback local `scripts/processador-instrumentos.mjs` (Node ESM puro sem dependências externas) e `tests/instrumentos-processador.test.mjs` (8/8 aprovados cobrindo instalação offline consentida, rollback de update corrompido, detecção de modelo ausente/corrompido, desinstalação preservando publicações e modo degradado sem processador).

### IN06 — Fila e cache

- [x] **IN06a — Jobs e cancelamento.**
  - **Depende de:** IN05 e IN02. **Arquivos:** criar `studio/instrumentos/jobs.mjs`, cliente e `tests/instrumentos-jobs.test.mjs`; backend definido em IN05.
  - **Como:** máquina de estados, token por tentativa, fila de um job, IDs opacos e erro estruturado. Cancelar confirma pedido e reconcilia até estado terminal; parar processo auxiliar não para a sessão. Reinício recupera estado conhecido ou classifica resultado incerto, nunca como sucesso presumido.
  - **Testes/pronto quando:** completar depois de cancelar, repetir pedido, perder conexão e reiniciar não cadastram resultado duas vezes nem aceitam parcial. **Commit:** `(feature) queue and cancel optional instrument processing jobs`.
  - **Nota:** `studio/instrumentos/jobs.mjs` (máquina de estados `queued/running/cancelling/cancelled/failed/completed/uncertain`, fila `maxConcurrent = 1`, `attemptToken`, `idempotencyKey`, rejeição de conclusão tardia e de resultado parcial, reconciliação pós-reinício e cadastro único) e `tests/instrumentos-jobs.test.mjs` (7/7 aprovados, incluindo integração ponta a ponta com `scripts/processador-instrumentos.mjs` + `criarClienteProcessadorHttp` + `criarCacheResultados`).
- [x] **IN06b — Resultados e cache verificáveis.**
  - **Depende de:** IN06a. **Arquivos:** criar `studio/instrumentos/cache.js`; derivados e testes.
  - **Como:** chave inclui conteúdo, intervalo/contexto, modelo/pesos/parâmetros/versão; staging privado, validação e publicação atômica no backend. Cliente verifica inventário/hashes antes de criar tomada. Limpeza conserva resultados aceitos necessários à edição e publicações; cache pode desaparecer sem perder correções.
  - **Testes/pronto quando:** repetir reutiliza resultado; alteração de modelo invalida cache; disco cheio, hash errado e arquivo incompleto não viram tomada válida. **Commit:** `(feature) validate and cache instrument processor results`.
  - **Nota:** `studio/instrumentos/cache.js` (`calcularChaveCacheProcessador` sobre `derivados.mjs`, `validarInventarioResultado`, staging privado + publicação atômica, `DISCO_CHEIO` para `ENOSPC`/`QuotaExceededError`, `converterParaTomadaVerificada`, limpeza LRU preservando tomadas aceitas e publicações e `esvaziarCacheVolatil`) e `tests/instrumentos-cache.test.mjs` (5/5 aprovados). Verificação final da Fase 3: `npm run typecheck` (0 erros) e `npm test` (648 aprovados, 0 falhas, 2 pulados intencionalmente).

## Fase 4 — Separação, revisão e troca regional

### IN07 — Amostra antes do arquivo inteiro

- [x] **IN07a — Planejar trecho e contexto.**
  - **Depende de:** IN06 e IN03. **Arquivos:** criar `studio/instrumentos/separacao.mjs`, `tests/instrumentos-separacao.test.mjs`.
  - **Como:** seleção inicial 10–30 s, margens conforme modelo, coordenadas origem/projeto declaradas. Modelo fornece tamanho/janela/overlap; montagem remove contexto e compensa atraso validado. Retorno tem mesma origem, taxa e quadros do intervalo final; rejeitar conversão estéreo→mono não declarada.
  - **Testes/pronto quando:** seleção no início/fim, silêncio inicial e nota em emenda; erro acima de um quadro após compensação impede aceitação do grupo. **Commit:** `(feature) plan bounded instrument separation previews`.
  - **Nota:** `studio/instrumentos/separacao.mjs` (`planejarAmostraSeparacao` 10–30 s com clamping nas bordas e coordenadas origem/projeto, `montarSaidaSeparacao` rejeitando estéreo→mono não declarada via `CONVERSAO_CANAIS_NAO_DECLARADA`, `validarAlinhamentoGrupoSeparacao` bloqueando `|erro| > 1` quadro) e `tests/instrumentos-separacao.test.mjs` (10/10 aprovados).
- [x] **IN07b — Executar amostra e ampliar.**
  - **Depende de:** IN07a. **Arquivos:** cliente/comparação/separação e integração de jobs.
  - **Como:** mostrar alvo suportado, estimativa baseada no equipamento e progresso por etapas reais. Só ampliar ao arquivo completo após escuta e escolha do mestre; usar janelas sobrepostas no processador, com política fixada no adaptador. Resultado grande continua sujeito às guardas do Studio; preparar versão menor quando necessário.
  - **Pronto quando:** cancelar/repetir/ampliar não muda o original nem publica automaticamente; saída volta ao quadro correto. **Commit:** `(feature) run reviewed separation previews before full processing`.
  - **Nota:** `estimarCustoSeparacao`, `planejarAmpliacaoCompleta` (`AMPLIACAO_SEM_REVISAO`, guardas ST03 com sugestão de trecho menor) e `combinarJanelasSobrepostas` (`hann-overlap-add` e `crossfade-linear`) em `studio/instrumentos/separacao.mjs`; adaptador `studio/instrumentos/separacao-execucao.js` (`criarExecutorSeparacao` ligando `processador.js`, `jobs.mjs` e `cache.js` com progresso por etapas reais, sem alterar fonte original nem publicar automaticamente). Validado em `tests/instrumentos-separacao.test.mjs`.

### IN08 — Revisão da separação

- [x] **IN08a — Comparação sincronizada.**
  - **Depende de:** IN07 e ST08. **Arquivos:** comparação/separação e `tests/instrumentos-comparacao.test.mjs`.
  - **Como:** original, alvo, fundo e soma usam transporte privado comum e volume comparável; mostrar resíduo. Fundo pode ser soma dos demais canais ou mistura menos alvo alinhado, com modo registrado. Medir ganho/atraso antes da subtração; não chamar cancelamento de sinal de qualidade de separação.
  - **Pronto quando:** fixture com vazamento e outra com perda de fundo deixam diferença audível/localizável; escolher modo não altera bytes originais. **Commit:** `(feature) compare separated targets and reconstruction residuals`.
  - **Nota:** `studio/instrumentos/revisao-separacao.mjs` (`estimarGanhoEAtraso`, `montarComparacaoSeparacao` nos modos `soma-canais` e `subtracao-alinhada` sem mutar buffers originais, `normalizacaoMonitoracao`, `residuo`, `AVISO_CANCELAMENTO_QUALIDADE` e `diagnosticarDiferencasPorJanela` localizando vazamento e perda de fundo). Validado em `tests/instrumentos-comparacao.test.mjs` (18/18 aprovados).
- [x] **IN08b — Aceitação e reparos.**
  - **Depende de:** IN08a e ST06. **Arquivos:** comparação/troca/documento e comandos.
  - **Como:** atenuação parcial, reparo por região, fades e importação de canal melhor; salvar como camada, aprovar tomada ou recusar. Reparo cria nova revisão; não sobrescrever tomada inferida nem notas corrigidas.
  - **Testes/pronto quando:** desfazer restaura grupo e avaliação; recusa conserva projeto anterior e não instala alvos como aprovados globalmente. **Commit:** `(feature) review and repair instrument separation takes`.
  - **Nota:** `planejarReparoSeparacao` (`atenuacao-parcial`, `reparo-regiao` com fades e `importar-canal-melhor`, criando nova camada/tomada `origin: 'manual'` sem sobrescrever tomada inferida nem notas) e `planejarAvaliacaoTomada` (`aceita`/`rejeitada` estritamente local no projeto, `escopoGlobal: false`, com `direta`/`inversa` exatas para o histórico ST06) em `studio/instrumentos/revisao-separacao.mjs`, cobertos em `tests/instrumentos-comparacao.test.mjs`.

### IN10 — Transcrição

- [x] **IN10a — Benchmark de notas.**
  - **Depende de:** IN06, IN09 e IN01. **Arquivos:** criar `studio/instrumentos/transcricao.mjs`, `scripts/avaliar-transcricao.mjs`; relatório.
  - **Como:** comparar via mesmo protocolo método melódico e polifônico, incluindo Basic Pitch como candidato. Fixar modelo/runtime e medir notas, oitavas, ataques e tempo de correção. Não requerer separação automática para canal manual limpo. Definir contrato de bends/confiança disponíveis, sem inventar valores ausentes.
  - **Pronto quando:** decisão reproduzível por material, inclusive silêncio e acorde/pedal; backend só é habilitado se suportar custo e formato esperados. **Commit:** `(test) benchmark instrument transcription against known notes`.
  - **Nota:** `studio/instrumentos/transcricao.mjs` (`CANDIDATOS_TRANSCRICAO` com `yin-pyin-monofonico`, `basic-pitch` 0.4.0 Apache-2.0 e `controle-canal-limpo`, contrato estrito de `confidence`/`pitchBend` sem inventar valores ausentes), `scripts/avaliar-transcricao.mjs` (recusa saída em `Jukebox/`, avalia `silencio`, `baixo` e `piano` em `cena.json` via `parearNotas`) e `docs/instrumentos-transcricao.md`. Backends neurais permanecem bloqueados (`ausente-localmente`) até instalação local e medição real; canal manual limpo não exige separação automática.
- [x] **IN10b — Incorporar e conciliar correções.**
  - **Depende de:** IN10a e IN11. **Arquivos:** transcrição/notas/piano-roll e `tests/instrumentos-transcricao.test.mjs`.
  - **Como:** manter saída bruta, parâmetros e versão; mapear tempos absolutos para quadros. Nova transcrição de região gera candidata e diferenças; usuário escolhe manter manual, substituir região ou nova tomada. Não mesclar por altura/tempo apagando IDs manualmente corrigidos.
  - **Testes/pronto quando:** ataques nas bordas, nota atravessando seleção, revisão manual e cancelamento conservam dados; silêncio não gera sequência espúria aceita sem revisão. **Commit:** `(feature) merge reviewed transcription candidates without losing edits`.
  - **Nota:** `normalizarSaidaTranscricao`, `compararCandidataComPartitura` e `conciliarTranscricao` (`manter-manual`, `substituir-regiao` preservando IDs externos e notas de borda, `nova-tomada`, bloqueio `SILENCIO_REQUER_REVISAO` para notas espúrias em silêncio) em `studio/instrumentos/transcricao.mjs` e `tests/instrumentos-transcricao.test.mjs` (7/7 aprovados).

### IN15 — Substituição parcial

- [x] **IN15a — Limites e notas que atravessam a seleção.**
  - **Depende de:** IN14 e ST06; IN08/IN10 somente quando a origem for automática. **Arquivos:** troca/notas/separação e `tests/instrumentos-regiao.test.mjs`.
  - **Como:** calcular nota ativa antes do início, pedal e cauda após fim; mostrar margem efetiva antes de aplicar. Trocar trecho de stem limpo funciona sem modelo. Isolar nota de acorde misturado pode afetar acorde inteiro; exigir escolha de ampliar ou recusar.
  - **Testes/pronto quando:** trocar compassos 5–8 preserva áudio seco fora da região+margens; desfazer restaura fonte e receita. **Commit:** `(feature) bound partial instrument replacements and note tails`.
  - **Nota:** `calcularLimitesRegiao` (notas que cruzam bordas, pedal CC64 na entrada/saída, cauda e fades na margem efetiva; `ACORDE_MISTURADO_EXIGE_ESCOLHA` para `ampliar-acorde`/`recusar`; `stem-limpo` sem modelo) e `comporAudioRegional` (áudio seco preservado bit-a-bit fora da região+margens) em `studio/instrumentos/regiao.mjs`, testados em `tests/instrumentos-regiao.test.mjs` (7/7 aprovados).
- [x] **IN15b — Aplicar com comparação e publicação.**
  - **Depende de:** IN15a e IN10 para o caminho transcrito. **Arquivos:** troca/comparação/publicação; testes de troca.
  - **Como:** ouvir bordas em loop, ajustar fades, comparar original e resultado sem duplicação da parte; registrar tomada e margens na receita. Publicar só depois de validar alinhamento e mídia, pelo fluxo ST12–13.
  - **Pronto quando:** nota sustentada e pedal atravessam bordas sem corte técnico não declarado; troca regional manual e automática têm evidências separadas. **Commit:** `(feature) review and publish regional instrument replacements`.
  - **Nota:** `criarLoopsBordas`, `planejarTrocaRegional` (lote reversível dividindo clipe do alvo em antes/depois sem duplicação, aplicando fades e registrando tomada/margens/origem na receita) e `validarPublicacaoRegional` (bloqueia alinhamento > 1 quadro ou mídia ausente e separa evidência `manual` vs `automatica`) em `studio/instrumentos/regiao.mjs` e `tests/instrumentos-regiao.test.mjs`. Verificação final da Fase 4: `npm run typecheck` (0 erros) e `npm test` (676 aprovados, 0 falhas, 2 pulados intencionalmente).

## Fase 5 — Casos difíceis e homologação

### IN16 — Bateria

- [x] **IN16a — Ataques e mapa de peças.**
  - **Depende de:** IN10, IN11 e IN13. **Arquivos:** criar `studio/instrumentos/bateria.mjs`, `tests/instrumentos-bateria.test.mjs`.
  - **Como:** detectar ataques e mapear bumbo/caixa/pratos com revisão; não interpretar altura estimada como identidade confiável da peça. Parâmetros de sensibilidade e tolerância de duplicação entram na receita; manter intensidade e microtempo.
  - **Pronto quando:** batidas próximas/fracas e duplicatas são localizáveis e corrigíveis, sem descarte silencioso. **Commit:** `(feature) model reviewed drum attacks and kit mappings`.
  - **Nota:** `studio/instrumentos/bateria.mjs` (`PECAS_KIT`, `MAPA_GM_BATERIA`, `detectarAtaquesBateria` com `identidadePorAlturaConfiavel: false`, `requerRevisao: true`, sem descarte silencioso de batidas fracas ou duplicatas suspeitas, `revisarAtaquesBateria` e `converterAtaquesParaPartitura` no canal 9 GM) e `tests/instrumentos-bateria.test.mjs` (6/6 aprovados).
- [x] **IN16b — Troca de kit em contexto.**
  - **Depende de:** IN16a e IN15. **Arquivos:** bateria/piano-roll/troca; testes e inventário de escuta.
  - **Como:** render por peças; original/novo/soma comparáveis. Se não houver acompanhamento sem peça antiga, oferecer reforço identificado, sem prometer remoção. Desfazer troca de uma peça conserva demais ataques.
  - **Pronto quando:** andamento e dinâmica preservados em fixture; evidência distingue substituição de reforço. **Commit:** `(feature) replace or reinforce reviewed drum parts`.
  - **Nota:** `compararKitEmContexto` e `planejarTrocaKitBateria` em `studio/instrumentos/bateria.mjs`: recusa `substituicao` sem acompanhamento limpo (`SEM_ACOMPANHAMENTO_LIMPO`, sugerindo `reforco` sem prometer remoção), registra `modoKit`, `pecaAlvo`, `sensibilidade` e `toleranciaDuplicacaoMs` na receita em lote reversível (desfazer uma peça conserva demais ataques e peças), cobertos em `tests/instrumentos-bateria.test.mjs`.

### IN17 — Articulações

- [x] **IN17 — Perfis explícitos de destino.**
  - **Depende de:** IN12, IN13 e IN14. **Arquivos:** criar `studio/instrumentos/articulacao.mjs`, testes; catálogo e piano-roll.
  - **Como:** extensão, respiração, ataque lento, legato, vibrato e bend são capacidades/perfis editáveis. Aplicar transformação reversível por frase; respiração artificial não apaga notas sem prévia. Dobrar linha cria nova receita/pista, sem substituir original.
  - **Testes/pronto quando:** piano→cordas e baixo→sintetizador com registro de limites; perfil neutro conserva notas/controles e retorna por desfazer. **Commit:** `(feature) adapt instrument articulations through reversible profiles`.
  - **Nota:** `studio/instrumentos/articulacao.mjs` (`PERFIS_ARTICULACAO`: `neutro`, `cordas`, `sintetizador-baixo`, `sopro`; `planejarAdaptacaoArticulacao` com registro de limites/transposição por oitava sem descarte, `RESPIRACAO_REQUER_PREVIA` antes de encurtar frases longas, ataque lento, legato, vibrato CC1 e glide via pitch-bend; `aplicarAdaptacaoArticulacaoReversivel` com suporte a `dobrarLinha: true` criando partitura/receita independentes) e `tests/instrumentos-articulacao.test.mjs` (10/10 aprovados).

### IN18 — Homologação e entrega

- [ ] **IN18a — Ensaios técnicos e musicais.**
  - **Depende de:** IN14–17, IN04–08 e IN10 para avaliar automação completa; ST14 para transporte do projeto. **Arquivos:** relatório, harness e fixtures.
  - **Como:** repetir material reservado em CPU e GPU quando disponível; registrar qualidade, RAM/VRAM/disco, tempo e trabalho manual. Executar o protocolo abaixo e testar ausência de modelo/banco, quota e cancelamento. Se nenhum alvo automático passar, manter experimental e documentar caminho manual aprovado separadamente.
  - **Pronto quando:** evidências reais por alvo, não um percentual genérico de confiança; publicação estéreo e stems para MA02 disponíveis e verificados. **Commit:** `(test) validate instrument workflows and offline publication`.
  - **Nota (15/12/2026):** caixa reaberta na revisão. A parte técnica do harness passou, mas a parte musical (escuta cega com pelo menos 3 ouvintes e avaliação por alvo real) não foi feita. Fica para a conferência do usuário (ST20 do [Studio](studio.md)).
  - **Nota:** `scripts/homologar-instrumentos.mjs` e `tests/instrumentos-homologacao.test.mjs` (2/2 aprovados). Execução real de `node scripts/homologar-instrumentos.mjs` em Linux x64 CPU: integridade/sincronismo OK (`erro: 0`), robustez OK (modelo/banco ausentes, `DISCO_CHEIO`, hash errado, cancelamento tardio e reinício `uncertain`), publicação independente estéreo + stems MA02 OK; GPU marcada `nao-testada`, alvos automáticos mantidos `experimental-bloqueado` (`0` aprovados para uso padrão) e escuta musical humana marcada `pendente-escuta-humana` (`>= 3` ouvintes, mediana 4/5).
- [x] **IN18b — Tutorial e limites.**
  - **Depende de:** IN18a. **Arquivos:** tutorial em `docs/`, este plano, `README.md` e inventário de suporte.
  - **Como:** documentar troca, reforço, rejeição, recuperação, instalação/remoção e direitos dos bancos escolhidos. Registrar suporte por ambiente/instrumento e critérios não atingidos. Nenhuma capacidade experimental vira padrão apenas por concluir interface.
  - **Pronto quando:** roteiro comum reproduzível sem consultar código; typecheck/testes, validações reais e preparação desktop registrados. **Commit:** `(docs) document verified instrument replacement workflows`.
  - **Nota:** `docs/instrumentos-tutorial.md` (6 roteiros reproduzíveis sem consulta a código, direitos dos bancos de referência, inventário de suporte por ambiente/instrumento e critérios pendentes). Verificação final da Fase 5: `node scripts/homologar-instrumentos.mjs` (OK), `npm run typecheck` (0 erros), `npm test` (694 aprovados, 0 falhas, 2 pulados intencionalmente) e `npm --prefix Mesa run desktop:prep` (OK).

## Protocolo comum de validação

| Etapa | Medição | Decisão |
| --- | --- | --- |
| Integridade e sincronismo | Hash, quadros, taxa, canais, impulsos e deriva final | Reprovar grupo com comprimentos divergentes ou erro técnico acima de um quadro após compensação. |
| Separação | Alvo/fundo contra referência, SI-SDR quando aplicável, resíduo e escuta | Avaliar por alvo; soma perfeita não comprova isolamento. Silêncio usa erro absoluto, não razão indefinida. |
| Transcrição | Pareamento um-a-um por altura/ataque com janela inicial de 50 ms; precisão, cobertura, duração, oitava e tempo manual | Fixar desempate no harness; reportar curvas/pedal separadamente e medir se automação economiza correção. |
| Substituição | Escuta aleatória com volume equivalente, com/sem fundo, fones/caixas | Metas iniciais propostas: mediana 4/5 em inteligibilidade, melodia, dinâmica, resíduos e naturalidade por alvo, pelo menos três ouvintes. Sem ouvintes suficientes, resultado musical fica pendente. |
| Robustez | Quota/disco, conexão perdida, hash errado, fonte/banco/modelo ausente, job tardio e reinício | Projeto/correções/publicação anterior íntegros; resultado parcial nunca entra como válido. |
| Sessão e portabilidade | Studio fechado, processador removido, outro perfil e pacote ST14 | Publicação toca; autoria sem banco identifica dependência sem perder notas ou receita. |

## Registro de execução e limites

Adicionar **Nota:** por ficha com arquivos reais, versões, comandos/resultados, escutas e desvios. Testes puros em `tests/*.test.mjs`; modelos e benchmarks são comandos separados, sem downloads no `npm test`. Dublês não comprovam qualidade musical ou instalação limpa.

Este plano não inclui processamento remoto, conversão neural direta de timbre, suporte universal de SF2/SFZ ou isolamento garantido de qualquer instrumento. Recursos avançados dependem das decisões documentadas nos experimentos, sem bloquear a primeira troca manual.
