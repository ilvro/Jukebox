# Música adaptativa — preparar estados e conduzir a intensidade

[Ordem de entrega e contratos](README.md) · [Studio](studio.md) · [Instrumentos](instrumentos.md)

**Objetivo** — preparar a música no Studio e conduzi-la com poucos controles no player. O grupo pode investigar uma sala por dois minutos ou meia hora. O mestre escolhe quando avançar. A composição continua no tempo musical.

## Dois modos de preparar a música

[Editor de fluxos compartilhado](../../Atlas/docs/plano/editor-de-fluxos.md) · [Entrada pelo Studio](studio.md)

**Simples** é o padrão. O mestre combina camadas na matriz e escolhe como passar de um estado para outro. Por exemplo, “Exploração → Tensão no próximo compasso, com fade de dois tempos”. O player continua oferecendo botões de intensidade, cancelar, agora e encerrar.

**Avançado** abre um canvas dedicado no Studio. Cada regra começa com um evento, como o pedido de um estado, a chegada a um marcador ou o fim de um ciclo. Decisões escolhem o caminho musical. Um nó pode apontar para um marcador da timeline, uma passagem já renderizada ou uma variação preparada no [editor de instrumentos](instrumentos.md). Durante a sessão o player resolve essas escolhas com áudio pronto.

### Exemplo avançado — A caixa de música

O mestre solicita tensão. Na primeira passagem, toca apenas a caixa de música. A partir do terceiro ciclo, entram também as cordas. O contador pertence à reprodução atual. A escolha usa o número do ciclo no instante do pedido, começando em 1.

```mermaid
flowchart TD
    A([Pedir tensão]) --> B{Terceiro ciclo ou posterior?}
    B -->|Não| C[Escolher tensão com caixa de música]
    B -->|Sim| D[Escolher tensão com caixa de música e cordas]
    C --> E[Agendar para o próximo compasso]
    D --> E
    E --> F[Aplicar fade de dois tempos]
    F --> G([Manter o ciclo até novo pedido])
```

Os dois destinos são variações previamente sincronizadas do estado “Tensão”. A reprodução em loop pertence ao transporte. O grafo termina após entregar a transição. Um novo pedido pode substituir a intenção agendada segundo MA08, sem precisar desenhar uma conexão circular.

**Conversão** — abrir no avançado gera um rascunho da transição selecionada. Manter a matriz de camadas e as demais transições. Ao salvar, substituir somente a regra correspondente. A política simples de reserva continua disponível quando nenhum fluxo se aplica. Uma regra avançada e sua versão simples nunca disparam juntas. Voltar ao simples exige equivalência de destino, fronteira musical, curva, duração e prioridade. Para caminhos incompatíveis, destacar o impedimento e oferecer uma cópia simplificada desativada sem sobrescrever o fluxo.

## Cena de referência

“Casa vazia” usa o mesmo ciclo de oito compassos em três estados. Valores iniciais ilustrativos em dB relativos à mixagem de cada pista. O traço indica silêncio.

| Estado | Ambiente | Caixa de música | Cordas | Bateria | Entrada sugerida |
| --- | ---: | ---: | ---: | ---: | --- |
| Exploração | 0 | −3 | — | — | Início ou próximo compasso |
| Tensão | −3 | −6 | −3 | — | Próximo compasso |
| Combate | −6 | — | 0 | −3 | Próximo tempo ou agora |
| Desfecho | −3 | −3 | — | — | Frase final sem repetição |

Ao pedir tensão aos 5,3 segundos em 4/4 a 120 BPM, a próxima barra começa aos 6 segundos. As cordas entram no ponto correspondente da gravação. O mestre pode cancelar antes da entrada ou forçar uma mudança imediata. Desfecho é uma saída opcional, não um prazo para encerrar a investigação.

## Fase 1 — Autoria no Studio

### Bloco A — Documento e fontes

