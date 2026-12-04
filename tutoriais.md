# Plano de Implementação — Tutoriais Interativos e Guia Rápido do Jukebox

O Jukebox acumulou recursos muito poderosos para mestrar sessões ao vivo, mas grande parte deles depende de **gestos invisíveis** (arrastar com botão direito, clique do meio, `Ctrl + scroll`, duplo clique direito, segurar `Alt`, tecla `/`, menus de contexto em três lugares diferentes). Quem abre o aplicativo pela primeira vez vê apenas uma grade de músicas e botões básicos.

Este plano define um sistema de aprendizado completo em **três camadas**, com suporte bilíngue (**Português e Inglês**), seguindo o mesmo padrão de tutoriais guiados por dados já adotado no `Tabletop`, `Atlas`, `Atelie` e `Mesa`, adaptado para a stack vanilla JS/ESM do Jukebox.

---

## 1. Decisões Definidas

- **Escopo completo**: Guia Rápido consultável + Motor de Tutoriais Interativos + todas as **6 lições** + dicas contextuais discretas + testes automatizados.
- **Bilíngue (`PT` e `EN`)**: todo o conteúdo (Guia Rápido, pastas, lições, passos, cartões de conclusão e dicas discretas) existirá em **português** e **inglês**, com seletor `PT | EN` disponível no cabeçalho do painel de Guia/Tutoriais e no cartão flutuante do tutor.
  - Em português, os nomes dos botões atuais da interface em inglês aparecem em negrito (ex.: *Clique em **Show Player***), evitando ambiguidade enquanto a UI principal estiver em inglês.
  - Idioma inicial detectado por `navigator.language` (`pt*` → `pt`, demais → `en`), com troca instantânea (mesmo no meio de uma lição) e preferência salva em `localStorage` (`jukebox-tutorial-lang-v1`).

---

## 2. Inventário das "coisinhas" invisíveis do Jukebox

Levantamento direto do código-fonte de tudo o que um usuário novo dificilmente descobriria sozinho:

