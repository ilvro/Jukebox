# Separação e substituição de instrumentos

[Ordem de entrega e contratos](README.md) · [Studio](studio.md) · [Música adaptativa](musica-adaptativa.md)

**Objetivo** — escolher um trecho, ouvir um instrumento isolado e recriar sua execução com outro timbre. O trabalho acontece na preparação da campanha. A publicação contém áudio pronto. O player continua funcionando em uma máquina sem modelos, sintetizador ou conexão.

## Experiência desejada

O mestre quer transformar o piano de uma música de exploração em uma caixa de música quando os investigadores encontram uma boneca.

1. Seleciona oito compassos no Studio e escolhe **Trocar instrumento**.
2. Indica o canal de piano ou solicita uma prévia de separação. Ouve **Original**, **Piano isolado** e **Sem piano**. Se o piano ainda domina o acompanhamento, pode rever o isolamento antes de prosseguir.
3. Importa MIDI, desenha as notas ou pede transcrição. Corrige duas notas fantasmas e escolhe se preserva as pequenas variações de tempo.
4. Experimenta caixa de música, harpa e cordas sobre o mesmo acompanhamento. Compara volumes equivalentes, ajusta oitava, duração e espaço acústico.
5. Aplica a troca no trecho, mantém o restante intacto e publica duas versões alinhadas para [música adaptativa](musica-adaptativa.md). Pode voltar ao original a qualquer momento.

### Qual caminho oferecer

| Material disponível | Caminho | Limite que a interface deve mostrar |
| --- | --- | --- |
| MIDI e acompanhamento sem a parte original | Selecionar canal, ajustar tempo e renderizar outro instrumento | O resultado depende das articulações e do banco de sons. |
| Canal de áudio isolado e demais pistas | Transcrever ou importar notas, silenciar o canal e renderizar | Erros de notas são editáveis. |
| Música estéreo pronta | Separar, avaliar vazamento, transcrever e remixar | Pode sobrar instrumento no fundo ou desaparecer parte do acompanhamento. |
| MIDI e música pronta sem canal isolado | Obter acompanhamento primeiro ou oferecer sobreposição | Adicionar o novo som por cima mantém o original audível. |
| Instrumento misturado a vários outros no mesmo canal | Tentar separação especializada, delimitar região ou recriar manualmente | Não prometer isolamento individual de uma seção orquestral. |
| Bateria ou percussão | Mapear ataques para peças de um kit | Altura de nota não identifica de forma confiável cada peça. |

A primeira troca completa usa uma melodia limpa e um timbre de destino conhecido. Polifonia, percussão e instrumentos expressivos têm critérios próprios. Conversão neural direta de timbre pode ser pesquisada depois, sem condicionar o editor a um modelo específico.

## Fase 1 — Material de referência e edição manual

### Bloco A — Como julgar o resultado

- [ ] **IN01 — Produzir um conjunto de avaliação.** Além da [cena comum](README.md), gravar ou sintetizar exemplos próprios de baixo monofônico, piano com acordes e pedal, violino com vibrato, bateria, cordas sobrepostas e mixagem com eco. Guardar canais, soma, notas, andamento, ataques e trechos sem instrumento. Separar exemplos de ajuste e de avaliação final.
  - **Aceite** — cada caso tem uma referência reproduzível, origem registrada e uma pergunta de escuta. Incluir uma mistura difícil em que recusar a troca é uma resposta válida.
- [ ] **IN02 — Definir resultados e rastreabilidade.** Após ST02–04, versionar grupo, canal, função musical, origem manual ou estimada, compensação de atraso, intervalo, revisão de notas, instrumento, parâmetros, arquivo renderizado e relação com o original. Distinguir análise automática de correção manual.
  - **Aceite** — mudar o timbre reutiliza notas e separação. Alterar uma nota invalida a síntese correspondente. Reanalisar cria nova versão sem apagar correções.

### Bloco B — Canais independentes

- [ ] **IN03 — Importar e alinhar stems.** Após ST06–08, agrupar arquivos, escolher referência, converter taxa, ajustar deslocamento em quadros e preencher silêncio nas extremidades. Oferecer alinhamento por marcador, audição solo, mudo e reprodução conjunta. Avisar se duas versões apresentam deriva. Não esticar automaticamente.
  - **Aceite** — a soma de canais PCM de referência coincide com a mistura original dentro da tolerância de arredondamento. Silenciar o piano conserva baixo e percussão. Cortes de grupo mantêm a fase relativa.

**Primeira demonstração** — seguir para IN09 e IN11–14 com MIDI conhecido. Essa entrega permite provar a troca de instrumento mesmo antes de instalar um separador.

## Fase 2 — Separação de uma gravação pronta

### Bloco C — Pesquisa e processamento local

