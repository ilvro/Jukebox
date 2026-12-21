# Tutorial do Jukebox Studio

[Plano do Studio](studio.md) · [Relatório de validação](studio-validacao.md) · [Planos do Jukebox](README.md)

Guia prático para montar trilhas, ouvir em prévia privada, publicar áudio independente na biblioteca e transportar projetos no **Jukebox Studio**, sem precisar consultar o código-fonte.

> **Estado atual:** as Fases 1–5 do Studio estão implementadas em código, cobertas por **394 testes unitários** (`npm test`), **0 erros de tipo** (`npm run typecheck`) e **8/8 verificações reais em Chromium headless** ([`docs/studio-validacao.md`](studio-validacao.md)). A homologação final ainda aguarda **escuta auditiva real em dispositivo físico**, execução nativa no app desktop **Mesa/WebKitGTK** (`desktop:prep`) e **sessão contínua de 30 minutos**.

---

## 1. Abrir e fechar o Studio

- **No Jukebox local (`/`) ou na casca da Mesa (`/?casca=1`):** clique no botão **Studio** na barra superior (ou acione a ação **Studio** na casca).
- O Studio abre como uma superfície dedicada sobre a mesma página, **sem recarregar o documento** e **sem desmontar a biblioteca nem a cena configurada**.
- **Boot leve:** quem nunca abriu o Studio não carrega os módulos do editor nem cria o banco `jukebox-studio-v1` no IndexedDB.
- **Fechar:** clique em **Voltar à biblioteca** ou pressione **`Escape`** (fora de diálogos e campos de texto). Se houver edições não salvas, o Studio pergunta se você quer **ficar**, **descartar apenas as não salvas** ou **salvar e sair**.
- Ao voltar à biblioteca, suas cenas, faixas, volumes e foco no botão de origem são preservados.

---

## 2. Atalhos de teclado

Enquanto o Studio estiver aberto, os atalhos globais da biblioteca (**`1`–`9`** para SFX, **`Ctrl+K`** / **`/`** para busca rápida e **`Escape`** de popups da biblioteca) ficam **isolados** e não disparam na sessão. Comandos externos vindos da Mesa (como parada da sessão) continuam atendidos.

| Contexto | Atalho | Ação |
| --- | --- | --- |
| Studio (fora de campos de texto) | `Escape` | Fecha o Studio e volta à biblioteca (ou cancela gesto ativo na timeline). |
| Studio (fora de campos/botões) | `Espaço` | Tocar / pausar a prévia privada. |
| Studio (fora de campos de texto) | `Ctrl+Z` / `Cmd+Z` | Desfazer último comando (arrastos contam como um passo). |
| Studio (fora de campos de texto) | `Ctrl+Shift+Z` / `Ctrl+Y` | Refazer. |
| Timeline | `Setas (← → ↑ ↓)` | Navegar entre clipes e pistas. |
| Timeline | `Alt+←` / `Alt+→` | Mover clipes selecionados por passo da régua. |
| Timeline | `S` | Dividir clipe selecionado na posição do playhead. |
| Timeline | `Ctrl+D` / `Cmd+D` | Duplicar seleção. |
| Timeline | `Delete` / `Backspace` | Excluir clipes (ou pontos de automação) selecionados. |
| Timeline | `+` / `=` e `-` | Aumentar / diminuir zoom horizontal no centro. |
| Timeline | `0` | Ajustar zoom para caber o projeto inteiro. |
| Timeline | `Home` / `End` | Ir ao início (`0`) ou ao fim dos clipes. |
| Timeline | `PageUp` / `PageDown` | Rolar a janela visível para trás / frente. |
| Timeline (ponto de automação focado) | `← → ↑ ↓` (`Shift` = passo maior) | Mover ponto de automação no tempo e no valor. |
| Timeline (mouse) | `Ctrl` + roda / `Shift` + roda | Zoom horizontal / rolagem horizontal. |

---

## 3. Escuta privada e escuta simultânea