| Área | Recursos ocultos / não óbvios | Onde vive no código |
| :--- | :--- | :--- |
| **Busca Rápida (`Quick Search`)** | Abrir com `/` ou `Ctrl+K`; busca músicas, **cenas**, pastas e tags; `Enter` toca/ativa cena, **`Shift+Enter`** faz *Fade To*, **`Alt+Enter`** faz *Cut To*. | `quick-search.js` |
| **Cards & Organização** | Renomear clicando direto no título; arrastar cards para reordenar; **clique direito no card** abre 11 ações (`Fade In`, `Fade To`, `Cut To`, `Fade Out`, `Download`, `Reset`, `Edit Genres`, `Move to Folder`, `Set/Clear Hotkey`, `Delete`); filtros combináveis (`Now Playing` + tags); pastas virtuais (`Folders`) com renomear (`✎`) e excluir (`×`); `Compact View` persistente. | `upload-song.js`, `filters.js` |
| **Player ao Vivo (`Now Playing`)** | **`Duck`** (abaixa master suavemente para 25% durante narração e restaura ao clicar de novo); **`Pin` (alfinete)** mantém uma faixa ambiente tocando entre trocas de Cena e a exclui ao salvar nova cena; diferença entre pausar no Player (`⏸`, mantém estacionada e entra na Cena) vs clicar no card (para e remove); `Fade All` vs `Stop All`. | `player.js`, `scenes.js` |
| **Waveform — Zoom & Pan** | **`Ctrl + Roda do mouse`** dá zoom de até **32×** ancorado no cursor (a partir de 4× o tooltip mostra milissegundos); com zoom ativo, a roda do mouse normal rola horizontalmente; clicar no badge `2×` reseta o zoom. | `player.js` |
| **Waveform — Marcadores** | **Clique do meio (scroll click)** cria/remove marcador; snap automático ao clicar ou arrastar bordas; **clique direito no marcador** abre menu com `Smooth Skip`, `Cut To`, texto/rótulo, cor personalizada e **Automação (`Marker Event`)**: ao cruzar o marcador, dispara `Fade Out`, `Stop`, `Skip To` ou `Fade To` (para outro marcador, com opção *once*). | `player.js` |
| **Waveform — Regiões & Efeitos** | **Arrastar com botão direito** cria região (suporta **múltiplas regiões**); arrastar bordas com botão direito redimensiona (**segurar `Alt`** desliga snap); **duplo clique direito** no espaço vazio limpa todas as regiões e efeitos; **clique direito na região** abre `Play & Fade Out`, `Play & Stop`, cor da região e efeitos automáticos ao entrar na região (`Loop`, `Smooth Loop`, `Reverse`, `Speed`, `Pitch Shift`, `Echo`, `Reverb`, `Tremolo`, `Highpass`/`Lowpass` com presets *Wall*/*Underwater*, `Nightcore`, `Hell`). | `player.js`, `mixing/context-menu.js`, `mixing/effects-registry.js` |
| **Loops & Edição Permanente** | No `Smooth Loop`: **`▶ Preview Seam`** testa a emenda ao vivo e **`✦ Refine Seam`** ajusta automaticamente o fim para o melhor ponto de corte; submenu recolhido **`Audio Edit & Export`** tem **`Export Extended Loop…`** (gera MP3 ou MP4 com capa de 5–30 min, com opção de incluir Intro desde o início ou marcador anterior) e **`Delete Selected Region…`** (corta o trecho do áudio). Clicar em `Download` no card com loop ativo também abre o exportador de loop. | `mixing/context-menu.js`, `mixing/loop-export-ui.js` |
| **Hotkeys (`1–9`)** | Atribuir via clique direito → `Set Hotkey (1-9)`; tecla `1–9` dispara ou para a faixa; botão **`Hotkeys: Fade`** alterna entre `Fade`, `Cut` e **`Insert`** (toca por cima sem parar nada); botão **`FX`** no painel `Show Hotkeys` aplica efeitos automaticamente na faixa inteira quando acionada pela hotkey. | `upload-song.js` |
| **Cenas, Presets & Mesa** | `+ Save Current Mix` salva volumes, posições, regiões e efeitos; renomear cena inline e sobrescrever com `Update`; `Settings` controla duração de fade, transição suave ao remover filtros/velocidade, **micro-variação de pitch/volume em `sfx`** e imagem de fundo por preset; faixas com tag `sfx` + cenas são publicadas na campanha ativa da Mesa/Atlas. | `scenes.js`, `settings.js`, `mesa.js` |

---

## 3. Estratégia em 3 Camadas

Para atender tanto quem quer **aprender fazendo** quanto quem só quer **consultar um atalho no meio da sessão**:

### Camada 1 — Guia Rápido / Cheat Sheet (`Guide`)
Um painel consultável a qualquer momento pelo botão **`Guide`** na barra superior e pelo atalho de teclado **`?`** (fora de campos de texto).
- Inclui alternador **`PT | EN`** no cabeçalho.
- Organizado em seções curtas e escaneáveis:
  1. **Atalhos de Teclado / Keyboard Shortcuts** (`/`, `Ctrl+K`, `Enter` / `Shift+Enter` / `Alt+Enter`, `1–9`, `Esc`, `?`).
  2. **Gestos na Waveform / Waveform Gestures** (clique esquerdo, clique do meio, arrastar botão direito, arrastar borda + `Alt`, duplo clique direito, `Ctrl + Scroll`, scroll horizontal).
  3. **Menus de Contexto / Context Menus** (o que existe no clique direito do Card, da Região e do Marcador).
  4. **Fluxos de Sessão / Live Session Flows** (`Duck`, `Pin`, `Scenes`, `Hotkeys: Insert` + `FX`, `sfx` na Mesa/Atlas).
- Cada seção tem um botão **"Praticar nesta lição →" / "Practice in lesson →"** que inicia diretamente a lição interativa correspondente.

### Camada 2 — Tutoriais Interativos (Padrão da Plataforma)
Mesma filosofia já validada em `Tabletop`, `Atlas`, `Atelie` e `Mesa`:
- **Lições como dados** (`tutorial/lessons.js`): cada passo declara uma única vez seu alvo CSS/atributo (`target`), preparação automática de painel (`prepare`, ex.: abrir o Player ou o painel de Cenas) e condição de conclusão baseada em **estado real** (`done`), mantendo os textos bilíngues em `{ pt, en }` (`say`, `why`, `learned`).
- **Avanço por estado, não por clique cego**: o passo avança quando a condição se cumpre (ex.: `trackCount >= 1`, `hasMarker`, `hasRegion`, `regionHasEffect('lowpass')`, `hasHotkey`), permitindo que o usuário chegue ao resultado por qualquer caminho — e todo passo oferece **Voltar / Back**, **Pular / Skip** e **Sair / Exit**.
- **Ambiente de treino pronto**: se o usuário iniciar uma lição com a biblioteca vazia, o motor oferece carregar automaticamente o **Default Preset (`sample`)** (já embutido com músicas, ambientes e cenas), evitando que o tutorial trave pedindo arquivos MP3 locais.
- **Destaque visual não intrusivo**: anel de foco (`spotlight`) ao redor do controle alvo + cartão flutuante posicionado fora da área do controle, com progresso salvo em `localStorage` (`jukebox-tutorials-v1`).
- **Cartão de conclusão**: ao terminar uma lição, lista os atalhos/gestos aprendidos (`learned`) no idioma ativo e oferece ir direto para a próxima lição.

### Camada 3 — Descoberta Passiva na Própria Interface
Pequenos toques que ajudam quem nunca abrir o guia:
- **Barra de dica discreta** no rodapé do `player-container` (recolhível/escondível com `×`, salva em `localStorage`, respeitando `PT`/`EN`) mostrando os 3 gestos da waveform: clique do meio (marcador), arrastar botão direito (região e efeitos) e `Ctrl + scroll` (zoom).
- **Tooltips enriquecidos** em controles-chave (`Duck`, `Hotkeys: Fade`, `Pin`, `Fade All`, `Compact View`) explicando o comportamento real sem poluir o layout.
- **Convite único na primeira visita** (não bloqueante): um banner discreto na primeira vez que o Jukebox abre com biblioteca vazia oferecendo **Load Default Preset**, **Start Guided Tour** ou **Dismiss** (nunca reaparece depois de dispensado).

---

## 4. Currículo de Lições Interativas (6 Lições em 3 Pastas)

Curtas (2 a 4 minutos cada), todas disponíveis em **PT** e **EN**:

### Pasta 1 — Essenciais e Sessão ao Vivo / Essentials & Live Session
1. **Primeira sessão ao vivo / Your First Live Session** (~3 min)
   - Carregar um preset padrão (`Load Default Preset`), tocar uma faixa, abrir o Player (`Show Player`).
   - Testar `Duck` (abaixar para narração e restaurar), usar `Fade All` / `Stop All`.
   - Abrir a Busca Rápida com **`/`** ou **`Ctrl+K`** e disparar uma transição com **`Shift+Enter`** (*Fade To*).
2. **Transições, Hotkeys e Cenas / Transitions, Hotkeys & Scenes** (~4 min)
   - Clique direito num card → `Fade To` / `Cut To`.
   - Atribuir uma Hotkey (`1–9`), acionar pelo teclado, alternar `Hotkeys: Fade` → `Cut` → `Insert`, e configurar um efeito automático em `Show Hotkeys` → `FX`.
   - Combinar música + ambiente, fixar o ambiente com **`Pin`** (`📌`), salvar o mix em **`Scenes` → `+ Save Current Mix`** e alternar entre cenas vendo a camada fixada permanecer tocando.

### Pasta 2 — Waveform, Marcadores e Efeitos / Waveform, Markers & Effects
3. **Zoom e Marcadores na Waveform / Waveform Zoom & Markers** (~3 min)
   - Dar zoom na timeline com **`Ctrl + Scroll`**, rolar horizontalmente e resetar no indicador `×`.
   - Criar um marcador com o **clique do meio**.
   - Clique direito no marcador: dar nome, escolher cor, testar `Smooth Skip` e configurar um **`Marker Event`** (ex.: `Fade Out` ou `Fade To` para um segundo marcador).
4. **Regiões de Seleção e Efeitos / Selection Regions & Effects** (~4 min)
   - Criar uma região arrastando com o **botão direito** na waveform; redimensionar a borda (dica do `Alt` sem snap).
   - Clique direito na região → aplicar `Lowpass` e testar o preset **`Wall`** ou **`Underwater`**; experimentar `Play & Fade Out`.
   - Criar uma segunda região na mesma faixa e limpar tudo com **duplo clique direito** no espaço vazio.
5. **Loops Perfeitos e Exportação / Seamless Loops & Export** (~3 min)
   - Criar uma região e ativar **`Smooth Loop`**.
   - Ajustar o Crossfade, ouvir a emenda com **`▶ Preview Seam`** e otimizar o corte com **`✦ Refine Seam`**.
   - Abrir **`Audio Edit & Export`** → conhecer **`Export Extended Loop…`** (MP3/MP4 com Intro) e **`Delete Selected Region…`** (explicando que requerem o servidor local `node server.js`).

### Pasta 3 — Biblioteca, SFX e Integração com a Mesa / Library, SFX & Mesa Integration
6. **Organização, SFX e Mesa / Organization, SFX & Mesa** (~3 min)
   - Renomear título inline, arrastar card para reordenar, criar uma pasta (`Folders`) e mover faixa para ela.
   - Combinar filtros (`Filter by...`) + `Compact View`.
   - Editar gêneros (`Edit Genres`) para marcar **`sfx`**, ver a opção de micro-variação e fundo por preset em `Settings`, e entender como **Cenas** e faixas **`sfx`** aparecem automaticamente na campanha ativa da **Mesa / Atlas**.

---

## 5. Arquitetura Técnica

Sem dependências externas — 100% ESM vanilla, seguindo exatamente o estilo do Jukebox:

```
Jukebox/
├── tutorial/
│   ├── i18n.js            # Estado de idioma (pt/en), detecção inicial, persistência em localStorage e strings de interface do tutor/guia
│   ├── state-bridge.js    # Leitura somente-leitura do estado (faixas, player, marcadores, regiões, efeitos, hotkeys, cenas, zoom, duck)
│   ├── conditions.js      # Biblioteca de condições nomeadas (ex.: ['hasMarker'], ['regionHasEffect', 'lowpass'], ['ducked'])
│   ├── lessons.js         # Pastas, definições declarativas das 6 lições ({ pt, en }) e conteúdo estruturado do Guia Rápido ({ pt, en })
│   ├── tutor.js           # Motor do tutorial: anel spotlight, cartão flutuante com toggle PT|EN, preparação de painéis, polling/eventos, localStorage
│   ├── guide-ui.js        # Modal/drawer com 2 abas ("Tutoriais" + "Guia Rápido"), atalho ?, barra de dica do player e convite de 1ª visita
│   └── tutorial.css       # Estilos escopados (.jb-tutorial-*, .jb-guide-*) respeitando o tema escuro + verde (#2bdba0) do Jukebox
└── tests/
    └── tutorial.test.mjs  # Testes automatizados validando formato das lições, completude PT/EN, seletores no index.html e lógica do motor/condições
```

### Integração mínima com os arquivos existentes
- **`index.html`**:
  - Adicionar botão `Guide` na `.navbar-home-playlists` (ao lado de `Settings`).
  - Carregar `tutorial/tutorial.css` e `<script type="module" src="tutorial/guide-ui.js"></script>`.
  - Adicionar atributos estáveis `data-tutorial="..."` apenas onde não existe `id` único (ex.: botões dinâmicos de `Pin`, `Pause`, waveform, zoom).
- **`player.js` / `song-state.mjs`**:
  - Expor leitura somente-leitura do estado via `tutorial/state-bridge.js` (reaproveitando os getters existentes de `song-state.mjs`, `scenes.js`, `upload-song.js` e pequenos hooks somente-leitura para `isDucked`, `timelineZoom` e menus de contexto abertos) — sem alterar o comportamento do player.
- **Proteções importantes**:
  - Atalho `?` e controles do tutor nunca disparam quando `document.activeElement` é `INPUT`/`TEXTAREA` ou quando `Quick Search` / atribuição de Hotkey estão ativos.
  - O motor reage tanto a eventos DOM/customizados (`songsUpdated`, `scenesUpdated`, `jukeboxMixMudou`, `playbackUpdated`) quanto a um intervalo leve (250 ms) enquanto uma lição estiver ativa, para detectar ações puramente visuais (como zoom ou abertura de menu de contexto) sem poluir o código do player.
  - Trocar `PT | EN` re-renderiza imediatamente o Guia Rápido, o cartão do passo atual e a barra de dica sem perder o progresso.

---

## 6. Etapas de Implementação e Verificação

1. **Fase 1 — Infraestrutura Bilíngue e Guia Rápido (`Guide`)**
   - Criar `tutorial/i18n.js`, `tutorial/tutorial.css`, `tutorial/guide-ui.js` e o conteúdo estruturado do Guia Rápido em PT e EN.
   - Adicionar botão `Guide` na barra superior e atalho `?`.
   - Adicionar barra de dica discreta e recolhível no Player + melhorar tooltips de `Duck`, `Pin` e `Hotkeys`.
2. **Fase 2 — Motor de Tutoriais + Lições 1 e 2**
   - Implementar `tutorial/state-bridge.js`, `tutorial/conditions.js` e `tutorial/tutor.js` (spotlight, cartão flutuante com alternador `PT | EN`, progresso em `localStorage`, oferta automática de carregar o Default Preset se a biblioteca estiver vazia).
   - Implementar Lições **1 (Primeira sessão ao vivo)** e **2 (Transições, Hotkeys e Cenas)** em PT e EN.
3. **Fase 3 — Lições 3 a 6 + Convite de Primeira Visita**
   - Implementar Lições **3 (Zoom e Marcadores)**, **4 (Regiões e Efeitos)**, **5 (Loops Perfeitos e Exportação)** e **6 (Organização, SFX e Mesa)** em PT e EN.
   - Adicionar convite opcional de primeira visita (não bloqueante, dispensável permanentemente).
4. **Fase 4 — Testes e Empacotamento**
   - Criar `tests/tutorial.test.mjs` validando: integridade de todas as lições, **completude 100% PT e EN** em todos os textos, existência de todas as condições usadas, seletores válidos no `index.html` e transições do motor (`start`, `advance`, `back`, `skip`, `complete`, troca de idioma, `localStorage`).
   - Rodar toda a suíte de testes do Jukebox e atualizar o app desktop da Mesa com `npm --prefix Mesa run desktop:prep`.
