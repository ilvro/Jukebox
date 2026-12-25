# Processador opcional de instrumentos — transporte, empacotamento e ciclo de vida (IN05)

[Plano de instrumentos](instrumentos.md) · [Ordem de entrega e contratos](README.md)

Relatório técnico de **IN05a** e registro do ciclo de vida local de **IN05b**, conferidos contra o código atual do Jukebox e contra [`../Mesa/scripts/fila-de-montagem.mjs`](../../Mesa/scripts/fila-de-montagem.mjs).

> **Limite explícito:** os módulos entregues em IN05a/IN05b (`studio/instrumentos/processador.js`, `studio/instrumentos/instalador.mjs` e `scripts/processador-instrumentos.mjs`) validam o contrato cliente, o transporte loopback autenticado, o streaming em chunks e o ciclo de vida offline (instalação, integridade, rollback e desinstalação). **Eles não implementam nem anunciam um backend neural real de separação ou transcrição.** A operação `ecoa-teste` e o cliente mock existem exclusivamente para testar o protocolo sem instalar pesos.

---

## 1. Diagnóstico de empacotamento e ambiente

- Em [`../Mesa/scripts/fila-de-montagem.mjs`](../../Mesa/scripts/fila-de-montagem.mjs), o build desktop da Mesa declara `ENTRADAS_DO_BUILD.Jukebox = ['.']` e copia a pasta inteira do Jukebox para `Mesa/dist-desktop/Jukebox`, excluindo apenas `tests`, `.git`, `node_modules`, `.vscode` e arquivos `*.md`.
- Consequência direta: qualquer diretório de modelos, pesos, ambientes Python, binários de inferência ou cache criado dentro de `Jukebox/` seria copiado indevidamente para o pacote desktop estático.
- Em [`../server.js`](../server.js), o servidor Express local (porta 3000) atende download do YouTube e edições pontuais via FFmpeg, com CORS permissivo para `origin === 'null'` e sem autenticação por token nem protocolo de jobs. Ele não existe no app desktop estático (`Mesa/dist-desktop/Jukebox`) e não deve receber rotas de execução de modelos.

---

## 2. Comparação: ponte nativa (Mesa/WebKitGTK) vs serviço loopback autenticado (`127.0.0.1`)

| Critério | Ponte nativa (WebKitGTK IPC / `mesa-core`) | Serviço loopback autenticado (`127.0.0.1`) |
| --- | --- | --- |
| Funciona no navegador (dev/web local) | Não — depende exclusivamente do shell nativo da Mesa. | Sim — funciona tanto no navegador quanto no desktop estático. |
| Mudanças no repositório da Mesa | Obrigatórias já na Fase 3 (nova API nativa de streaming binário + gerenciamento de processo). | Nenhuma obrigatória para IN05a/IN05b; integração automática no shell vira ficha futura isolada na Mesa. |
| Transferência de áudio grande (32+ MiB) | Exige ponte binária dedicada; serialização JSON/base64 em IPC de WebView infla RAM em ~33%–200%. | HTTP `PUT` binário em chunks fixos (`1 MiB`) gravados em streaming no disco com SHA-256 incremental. |
| Isolamento de falhas | Crash do processo auxiliar pode ser isolado, mas acoplamento de IPC complica reinício. | Processo independente: queda ou cancelamento não interrompe o player nem a sessão do Jukebox. |
| Superfície de segurança | Menor exposição de rede, porém exige contrato nativo auditado. | Exige defesa em profundidade: bind exclusivo `127.0.0.1`, token Bearer efêmero, allowlist de `Origin`, `X-Jukebox-Protocol: 1`, allowlist de operações e recusa de caminhos/shell no payload. |

---

## 3. Navegador vs desktop estático (`Mesa/dist-desktop/Jukebox`)