- **Silencioso ao abrir:** abrir o Studio, importar fontes ou editar clipes não cria `AudioContext` nem emite som. O contexto privado nasce apenas quando você clica em **Ouvir** (ou aperta `Espaço`).
- **Isolamento do barramento da sessão:** a prévia do Studio usa um `AudioContext` próprio e **nunca** passa pelo contexto compartilhado (`mixing/audio-context.js`), volume mestre, gravação ou transmissão da sessão.
- **Quando há sessão ativa na biblioteca:** se alguma faixa estiver tocando na biblioteca, o Studio **não para nem reduz** a sessão automaticamente. Ele exibe uma escolha explícita: **cancelar** ou **ouvir simultaneamente** (com aviso de que ambos sairão no mesmo dispositivo físico de áudio).
- Ao fechar o Studio, todas as fontes de prévia são paradas, agendamentos são cancelados e o contexto privado é fechado — sem afetar a sessão da biblioteca.

---

## 4. Salvar projeto vs. Publicar áudio

É fundamental distinguir os dois conceitos:

| Ação | Onde grava | Efeito na biblioteca / player |
| --- | --- | --- |
| **Salvar projeto** (manual ou autosave após 1 s ocioso) | Revisão imutável no banco `jukebox-studio-v1` (IndexedDB), com ponteiro atômico por revisão. | **Nenhum.** Salvar o projeto não altera faixas, SFX nem cenas da biblioteca. |
| **Publicar áudio** (Faixa, SFX ou Cena) | Congela a revisão, renderiza WAV PCM 16-bit verificado por SHA-256 em `publications` e integra à biblioteca. | Disponível no player/catálogo **mesmo após reiniciar o Jukebox/desktop sem servidor e com o Studio fechado**. |

- **Publicações são independentes do projeto:** editar ou apagar o rascunho do projeto depois não quebra uma publicação já concluída.
- **Confirmação antes de publicar:** o diálogo mostra nome, destino (`faixa`, `sfx` ou `cena`), formato (`WAV 16-bit`), taxa (`48 kHz`), duração, tamanho estimado, revisão congelada e pré-análise de pico/clipping. Se houver saturação (*clipping*), o WAV só é gerado mediante confirmação explícita.
- **Versões em uso:** se você publicar uma nova versão de um item que está tocando no momento, a troca fica pendente até confirmação ou até a faixa parar.

---

## 5. Efeitos de pista e políticas de cauda

Na V1, a cadeia de efeitos por pista roda depois de ganho/pan e antes dos grupos, usando o mesmo grafo na prévia e no render offline:

- **Habilitados (prévia e render offline):**
  - **`lowpass`** — filtro passa-baixas em cascata (`frequency` em Hz, `Q` em dB).
  - **`highpass`** — filtro passa-altas em cascata (`frequency` em Hz, `Q` em dB).
  - **`echo`** — eco estéreo com atraso em quadros inteiros (`delayTime`, `feedback` limitado a `0,95`, `wet`, `dry`, `lowpass`, `stereoWidth`).
- **Bloqueados com motivo explícito:**
  - **`reverb`** — o Studio já tem impulso determinístico, mas a normalização do `ConvolverNode` varia por navegador e ainda não foi homologada em escuta real/WebKitGTK.
  - **`tremolo`** — fase do LFO não determinística entre busca e render.
  - **`loop` / `smoothLoop`** — controlam regiões do player; no Studio o loop pertence ao transporte.
  - **`speed`, `pitchShift`, `reverse`, `nightcore`, `hell`** — alteram duração/posição da fonte e aguardam política própria de pré-render.
  - Se um documento contiver efeito bloqueado ativo, o render é recusado listando pista, efeito e motivo, oferecendo desativar (bypass em lote) ou cancelar.
- **Políticas de cauda no render:**
  - **`corte-exato`** (padrão): corta exatamente no quadro final da seleção (ideal para loops exatos).
  - **`preservar-cauda`**: estende a saída para capturar a cauda dos efeitos até −60 dB, com **teto de 30 s** (quando truncada, o diálogo informa a nova duração e o aviso de truncagem).

