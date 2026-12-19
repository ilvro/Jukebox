# Studio — edição e preparação de áudio

[Ordem de entrega e contratos](README.md) · [Instrumentos](instrumentos.md) · [Música adaptativa](musica-adaptativa.md)

**Objetivo** — abrir um espaço dedicado no Jukebox, montar uma trilha com várias pistas e publicar o resultado para uma sessão. O mestre pode sair do editor sem desmontar a cena que estava configurando.

**Fluxo** — Biblioteca → Abrir no Studio → Editar cópia → Ouvir → Publicar como faixa, efeito ou cena. A publicação exibe nome, duração, tamanho, versão, pico e destino. Salvar o projeto não publica áudio.

## Da timeline ao fluxo musical

Ao selecionar uma composição adaptativa, abrir **Transições** no Studio. O modo **Simples** mostra a matriz e os ajustes por par de estados. **Avançado** abre o [editor de fluxos compartilhado](../../Atlas/docs/plano/editor-de-fluxos.md) sobre o projeto. A timeline continua responsável por cortes, notas, mixagem, automação e efeitos. O grafo escolhe quando usar cada versão pronta. Uma troca de piano por caixa de música, por exemplo, pode gerar duas camadas sincronizadas que o fluxo alterna.

ST02 reserva IDs estáveis para referências a estados, camadas e marcadores. ST14 inclui a definição editável no projeto privado. A publicação do player recebe o plano musical validado de [MA16–19](musica-adaptativa.md). Ao retornar do canvas, restaurar seleção, zoom, posição e estado de escuta da timeline. Nenhum ensaio modifica o áudio da sessão.

## Fase 1 — Fundação e recuperação

### Bloco A — Superfície e documento

- [ ] **ST01 — Abrir e fechar o Studio.** Em [index.html](../index.html) e [casca.js](../casca.js), oferecer uma tela dedicada na mesma aplicação, inclusive em `?casca=1`. Preservar busca, posição e cena ao voltar. Segregar atalhos e saída da prévia. Com áudio ao vivo, pedir uma escolha explícita antes de ouvir no mesmo dispositivo. Incluir `studio/` em [jsconfig.json](../jsconfig.json).
  - **Aceite** — abrir, editar e sair durante uma música sem disparar atalhos, comandos da Mesa ou mudanças no volume do player.
- [ ] **ST02 — Definir o documento versionado.** Criar módulo puro de projeto com id, revisão, taxa, fontes, pistas, clipes, marcadores, grupos e extensões. O clipe guarda posição no projeto, deslocamento na fonte, duração, ganho e fades. Validar IDs, limites, números finitos e referências. Abrir versão futura em leitura protegida.
  - **Aceite** — serializar e reabrir sem perder posições. Rejeitar ciclos, duração negativa e referências inválidas com indicação do item.

### Bloco B — Biblioteca e persistência

- [ ] **ST03 — Importar arquivos e faixas existentes.** Obter o áudio da biblioteca por adaptador de [upload-song.js](../upload-song.js). Copiar o conteúdo localmente, identificar por hash e conservar nome e formato. Converter regiões e marcadores compatíveis para o tempo do projeto e listar efeitos que precisam de revisão.
  - **Aceite** — importar dois arquivos homônimos distintos e a mesma fonte duas vezes sem colisão nem duplicação de bytes. Remover a faixa do player e reabrir o projeto.
- [ ] **ST04 — Salvar e recuperar.** Usar IndexedDB para rascunhos e blobs, com revisão anterior recuperável e gravação transacional. Consultar espaço, lidar com quota e conflitos entre abas. Oferecer religação por hash, cópia de segurança e abertura parcial quando faltar mídia.
  - **Aceite** — interromper uma gravação e recuperar a última revisão íntegra. Simular quota esgotada e impedir falsa confirmação de salvamento.

## Fase 2 — Edição multifaixa

### Bloco C — Linha do tempo

- [ ] **ST05 — Desenhar e navegar.** Biblioteca à esquerda, pistas e régua no centro, propriedades e mixer recolhíveis. Calcular picos em blocos e por nível de zoom. Respeitar os limites existentes de [song-state.mjs](../song-state.mjs) no player. Exibir uma representação simplificada enquanto a análise avança.
  - **Aceite** — navegar, ampliar no cursor e selecionar por teclado em uma gravação longa sem decodificar todas as pistas simultaneamente.
- [ ] **ST06 — Editar sem alterar fontes.** Mover, dividir, aparar, copiar, duplicar, excluir, alinhar a marcadores e agrupar clipes. Oferecer desfazer e refazer por comando, incluindo arrastos como uma única operação. Tornar explícita a escolha entre sobrepor e deslocar clipes seguintes.
  - **Aceite** — dividir e recompor um clipe preserva o áudio. Desfazer uma edição de grupo restaura todas as pistas e suas posições exatas.