| Aspecto | Navegador (dev / servidor estático) | Desktop estático (`Mesa/dist-desktop/Jukebox`, `?casca=1`) |
| --- | --- | --- |
| Origem típica | `http://127.0.0.1:<porta>` ou `http://localhost:<porta>` | `http://127.0.0.1:<porta>` (servidor local da Mesa) ou esquema do app (`mesa://`, `app://`) |
| Validação de `Origin` / CORS | O servidor loopback aceita apenas `http://127.0.0.1:*`, `http://localhost:*`, `http://[::1]:*` e origens explicitamente configuradas; qualquer outra origem (incluindo `Origin: null` ou domínios remotos) recebe `403`. | Mesma regra estrita; origens `mesa://` e `app://` podem ser autorizadas explicitamente sem liberar páginas externas. |
| Autenticação | Token Bearer efêmero por sessão (`Authorization: Bearer <token>`) comparado em tempo constante (`crypto.timingSafeEqual`). Sem token válido -> `401`. | Mesmo token efêmero, gerado no arranque do processo auxiliar e entregue apenas à sessão autenticada. |
| CSP | `connect-src` da UI deve incluir apenas `http://127.0.0.1:*` (ou a porta efêmera específica da sessão) quando o processador estiver ativo; nenhum host remoto é permitido. | Mesmo princípio; o cliente HTTP (`criarClienteProcessadorHttp`) recusa na construção qualquer URL fora de `http://127.0.0.1`, `http://localhost` ou `http://[::1]` (`HOST_REMOTO_RECUSADO`). |
| Fallback sem processador | `criarClienteIndisponivel()` reporta `available: false` e `manualFallbackAvailable: true`; importação manual de stems/MIDI, piano roll e síntese local continuam operacionais. | Idêntico: o desktop estático funciona 100% sem instalar o processador opcional. |

---

## 4. Decisão registrada (IN05a + IN05b)

1. **Transporte aprovado:** serviço HTTP loopback autenticado local (`scripts/processador-instrumentos.mjs`), vinculado estritamente a `127.0.0.1` (porta efêmera `0` ou configurável), com:
   - Autenticação obrigatória `Authorization: Bearer <token>` por sessão.
   - Cabeçalho obrigatório `X-Jukebox-Protocol: 1`.
   - Validação estrita de `Origin` (allowlist de loopback/app; `403` para origens não autorizadas).
   - Allowlist de operações (`separacao`, `transcricao`, `ecoa-teste`) e validação de payload que rejeita comandos de shell (`cmd`, `command`, `shell`, `args`, etc.) e caminhos de filesystem (`path`, `filePath`, `..`, `/...`, `C:\...`).
   - Nenhum áudio enviado a host remoto (bloqueio no cliente e no servidor).
2. **Local dos dados (fora de `Jukebox/`):**
   - Padrão: `$XDG_DATA_HOME/jukebox-processador` ou `~/.local/share/jukebox-processador`.
   - Estrutura interna: `versions/<versao>/`, `staging/`, `media/`, `cache/` e `active.json`.
   - Tanto `studio/instrumentos/instalador.mjs` quanto `scripts/processador-instrumentos.mjs` recusam iniciar ou instalar em qualquer caminho dentro da árvore de `Jukebox/` (`CAMINHO_PROIBIDO_NO_REPO`), garantindo que nada entre em `Mesa/dist-desktop/Jukebox`.
   - Diretório de publicações do usuário é validado como estritamente separado (`SOBREPOSICAO_PUBLICACOES`) e nunca é tocado em atualização, rollback ou desinstalação.
3. **Ciclo de vida local (IN05b):**
   - Instalação consentida offline (exige `accepted: true`, versão fixada confirmada e timestamp ISO), sem acesso à rede após a obtenção do pacote local.
   - Verificação obrigatória de SHA-256 de runtime e modelos em streaming antes da promoção atômica.
   - Atualização em staging com **rollback automático** preservando a versão anterior íntegra se qualquer artefato novo estiver ausente ou corrompido.
   - Ambiente suportado declarado explicitamente como `['linux-x64-cpu']` (`AMBIENTES_SUPORTADOS`). Nenhum outro sistema operacional ou backend GPU é declarado suportado até ser testado.

---

## 5. Mudanças nativas futuras na Mesa (ficha própria no repositório `Mesa/`)