---

## 6. Quota, conflitos e erros de armazenamento

- **Sem descarte silencioso:** o Studio nunca apaga projetos ou mídias antigos automaticamente para abrir espaço.
- **Revisão anterior íntegra:** o ponteiro do projeto só avança após confirmação da transação (`tx.oncomplete`). Se uma gravação for abortada ou falhar no meio, a revisão anterior permanece intacta.
- **Duas abas abertas:** se outra aba salvou uma revisão mais nova do mesmo projeto, a gravação recebe conflito explícito (`CONFLITO_REVISAO`) em vez de sobrescrever silenciosamente, oferecendo recarregar ou salvar cópia.
- **Quota esgotada:** em caso de erro de cota do navegador, o estado atual é preservado em memória, a revisão anterior no IndexedDB continua intacta e o Studio oferece **exportação de emergência** (backup JSON + mídias).

---

## 7. Fontes ausentes e religação por SHA-256

- Se o cache/blob de uma fonte sumir do IndexedDB, o projeto **ainda abre em modo parcial** (`aberturaParcial`): você pode inspecionar a timeline, editar e religar, mas o **render e a publicação ficam bloqueados** até todas as fontes obrigatórias voltarem.
- **Religação estrita por hash:** ao fornecer o arquivo local para religar uma fonte ausente, o Studio calcula o **SHA-256 dos bytes**:
  - Arquivo com o **mesmo nome**, mas conteúdo diferente → **recusado** (`HASH_INCOMPATIVEL`), sem corromper o projeto.
  - Arquivo com **outro nome**, mas bytes idênticos → **aceito**, hidratado e persistido novamente, liberando o render.

---

## 8. Cópia de segurança e pacote `.jukebox-studio`

O Studio oferece duas formas de guardar e mover projetos:

1. **Backup inicial (manifesto + arquivos individuais):** gera um manifesto `jukebox-studio-backup-v1` com inventário e os binários de mídia individuais, útil em recuperação de emergência.
2. **Pacote portátil `.jukebox-studio`:** contêiner ZIP (`jukebox-studio-pacote-v1`) carregado sob demanda (sem custo no boot) que empacota o documento privado, as fontes/derivados não reconstruíveis e extensões futuras (IN/MA) opacas, excluindo PCM temporário, picos e histórico de ensaio. Publicações só entram se você marcar explicitamente.
   - **Importação defensiva:** valida versão, caminhos (rejeita caminhos absolutos e `..`), duplicatas, limites de entradas/tamanho e SHA-256 de cada arquivo **em estágio** antes de gravar no repositório. Pacotes corrompidos ou excessivos são recusados sem deixar projeto parcial.
   - **Conflito por ID:** se o projeto já existir no perfil de destino, a importação nunca sobrescreve sem confirmação — você escolhe entre **cancelar**, **importar como cópia** ou **substituir**.

---

## 9. Formato de presets (MP3 legado e WAV)

- Presets antigos do Jukebox (MP3 + miniatura JPG) continuam funcionando exatamente como antes.
- Presets criados ou atualizados com áudio publicado em **WAV** guardam o formato real explicitamente nos metadados (`audio/wav`, extensão `.wav`) — **WAV nunca é renomeado como `.mp3`**.
- Leitura, escrita, atualização, remoção e recepção desktop preservam o formato real e evitam colisão de identidade mesmo entre faixas com nomes iguais.

---

## 10. Limites medidos e desvios de arquitetura

Números reais medidos no **Chromium 145.0.7632.6 headless** (Linux x64, Node v22.23.4, 31,17 GiB RAM) em [`docs/studio-validacao.md`](studio-validacao.md):