- [ ] **MA01 — Definir a composição adaptativa.** Após ST02, criar extensão versionada com grupo sincronizado, grade, início do primeiro tempo, compasso, marcadores, intervalo de repetição, estado inicial, estados, transições e saída. Usar IDs estáveis e nomes editáveis. Começar com andamento fixo e marcadores manuais.
  - **Aceite** — validar estado inicial, destinos, intervalos, BPM positivo, compassos válidos e fontes disponíveis. Uma cena antiga abre sem extensão.
- [ ] **MA02 — Preparar as camadas.** Após ST11 e IN03, importar canais alinhados ou versões completas da mesma música. Distinguir camadas somáveis de versões mutuamente exclusivas. Pré-renderizar efeitos e instrumentos. Conferir origem, taxa, comprimento, grade e pontos de loop. Permitir corrigir no Studio.
  - **Aceite** — construir a cena sem separação automática. Detectar atraso e duração incompatível. Nunca somar duas mixagens completas como se fossem canais independentes.
- [ ] **MA03 — Editar estados.** Criar matriz de ganhos por camada com duplicação, renomeação, ordem, ícone, solo de ensaio e prévia de cada estado. Indicar picos e permitir ajustar intensidade sem apagar a dinâmica entre estados. Salvar a matriz com a revisão do Studio.
  - **Aceite** — montar exploração, tensão e combate, alternar em prévia, desfazer e reabrir sem emitir pedidos à Mesa.

### Bloco B — Regras de mudança

- [ ] **MA04 — Editar transições no modo simples.** Definir regra padrão e exceção por par de estados. Escolher agora, próximo tempo, próximo compasso, marcador ou fim do ciclo. Configurar duração em segundos ou tempos e curva do fade. Exibir contagem até a mudança e a regra usada quando não houver marcador futuro.
  - **Aceite** — simular ida e volta entre cada par, inclusive perto da emenda. Sem grade, oferecer agora ou marcador válido. Bloquear configurações sem saída alcançável para um pedido.

## Fase 2 — Execução sincronizada

### Bloco C — Transporte compartilhado

- [ ] **MA05 — Calcular a posição musical.** Implementar módulo puro que converte a posição absoluta em ciclo, quadro, tempo e compasso. Usar a origem do transporte para cada cálculo, evitando somar durações arredondadas. Separar instante do pedido, antecedência mínima do agendador e início musical escolhido.
  - **Aceite** — cobrir 4/4, 3/4, 6/8 com unidade de pulso definida, BPM fracionário, anacruse, pedido sobre a borda e marcadores que só voltam no próximo ciclo. No exemplo, 5,3 s leva a 6 s.
- [ ] **MA06 — Agendar os canais.** Integrar com [audio-context.js](../mixing/audio-context.js) e [motor.js](../mixing/motor.js) após ST07. Usar o mesmo relógio e [início agendado](https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode/start) para todas as fontes. Manter canais silenciosos em fase no modo básico. A interface apenas acompanha o transporte. Recriar fontes na posição correta ao buscar ou retomar.
  - **Aceite** — impulsos de referência permanecem alinhados entre canais em render offline após 100 ciclos. Verificar em saída real troca de aba, pausa, suspensão e retomada no desktop.
- [ ] **MA07 — Aplicar transições sem reiniciar.** Automatizar ganhos a partir do valor efetivo no instante da troca. Usar curva linear para sinais correlacionados e permitir potência constante em materiais distintos. Tratar cruzamento do fim do loop e impedir que o mesmo canal seja tocado duas vezes.
  - **Aceite** — capturar a saída, verificar continuidade com sinal conhecido e ouvir uma nota sustentada atravessar duas mudanças. O ganho final deve coincidir com a matriz.

### Bloco D — Pedidos concorrentes e recursos

- [ ] **MA08 — Resolver pedidos sucessivos.** Distinguir estado atual, solicitado e em transição. Antes da fronteira, vale o último pedido. Repetir o mesmo pedido é idempotente. Durante o fade, reagendar a partir dos ganhos atuais. Parar cancela fontes, automações e pedidos futuros. Manter opção “Agora”.
  - **Aceite** — pedir tensão, combate e exploração antes da mesma barra. Somente a última escolha permanece. Parar no meio de um fade não pode disparar a música depois.
