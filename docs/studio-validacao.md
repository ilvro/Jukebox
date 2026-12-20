# Validação real do Jukebox Studio (ST14b)

Registro das medições, regressões e verificações executadas em navegador real sobre a implementação do Jukebox Studio, conforme a matriz de validação de [`studio.md`](studio.md#matriz-de-validação).

> **Escopo honesto desta rodada:** todas as verificações abaixo rodaram em **Chromium real (headless)** via Playwright sobre um servidor HTTP estático efêmero (sem `server.js`), com `OfflineAudioContext`, `AudioContext` e `IndexedDB` reais do navegador. **Não** substituem nem marcam como concluídas a escuta auditiva humana em dispositivo físico de som, a execução nativa no app desktop **Mesa/WebKitGTK** nem a sessão contínua de **30 minutos**.

## Ambiente medido

| Item | Valor medido |
| --- | --- |
| Data/hora (UTC) | `2026-12-13T14:10:12Z` |
| Sistema operacional | `linux 7.3.8-200.fc44.x86_64 (x64)` |
| Kernel | `#1 SMP PREEMPT_DYNAMIC Sun Dec  6 18:00:04 UTC 2026` |
| Node.js | `v22.23.4` |
| CPU | `Intel(R) Xeon(R) CPU E5-2640 v3 @ 2.60GHz` (16 núcleos) |
| RAM | `31,17 GiB` total (`14,24 GiB` livre durante a execução) |
| Chromium (Playwright) | `145.0.7632.6` — modo `headless` (sem dispositivo físico de escuta) |
| Taxa/estado do `AudioContext` privado | `48.000 Hz`, estado `running` (headless) |
| WebKit (Playwright) | **Indisponível** (`Executable doesn't exist at /home/ilvro/.cache/ms-playwright/webkit-2248/pw_run.sh`) |
| Mesa / WebKitGTK nativo | **Não executado** neste roteiro headless; exige validação manual no app desktop |
| Servidor usado | HTTP estático efêmero em `127.0.0.1` (`scripts/validar-studio.mjs`), sem `server.js` |

## Comandos para reproduzir

```bash
# 1. Checagem de tipos (módulos com // @ts-check)
npm run typecheck

# 2. Suíte unitária pura + adaptadores
npm test

# 3. Validação real no Chromium (sobe servidor estático efêmero e gera fixtures sintéticas em memória)
node scripts/validar-studio.mjs
```

O roteiro [`scripts/validar-studio.mjs`](../scripts/validar-studio.mjs) não depende de arquivos locais não versionados: sintetiza em memória todas as fixtures (WAV 48 kHz 16 s / 768.000 quadros, WAV 44,1 kHz mono e estéreo com impulsos, sinais para filtros/eco e Blob WAV de 16 MiB acima do teto) e reutiliza o Playwright já presente em `../Mesa/package.json`.

## Bug real encontrado e corrigido no navegador

Durante a primeira execução no Chromium real, o caso de render offline (`ST11`) falhou com:

```text
FALHA_RENDER: Failed to execute 'connect' on 'AudioNode': output index (0) exceeds number of outputs (0).
```

- **Causa raiz:** em `studio/renderizador.js`, `criarExecucaoAudio(ctx, ctx.destination)` passava o `AudioDestinationNode` real do `OfflineAudioContext` como `destino`. Em `studio/grafo-audio.js`, `agendarEventos` chamava `criarTap(TAP_MESTRE, destino)`, tentando conectar `ctx.destination.connect(analisador)`. Pela especificação Web Audio (e no Chromium real), `AudioDestinationNode` possui `numberOfOutputs === 0`, o que não era capturado pelos dublês de teste.
- **Correção:** guarda em `criarTap` (`studio/grafo-audio.js`) para ignorar nós sem saídas (`!origem || typeof origem.connect !== 'function' || origem.numberOfOutputs === 0`).
- **Regressão coberta:** novo teste unitário em `tests/studio-mixer.test.mjs` (`destino sem saídas (AudioDestinationNode em OfflineAudioContext) não falha ao criar tap mestre`) + validação real em `scripts/validar-studio.mjs`.

## Matriz de validação — resultados medidos

| Caso da matriz | Fixture / orçamento PCM | Tempo medido (Chromium) | Resultado real no Chromium 145 headless | Pendência humana / nativa |
| --- | --- | --- | --- | --- |
| **Superfície, 10 ciclos abrir/fechar e atalhos (ST01a)** | `/` e `/?casca=1`; 10 aberturas/fechamentos em cada modo; `JSHeap = 9,54 MiB` | `8.443 ms` total (`/` média `197,7 ms`/ciclo; `/?casca=1` média `124,2 ms`/ciclo) | **Aprovado.** Boot não cria `jukebox-studio-v1`; `#studio-host` desmonta filhos (`0`) ao fechar (`nos`: `372→373` em `/`, `365→371` em `/?casca=1`); `1–9` não dispara SFX/faixa; `Ctrl+K` não abre busca rápida; `Escape` fecha e restaura biblioteca. | Verificar ergonomia visual e foco em Mesa/WebKitGTK nativo e sessão contínua de 30 min. |
| **Escuta privada e isolamento do barramento (ST01b)** | `AudioContext` privado a `48.000 Hz` vs `mixing/audio-context.js` | `411 ms` | **Aprovado (contrato/isolamento).** Inicia `ociosa` sem contexto; cria `AudioContext` sob demanda diferente da instância de `mixing/audio-context.js`; sessão ativa exige confirmação explícita (`confirmacao-necessaria` até `permitirSimultaneo: true`); `fechar()` encerra o contexto. | **Escuta auditiva real** em dispositivo físico e validação com captura/transmissão ativa na Mesa. |
| **Fixture comum 8 compassos, 120 BPM, 48 kHz, 16 s (ST02/03/07/11)** | WAV 48 kHz estéreo `3.072.044 B` (`768.000` quadros) + 44,1 kHz mono `176.444 B` + 44,1 kHz estéreo `352.844 B`; orçamento de render `21,24 MiB` (teto `128 MiB`); `JSHeap = 9,54 MiB` | `2.338 ms` total (render mix `144 ms`; 2 stems `745 ms`) | **Aprovado.** Mix WAV `3.072.044 B` com cabeçalho RIFF/WAVE PCM 16-bit, `48.000 Hz`, 2 canais, exatos `768.000` quadros; silêncio inicial `maxAbs = 0`; soma de impulsos preservada (`24k L = 0,7829`, `720k L = 0,5`, `720k R = 0,25`); 2 stems com exatos `768.000` quadros cada. | Conferência auditiva do WAV exportado e execução em WebKitGTK. |
| **Origem 44,1 kHz mono/estéreo (ST03/07)** | WAV 44,1 kHz (`88.200` quadros = 2 s) convertido no `OfflineAudioContext` real para `48.000 Hz` | Incluído no caso acima (`dec44Estereo = 17 ms`) | **Aprovado.** `originalSampleRate = 44100` preservado sem confundir com `sampleRateProjeto = 48000`; saída com `96.000` quadros exatos; desvio dos impulsos em `24.000` e `48.000` = **0 quadros** (sem deriva). | Conferência em WebKitGTK (`OfflineAudioContext` do WebKit). |
| **Efeitos reais no navegador: `lowpass`, `highpass`, `echo` + cauda (ST10a/b)** | Sinal 48 kHz 1 s (`48.000` quadros): senos 200 Hz + 8 kHz (amp `0,3` cada) e impulso em 0,75 s | `467 ms` | **Aprovado (medição numérica real).** `lowpass` 1 kHz: `200 Hz = 0,3139`, `8 kHz = 0,0001`; `highpass` 3 kHz: `200 Hz = 0`, `8 kHz = 0,3418`; `echo` (`0,25 s`, feedback `0,5`, wet `0,5`): `corte-exato = 48.000` quadros; `preservar-cauda = 156.000` quadros (`+108.000` quadros / `2,25 s`, pico após seleção `0,2492`). | **Escuta auditiva real** dos filtros e caudas + conferência no WebKitGTK; `reverb` segue bloqueado. |
| **Fonte acima do orçamento (ST03b/05b)** | WAV sintético de `16 MiB` (acima do teto `15 MiB`) e estimativa de 60 min estéreo 48 kHz (`> 128 MiB` PCM) | `1.862 ms` | **Aprovado (recusa esperada).** Registro padrão marca `16 MiB` como `pendente` (`LIMITE_LEITURA_HASH_EXCEDIDO`); leitura dos 64 bytes iniciais mantém metadados acessíveis (`48 kHz`, 2 canais); `prepararFonte` recusa antes de alocar com `ARQUIVO_ACIMA_DO_LIMITE`; estimativa 60 min recusada com `ORCAMENTO_EXCEDIDO`. **Limite aceito medido:** WAV 16 s (`2,93 MiB`, orçamento `21,24 MiB`); **recusado:** `16 MiB` (> `15 MiB`) e `> 128 MiB` PCM. | Revalidar comportamento sob pressão real de memória no WebKitGTK. |
| **IndexedDB real: revisões, abort, concorrência, reload e religação SHA-256 (ST04a/b/c)** | Banco `jukebox-studio-v1` real; WAV `0,5 s` (`96.044 B`) | `8.866 ms` | **Aprovado.** Revisões `0→1→2` salvas; `tx.abort()` real após gravar em `revisions` preservou revisão `2` íntegra (`totalRevisoes = 2`); 2 gravações concorrentes da rev `2` resultaram em 1 vencedor (rev `3`) e 1 `CONFLITO_REVISAO`; após `page.reload()`, rev `3` reaberta; mídia removida acionou `aberturaParcial = true` e bloqueou render; candidato com mesmo nome e 1 byte alterado recusado (`HASH_INCOMPATIVEL`); bytes exatos com outro nome religados com sucesso. | Testar cota real esgotada e duas abas reais simultâneas no WebKitGTK. |
| **Publicação WAV e reinício sem Studio aberto (ST12a/b)** | WAV 48 kHz `0,5 s` (`96.044 B`) publicado via `publicarEIntegrar`, seguido de `page.reload()` com Studio fechado e sem `server.js` | `3.166 ms` | **Aprovado.** Publicação integrada (`ok = true`, `integrada = true`); após reload completo sem abrir o Studio (`studioAberto = false`), `iniciarCatalogoPublicado()` resolveu a faixa no player (`faixaEncontradaNoPlayer = true`, `faixaPronta = true`), com SHA-256 e cabeçalho WAV válidos (`48 kHz`, 2 canais, `24.000` quadros). | Reproduzir de fato a faixa publicada no player com áudio físico e no app Mesa desktop (`desktop:prep`). |
| **Pacote `.jukebox-studio` em outro perfil + ZIP inválido/traversal (ST14a)** | Pacote `.jukebox-studio` real (`98.662 B`, 1 mídia, extensão opaca `in.notas`) importado em 2º `BrowserContext` isolado (IndexedDB vazio) | `7.936 ms` | **Aprovado.** ZIP corrompido e ZIP com path traversal (`../evil12.txt`) recusados com `PACOTE_INVALIDO` e `0` projetos parciais; pacote válido abriu íntegro no 2º perfil (`aberturaParcial = false`, `prontoRender = true`, extensão opaca preservada). | Validar fluxo pelo diálogo de arquivos nativo no Mesa/WebKitGTK. |
| **Busca, pausa, loop, suspensão e retorno (ST07/08)** | Coberto na suíte unitária (`tests/studio-transporte.test.mjs`, `tests/studio-mix.test.mjs`) | — | Não reexecutado com áudio contínuo em dispositivo real nesta rodada headless. | **Pendente:** escuta real de busca, pausa, loop e suspensão/retorno da aba/janela. |
| **Preset legado/novo, recepção desktop e nomes iguais (ST13)** | Coberto na suíte unitária (`tests/studio-preset-formato.test.mjs`) | — | Não exercitado contra a ponte desktop real da Mesa nesta rodada headless. | **Pendente:** testar recepção desktop real na Mesa após `desktop:prep`. |
| **Sessão contínua de 30 minutos** | — | **Não executado** | Não executado em CI/headless. | **Pendente:** execução humana de 30 min observando memória e estabilidade. |

## Resumo do que falta para homologação completa (não marcar como aprovado sem executar)

1. **Escuta auditiva real em dispositivo físico:** prévia privada simultânea com sessão ativa, busca/pausa/loop, filtros (`lowpass`/`highpass`), cauda de `echo`, e reprodução do WAV publicado no player.
2. **Validação nativa na Mesa/WebKitGTK:** executar `desktop:prep` e conferir abertura/fechamento, IndexedDB, `OfflineAudioContext` do WebKitGTK, importação/exportação `.jukebox-studio` e recepção de presets desktop (ST13).
3. **Sessão contínua de 30 minutos:** operação prolongada com monitoramento de memória e estabilidade.