Nenhuma alteração foi feita no repositório `Mesa/` nesta etapa. Caso se deseje que o shell desktop da Mesa inicie e gerencie o processo auxiliar automaticamente (em vez de execução manual/CLI), será necessária uma ficha própria no repositório da Mesa especificando:

1. **Supervisão do processo auxiliar:** iniciar `processador-instrumentos.mjs --porta 0 --dados <dir-externo> --token <efemero>` sob demanda (somente se instalado e consentido), ler a linha JSON inicial de prontidão (`baseUrl`, `token`, `protocolVersion`) via `stdout`, e encerrar com `SIGTERM` ao fechar o app desktop.
2. **Injeção segura de sessão na casca (`?casca=1`):** entregar `{ baseUrl, token }` apenas ao contexto do Jukebox via canal privado da casca (sem gravar o token em disco, URL ou `localStorage`).
3. **CSP da WebView:** permitir `connect-src` apenas para a porta loopback exata retornada pelo processo auxiliar naquela sessão.
4. **Empacotamento:** manter `Mesa/dist-desktop/Jukebox` livre de pesos, ambientes Python e caches; o instalador grava sempre em área de dados do usuário (`XDG_DATA_HOME` / equivalente por SO).

---

## 6. Medição real de transferência em streaming (32 MiB em chunks)

Medição executada em **13/12/2026** no ambiente `linux-x64` com **Node v22.23.4** (`--expose-gc`), transferindo um `Blob` de **32 MiB** (composto por 32 fatias de 1 MiB) via `criarClienteProcessadorHttp.registrarMidia()` contra o servidor real `iniciarServidorProcessador({ porta: 0, chunkBytes: 1048576 })`, comparado à materialização integral via `await blob.arrayBuffer()`:

| Cenário (32 MiB) | Tempo | Chunks | Maior chunk JS | `heapUsed` antes -> pico (Δ) | `arrayBuffers` antes -> pico (Δ) | `rss` antes -> pico (Δ) | Integridade SHA-256 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Streaming em chunks (`1 MiB`) sobre HTTP loopback | `577,6 ms` | `32` | `1,00 MiB` | `6,31 -> 8,86 MiB (+2,54 MiB)` | `65,07 -> 105,09 MiB (+40,02 MiB)` | `132,85 -> 179,08 MiB (+46,23 MiB)` | Conferido em disco (`hashOk: true`) |
| Leitura integral única (`await blob.arrayBuffer()`) | `39,9 ms` | `1` | `32,00 MiB` | — | `65,07 -> 129,07 MiB (+64,00 MiB)` | `172,41 -> 204,41 MiB (+32,00 MiB)` | — |

**Observações honestas sobre a medição:**
- O streaming nunca aloca um único `ArrayBuffer` contíguo de 32 MiB no JS: o maior chunk manipulado foi exatamente **1,00 MiB** e o `heapUsed` do V8 variou apenas **+2,54 MiB**.
- Como cliente (`fetch`/undici) e servidor HTTP rodaram no **mesmo processo Node** durante o benchmark, o pico de `arrayBuffers` (+40,02 MiB) e `rss` (+46,23 MiB) inclui buffers transitórios de rede e de escrita aguardando coleta pelo GC entre chunks rápidos em loopback. Em execução real (UI no navegador/WebKitGTK e processador em processo separado), os buffers do servidor ficam em outro espaço de endereçamento.
- O orçamento de leitura/decodificação da UI (ST03) continua válido: o streaming resolve o registro/envio de mídia grande para o processador sem duplicação integral no JS, mas resultados longos retornados para a UI continuam sujeitos às guardas do Studio.

---

## 7. Limites e fronteiras mantidos

- Nenhum backend neural real (Demucs, Basic Pitch ou similar) está instalado ou habilitado nesta entrega; a decisão de modelos e alvos aprovados pertence a **IN04** e **IN10**.
- A fila persistente, reconciliação após reinício e cache verificável de resultados pertencem a **IN06a/IN06b**, que consumirão o contrato definido em `studio/instrumentos/processador.js`.
- O Jukebox permanece totalmente funcional sem o processador instalado (fluxo manual de stems, MIDI, piano roll e síntese local).