- [ ] **MA09 — Definir limites de carga.** Medir memória decodificada por duração, taxa, canais e bytes por amostra. Comparar camadas simultâneas com versões estéreo prontas. Respeitar as políticas do [pool do player](../song-state.mjs) sem expulsar uma fonte ativa. Dimensionar a carga antes de iniciar. Oferecer mixagem de reserva se os recursos forem insuficientes.
  - **Aceite** — testar equipamento de referência em três tamanhos de projeto e registrar limites. Simular erro de decodificação, falta de memória e alternância de aba com áudio. Não interromper a cena anterior antes de validar a nova.

## Fase 3 — Publicação e sessão

### Bloco E — Integrar com o Jukebox

- [ ] **MA10 — Gerar pacote de reprodução.** Após ST12–13, exportar manifesto, canais sincronizados, hashes e faixa estéreo de reserva escolhida pelo mestre. Preferir áudio sem perdas para os canais. Validar alinhamento após decodificação, inclusive se houver atraso de codificação. Preservar os arquivos necessários fora do cache do editor.
  - **Aceite** — reabrir em outro perfil sem modelos. Quando faltar um canal, indicar o problema e permitir a reserva. Se a reserva também faltar, sinalizar indisponibilidade.
- [ ] **MA11 — Criar controles de sessão.** No cartão da cena, mostrar estado atual, botões de destino, mudança pendente, cancelar, agora e encerrar. Permitir atalhos configuráveis sem tomar as teclas de SFX existentes. Indicar estados por texto além de cor. Respeitar volume mestre, pausa, parada global e troca de cena.
  - **Aceite** — operar por teclado e mouse com o Studio fechado. Tocar SFX durante um fade, trocar de cena e confirmar que a música anterior não reaparece.
- [ ] **MA12 — Integrar cenas e prontidão.** Preservar o formato convencional de [scene-build.js](../scene-build.js) com referência à reserva e extensão opcional lida por [scenes.js](../scenes.js). Conferir caminhos de salvar, atualizar, importar e excluir. Adaptar `pedidoDeCena`, `pedidoDeProntidao` e parada em [mesa.js](../mesa.js). Diferenciar disponibilidade completa, reserva e indisponibilidade na interface local.
  - **Aceite** — tocar pela Mesa usando o pedido existente, iniciar no estado correto e parar. Ler cenas antigas inalteradas. Garantir que a reserva e os canais não toquem em paralelo.

## Fase 4 — Expressão musical e ensaio

### Bloco F — Estrutura horizontal

- [ ] **MA13 — Adicionar introdução, ciclo e saída.** Reproduzir introdução uma vez, sustentar o ciclo até comando e tocar desfecho uma vez. Admitir passagem curta entre estados e acento musical opcional. Definir prioridade de parada global, saída solicitada e mudança comum. Tratar pedidos durante introdução e passagem.
  - **Aceite** — ensaiar uma investigação longa, sair durante o último tempo do ciclo e verificar a cauda final. O encerramento não reinicia o loop. Parada global sempre prevalece.
- [ ] **MA14 — Testar grade variável e condições externas.** Primeiro permitir âncoras manuais para mudanças de andamento. Depois avaliar pedidos de estado pela Mesa com ID da composição e revisão. Auditar também o mix publicado para ouvintes remotos, que hoje deriva das fontes do player. Onde não houver sincronização compatível, indicar a limitação e oferecer a versão estéreo convencional antes de iniciar a sessão.
  - **Aceite** — validar uma mudança de BPM e rejeitar pedidos de uma versão antiga. Documentar o que o ouvinte remoto ouve. Qualquer mudança de contrato deve ter teste com cliente legado antes de ser habilitada.

### Bloco G — Homologação

- [ ] **MA15 — Executar ensaio integrado.** Repetir o [roteiro comum](README.md) no navegador e na Mesa desktop. Fazer uma execução de 30 minutos com mudanças rápidas e outra com a aba em segundo plano. Gravar versão do ambiente, memória máxima, atrasos, falhas de áudio e limites para o tutorial.
  - **Aceite** — passar pela matriz abaixo e registrar evidência de escuta. Confirmar que separar, transcrever e sintetizar não são ações necessárias durante a sessão.