- **Tetos de memória/arquivo da V1 (guardas conservadoras, não garantia contra OOM):**
  - Arquivo comprimido por decode: **15 MiB** (`LIMITE_BYTES_ARQUIVO_DECODE`). Arquivos maiores (testado com WAV sintético de **16 MiB**) ficam como `pendente`, mantêm metadados de cabeçalho acessíveis e são recusados antes de alocar PCM (`ARQUIVO_ACIMA_DO_LIMITE`).
  - Orçamento de trabalho PCM + render: **128 MiB** (`LIMITE_BYTES_TRABALHO_PCM`). Misturas/durações que excedem o teto (ex.: 60 min estéreo a 48 kHz) são recusadas antes de alocar (`ORCAMENTO_EXCEDIDO`).
  - Pacote `.jukebox-studio`: até **256 entradas**, **32 MiB por entrada** e **128 MiB descomprimidos** no total (reduzidos dinamicamente conforme a quota disponível quando informada).
- **Caso aceito medido:** fixture de **8 compassos / 120 BPM / 48 kHz / 16 s (`768.000` quadros, `2,93 MiB` WAV)** + conversão real `44,1 → 48 kHz` com **desvio de 0 quadros**, orçamento estimado de **21,24 MiB**, render da mix em **144 ms** e 2 stems em **745 ms** (`JSHeap = 9,54 MiB`).
- **Desvios e decisões registradas em relação à proposta inicial:**
  - **Pacote `.jukebox-studio` sem dependência npm:** implementado com ZIP próprio (`studio/zip.mjs`, STORE na escrita e STORE/DEFLATE via `DecompressionStream` nativo na leitura) porque o Jukebox desktop é 100% estático e não copia `node_modules`.
  - **Efeitos sem extração em `mixing/`:** a fábrica de efeitos do Studio (`studio/efeitos.js`) foi mantida separada de `mixing/effects/` para não acoplar `AudioEffect`/`HTMLAudioElement` nem o `Math.random` do reverb do player.
  - **Fora da V1:** gravação multipista ao vivo, plugins externos, streaming multifaixa de duração arbitrária, RF64, codificador MP3, separação/transcrição (IN) e execução de música adaptativa (MA).
- **Ainda pendente de homologação humana/nativa (não classificado como homologado):** escuta auditiva em dispositivo físico, execução nativa no app desktop Mesa/WebKitGTK (`desktop:prep`) e sessão contínua de 30 minutos.

---

## 11. Roteiro passo a passo (do zero a outro perfil)

1. **Abrir o Studio:** no Jukebox (`/` ou `/?casca=1`), clique em **Studio**.
2. **Criar ou abrir projeto:** crie um projeto a `48.000 Hz` e importe uma ou mais faixas (da biblioteca local ou de arquivo WAV/MP3 até `15 MiB`).
3. **Editar na timeline:** posicione clipes, ajuste fades/crossfades, adicione automação de ganho/pan e, se desejar, efeitos habilitados (`lowpass`, `highpass`, `echo`). Use `Ctrl+Z` / `Ctrl+Shift+Z` para desfazer/refazer.
4. **Ouvir a prévia privada:** pressione `Espaço` ou clique em **Ouvir**. Se houver áudio tocando na biblioteca, confirme explicitamente se deseja ouvir simultaneamente.
5. **Salvar o projeto:** clique em **Salvar** (ou aguarde o autosave) e confirme que o indicador mostra salvo na revisão atual.
6. **Publicar para a biblioteca:** abra **Renderizar / Publicar**, escolha **Mix** (ou stems), política de cauda (`corte-exato` ou `preservar-cauda`) e destino (`faixa`, `sfx` ou `cena`), confira o resumo (pico/clipping, duração, tamanho) e confirme.
7. **Validar independência após reinício:** feche o Studio (`Escape`), recarregue a página inteira (sem `server.js` e sem reabrir o Studio) e confirme que a faixa/SFX/cena publicada aparece pronta no player.
8. **Transportar para outro perfil:** reabra o Studio, clique em **Exportar pacote (`.jukebox-studio`)**, salve o arquivo, abra outro navegador/perfil limpo, clique em **Importar pacote (`.jukebox-studio`)** e confirme que o projeto abre completo sem os arquivos originais externos.