- [ ] **IN04 — Comparar separadores com o mesmo material.** Testar uma referência de quatro fontes e uma opção especializada. O [Demucs](https://github.com/facebookresearch/demucs) documenta baixo, bateria, voz e outros, além de uma variante experimental com guitarra e piano que relata vazamento no piano. Avaliar também uma alternativa mantida na data de implementação. Medir por instrumento e tipo de música.
  - **Aceite** — produzir tabela de qualidade, tempo por minuto de áudio, pico de RAM/VRAM, espaço, custo de instalação e suporte CPU/GPU. Documentar licença de código, pesos e redistribuição separadamente. Só habilitar os alvos aprovados.
- [ ] **IN05 — Prototipar o processador opcional.** Comparar processo auxiliar local no desktop e integração com o servidor de desenvolvimento. O [empacotamento da Mesa](../../Mesa/scripts/build-desktop.ts) copia o Jukebox estático. Não presumir Node, Python, GPU ou FFmpeg instalados. Definir descoberta de capacidades, versão de protocolo, instalação consentida, verificação de integridade, atualização e remoção.
  - **Aceite** — instalação limpa permite importação manual. Com processador instalado, executar um teste em CPU sem internet. Não incluir pesos, ambientes virtuais ou caches na pasta copiada para o desktop.
- [ ] **IN06 — Implementar fila e cache.** Receber IDs de mídia, intervalo, modelo e parâmetros validados. Estados de espera, execução, cancelamento, erro e conclusão. Se houver serviço HTTP, restringi-lo ao loopback, validar origem e sessão e impedir comandos ou caminhos arbitrários. Não expor processamento pelas rotas genéricas de [server.js](../server.js). Usar temporários privados, limites de espaço e publicação atômica.
  - **Aceite** — cancelar e reiniciar não deixa canais parciais válidos. Repetir trabalho idêntico reutiliza o resultado. Atualizar pesos invalida o cache correspondente. Nenhum áudio sai da máquina.

### Bloco D — Escuta, refinamento e aprovação

- [ ] **IN07 — Separar uma amostra antes da música inteira.** Permitir selecionar de 10 a 30 segundos com contexto extra de ambos os lados. Exibir alvos suportados, estimativa baseada no dispositivo e progresso. Para áudio longo, processar janelas sobrepostas, compensar latência e recortar o contexto antes de montar os canais.
  - **Aceite** — o trecho volta à posição original, sem alterar taxa, duração, estéreo ou silêncio inicial. Comparar uma nota sustentada que atravessa a emenda. Processar o arquivo completo apenas após escolha do mestre.
- [ ] **IN08 — Revisar a separação.** Alternar original, alvo, acompanhamento e soma reconstruída em loop com volumes comparáveis. Oferecer soma dos demais canais ou subtração do alvo alinhado da mistura. Ouvir o resíduo da reconstrução antes de escolher. Permitir atenuação parcial, reparo por região, fades e importação de um canal melhor.
  - **Aceite** — demonstrar um caso de vazamento e um de perda do acompanhamento. Permitir salvar como camada adicional, voltar ao original ou recusar a operação. Uma soma perfeita por subtração não comprova bom isolamento.

## Fase 3 — Recuperar e editar a execução musical

### Bloco E — Notas e tempo

- [ ] **IN09 — Importar, criar e exportar MIDI.** Após IN03, suportar seleção de pista e canal, andamento variável, compasso, início, duração, intensidade, pedal e curvas de altura. Manter o mapa de tempo original e o posicionamento em quadros do projeto. Permitir ancorar a primeira nota manualmente. Sinalizar eventos sem suporte.
  - **Aceite** — importar e reexportar uma frase com pausa inicial, mudança de andamento, acorde e pedal. Conferir os ataques contra o áudio, com tolerância de um pulso MIDI na reconversão.
- [ ] **IN10 — Transcrever o canal escolhido.** Após IN06 e IN09, comparar transcrição melódica e polifônica. Avaliar [Basic Pitch](https://github.com/spotify/basic-pitch), cujo projeto recomenda um instrumento por vez. Preservar saída bruta, confiança disponível, curvas e parâmetros. Permitir refazer apenas uma região e escolher como conciliar correções anteriores.
  - **Aceite** — medir precisão e cobertura de notas contra IN01, erros de oitava, duração e ataques perdidos. Exibir trechos duvidosos para revisão. Silêncio não deve gerar uma sequência de notas espúrias.

### Bloco F — Editor de notas

- [ ] **IN11 — Construir o piano roll.** Após IN09, sobrepor notas à forma de onda, tocar em loop, desenhar, apagar, dividir, unir, transpor, selecionar por altura e ajustar intensidade e duração. Oferecer escuta de uma nota, desfazer e comparação com a tomada original. Destacar notas inferidas de baixa confiança quando houver.
  - **Aceite** — corrigir uma oitava, remover duplicatas e recuperar uma nota ausente pelo teclado e pelo mouse. Reabrir com todas as correções preservadas.
- [ ] **IN12 — Preservar a interpretação.** Quantização opcional com intensidade ajustável, filtro de notas breves, legato, pedal, dinâmica e escolha da voz principal em acordes. Manter uma cópia anterior. Mostrar conflitos quando um instrumento monofônico recebe várias notas simultâneas.
  - **Aceite** — com ajustes neutros, a execução conserva o tempo original. Converter um acorde em melodia exige escolha explícita. Nunca descartar notas silenciosamente.

## Fase 4 — Substituição e publicação

### Bloco G — Instrumentos virtuais

- [ ] **IN13 — Criar um renderizador de instrumentos.** Após IN09 e ST11, definir interface para notas, controles, timbre, taxa e cauda. Comparar sampler local com banco SF2/SFZ compatível e síntese simples. Começar com piano, caixa de música e cordas sustentadas. Verificar direitos de distribuição dos bancos e do áudio renderizado. Permitir importar banco próprio.
  - **Aceite** — renderizar a mesma frase com três timbres offline. Informar extensão das notas, limites de polifonia e banco ausente. Uma versão já publicada continua tocando sem o banco.
- [ ] **IN14 — Trocar o instrumento em contexto.** Após IN11–13 e ST12, ouvir o novo timbre sobre o acompanhamento, ajustar registro, dinâmica, panorama, articulação e reverberação. Mostrar ganho do original e do substituto. Salvar receita e áudio em nova pista. Excluir o alvo antigo da soma quando a troca for integral.
  - **Aceite** — com canais conhecidos, trocar piano por caixa de música sem duplicar a melodia. Alternar original e versão, desfazer e publicar uma faixa que toca sem o Studio.

### Bloco H — Casos musicais difíceis

- [ ] **IN15 — Trocar somente parte da execução.** Após IN08, IN10 e IN14, oferecer seleção por região ou notas. Tratar ataques anteriores, pedal e caudas posteriores. Aplicar transição nas bordas e compensar a latência do timbre. Se uma nota estiver misturada a outras no mesmo áudio, explicar que o isolamento pode atingir o acorde inteiro.
  - **Aceite** — substituir os compassos 5–8 do exemplo. Fora da seleção e das margens de transição declaradas, o áudio seco permanece idêntico. Testar uma nota atravessando a borda.
- [ ] **IN16 — Criar fluxo próprio para bateria.** Detectar ataques, atribuir peças com revisão manual, ajustar sensibilidade, preservar variação de intensidade e permitir trocar só bumbo ou caixa. Quando não for possível remover uma peça, oferecer reforço em camada.
  - **Aceite** — ouvir a bateria original, o kit novo e a mistura. Verificar batidas próximas, notas fracas, duplicação de ataques e manutenção do andamento.
- [ ] **IN17 — Adaptar articulações.** Tratar notas fora da extensão, respirações, ataques lentos, vibrato, curvas de altura e sustentação. Oferecer perfis de destino e audição por frase. Permitir dobrar uma linha com outro instrumento sem destruir a tomada existente.
  - **Aceite** — comparar piano para cordas e baixo para sintetizador. Sinalizar incompatibilidades e permitir retornar à execução neutra.

### Bloco I — Qualidade e entrega

- [ ] **IN18 — Homologar por cenário.** Repetir IN01 em CPU e, quando disponível, GPU. Publicar uma faixa estéreo e exportar canais alinhados para MA02. Registrar falhas, tempo de correção manual e resultado das escutas abaixo. Atualizar o tutorial com exemplos de troca, reforço e recuperação.
  - **Aceite** — completar o fluxo estéreo até a publicação em pelo menos um alvo aprovado. Se nenhum atingir os critérios, manter a separação experimental e entregar o caminho manual de forma independente.

## Protocolo de avaliação

| Etapa | Medição | Decisão |
| --- | --- | --- |
| Sincronismo | Comprimento, taxa, canais, impulsos de referência e deriva no fim | Reprovar se o grupo final tiver comprimentos diferentes ou deslocamento técnico acima de um quadro após compensação. |
| Separação | Comparar alvo e fundo com referências conhecidas, medir SI-SDR onde aplicável e ouvir vazamento e artefatos | Avaliar por instrumento. Isolamento bom em baixo não aprova piano. |
| Transcrição | Parear notas por altura e ataque com janela inicial de 50 ms. Registrar precisão, cobertura, erros de duração e tempo de correção | Comparar com transcrição manual. Manter revisão explícita quando a automação não economizar trabalho. |
| Substituição | Escuta aleatória com volume equivalente em fones e caixas, com e sem acompanhamento | Avaliar inteligibilidade, melodia, dinâmica, resíduos e naturalidade de 1 a 5. Meta inicial de mediana 4 em cada item por alvo, com pelo menos três ouvintes. |
| Publicação | Testar espaço insuficiente, fonte perdida, banco ausente e máquina sem processador | A versão anterior e o projeto original devem permanecer íntegros. |

São metas propostas para os ensaios, sem resultados medidos até aqui. Registrar amostras e notas individuais, inclusive casos rejeitados. Não oferecer um percentual genérico de “qualidade” calculado apenas pela confiança do modelo.