### Bloco D — Transporte e mixer

- [ ] **ST07 — Sincronizar a prévia.** Agendar fontes no mesmo relógio Web Audio, recriando os nós ao buscar ou retomar. Calcular deslocamento relativo de cada clipe e cancelar eventos antigos. Reusar o planejamento de tempo no renderizador. Oferecer tocar seleção, repetir, pausar e voltar ao início.
  - **Aceite** — impulsos simultâneos continuam alinhados após busca, pausa e repetição. Parar libera os nós. A prévia fica fora de [mesa.js](../mesa.js).
- [ ] **ST08 — Mixar pistas e grupos.** Ganho, panorama, solo, mudo, medidores, pico de saída e fades de borda. Oferecer crossfade de potência constante e linear para sobreposições. Definir precedência de solo e mudo. Usar solo de monitoração sem alterar o render por acidente.
  - **Aceite** — testar silêncio, pistas correlacionadas, picos acima do limite e comparação com a soma conhecida. Alertar sobre saturação antes de exportar.

## Fase 3 — Acabamento

### Bloco E — Automação e efeitos

- [ ] **ST09 — Desenhar automações.** Começar com volume e panorama por pista, pontos com valor numérico, interpolação linear ou degrau e suavização de ganho. Mostrar o valor efetivo ao buscar no meio de uma curva. Distinguir automação da pista de fades vinculados ao clipe.
  - **Aceite** — uma busca na metade da curva produz o mesmo ganho que a reprodução desde o início. Copiar um clipe mantém os fades.
- [ ] **ST10 — Incorporar efeitos.** Auditar [effects-registry.js](../mixing/effects-registry.js) e separar criação de nós da interface. Habilitar primeiro filtros, eco e reverberação com bypass e ordem editável. Medir latência e cauda. Para velocidade, mudança de tom e reversão, documentar suporte, duração resultante e opção de pré-renderizar.
  - **Aceite** — prévia e arquivo exportado usam a mesma cadeia. Um efeito incompatível interrompe a publicação com explicação e opção de desativá-lo.

## Fase 4 — Publicação

### Bloco F — Renderização e compatibilidade

- [ ] **ST11 — Renderizar seleção, faixa ou grupo.** Depende de ST07–08. Compilar um plano comum de áudio para prévia e [OfflineAudioContext](https://developer.mozilla.org/en-US/docs/Web/API/OfflineAudioContext). Exportar WAV PCM e canais com origem e duração idênticas. Selecionar cauda preservada ou corte exato para loops. Estimar memória antes de alocar e oferecer seleção menor se exceder o limite medido.
  - **Aceite** — comparar uma soma de referência quadro a quadro, conferir cabeçalho, canais, duração e silêncio inicial. Cancelar descarta resultados incompletos.
- [ ] **ST12 — Publicar no player.** Criar cópia reproduzível, atribuir identidade estável, cadastrar SFX ou montar cena via [scene-build.js](../scene-build.js). Guardar vínculo com a revisão sem reaplicar efeitos já impressos. Preservar os dados leves de [scenes.js](../scenes.js) e carregar o áudio publicado antes de responder à prontidão.
  - **Aceite** — reiniciar, tocar por cena e atalho e receber o pedido da Mesa. Falha de publicação mantém a versão anterior.
- [ ] **ST13 — Garantir portabilidade dos presets.** Mapear leitura, gravação, atualização, remoção e importação desktop em `upload-song.js`, hoje orientadas a MP3. Aceitar formato explícito com leitura legada ou produzir MP3 real quando houver codificador. Não renomear WAV para MP3. Verificar disponibilidade de [server.js](../server.js) separadamente do desktop estático.
  - **Aceite** — salvar e reimportar preset antigo e novo, conferir tipo real do áudio e nomes repetidos. Sem servidor, publicar localmente e exportar WAV.

### Bloco G — Entrega do editor

- [ ] **ST14 — Empacotar o projeto e homologar.** Reunir manifesto, mídias e edições em pacote versionado. Validar tamanho, caminhos e hashes antes de importar. Excluir caches reconstruíveis. Repetir ST11–13 com ST09–10 ativos. Medir memória, tempo de abertura e resposta em projeto pequeno e em trilha longa no navegador e no desktop.
  - **Aceite** — abrir em outro perfil sem acesso às fontes originais, editar, renderizar e executar o [roteiro comum](README.md). Registrar limites medidos, atalhos e recuperação no tutorial.

**Fora da primeira entrega** — gravação multipista ao vivo, hospedagem de plugins externos e edição colaborativa. A primeira versão deve produzir uma trilha útil só com arquivos locais.