| Caso | Resultado esperado |
| --- | --- |
| Ciclo de 16 s, pedido aos 15,9 s com antecedência suficiente | Entrada no começo do ciclo seguinte, sem salto perceptível. |
| Pedido tarde demais para a fronteira agendada | Interface indica a próxima fronteira possível ou permite entrada imediata. |
| Retorno ao estado atual antes da troca | Cancelamento da transição pendente. |
| Mudança com pausa ativa | A posição fica congelada e a regra é recalculada ao retomar. |
| Canal ausente ou corrompido | Reserva identificada, sem misturar fragmentos do pacote. |
| Fechar o Studio e remover o processador | Mesma reprodução da revisão publicada. |
| Revisar a composição enquanto ela toca | A execução atual mantém a revisão que iniciou. |
| Trocar para uma cena convencional e disparar SFX | Sem canal residual, dupla reprodução ou atalho perdido. |

## Fase 5 — Programação visual de música adaptativa

### Bloco H — Eventos e decisões musicais

- [ ] **MA16 — Integrar o editor ao Studio.** Após MA04 e FG13, abrir o componente compilado sob demanda no navegador e no desktop estático. Converter com FG02 a transição padrão ou exceção selecionada. Manter IDs estáveis, prioridade, controles de sessão e estado da timeline. Permitir localizar uma camada ou marcador na timeline e voltar ao nó selecionado.
  - **Aceite** — alternar duas vezes entre os modos na regra simples preserva o mesmo instante, destino e fade. Mover um nó altera só o layout. Cancelar a edição não modifica a publicação nem dispara som.
- [ ] **MA17 — Registrar o catálogo musical.** Após MA05–08, MA16 e FG14, oferecer pedido de intensidade, marcador, fim de ciclo, estado atual, contador de ciclos, sorteio ponderado, destino, passagem, fade e saída. Validar referências e antecedência mínima. Gerar uma única intenção por pedido. Priorizar parada, encerramento ou escolha explícita do mestre sobre mudanças automáticas. Detectar conflitos entre regras de mesma prioridade. Impedir que um marcador dispare novamente na mesma visita e proibir sequências automáticas sem avanço de tempo.
  - **Aceite** — montar “A caixa de música” e conferir os ciclos 1, 2 e 3. Simular dois pedidos rápidos, marcador removido e mudança perto da emenda. Parar cancela a transição e nenhuma faixa reinicia por conta própria.

### Bloco I — Ensaio e publicação

- [ ] **MA18 — Ensaiar no tempo musical.** Após MA17 e FG11–12, permitir simulação silenciosa passo a passo e escuta privada pelo transporte do Studio. Avançar ao próximo tempo, compasso, marcador ou ciclo. Mostrar caminho percorrido, valores, destino, posição prevista e motivo de adiamento. Fixar semente para repetir sorteios. Não usar o relógio das animações do canvas para agendar áudio.
  - **Aceite** — aos 5,3 s do exemplo de 120 BPM, simulação e prévia indicam a entrada aos 6 s quando há antecedência suficiente. Repetir ensaio conserva a escolha. Fechar a prévia cancela seus agendamentos sem interferir no player.
- [ ] **MA19 — Publicar e executar sem o canvas.** Após MA10–15, MA18 e FG15, validar todas as saídas e compilar o fluxo em regras musicais versionadas, com referências a áudio pronto e à reserva estéreo. Excluir layout, comentários, modelos, arquivos de edição e histórico de teste. Separar versão do catálogo e versão do motor. Não permitir separação, transcrição ou síntese durante a execução. Tratar incompatibilidade antes de trocar a cena ativa.
  - **Aceite** — reabrir no desktop offline com o Studio fechado e reproduzir os dois caminhos. Confirmar ausência do editor no carregamento do player. Versão incompatível oferece a reserva e explica a limitação. Repetir o ensaio de MA15 com automação, comandos manuais e cancelamento.
