# Jukebox — planos de implementação

Proposta de 11/12/2026, com os três planos detalhados tecnicamente em 12/12/2026. **Estado em 13/12/2026:** o plano **[Studio](studio.md)** tem as Fases 1–5 (ST01–14) implementadas em código, com **394 testes unitários** (`npm test`), **0 erros de tipo** (`npm run typecheck`), roteiro reprodutível no Chromium 145 headless em [`studio-validacao.md`](studio-validacao.md) (8/8 casos) e guia de uso em [`studio-tutorial.md`](studio-tutorial.md); as caixas de entrega seguem abertas aguardando homologação humana/nativa (escuta auditiva física, Mesa/WebKitGTK após `desktop:prep` e sessão contínua de 30 minutos). O plano **[Instrumentos](instrumentos.md)** tem as Fases 1 e 2 (IN01a–IN03b, IN09, IN13, IN11, IN12 e IN14) implementadas em código (**619 testes unitários** no total do Jukebox, **0 erros de tipo**, 11/11 casos em `scripts/validar-studio.mjs` no Chromium 145 headless e validação em WebKitGTK 2.54.3 nativo via `scripts/validar-webkitgtk.py` sobre o pacote desktop estático), sem modelos homologados nem escuta auditiva física registrados. As Fases 3–5 (IN04–IN18: processador local, jobs, cache, separação revisável, transcrição, troca regional, bateria, articulação e homologação técnica) entraram em código em 14/12/2026, ainda sem entrada na interface (ST19) e com IN01b, IN04b e IN18a abertas à espera de escuta e de um separador real; **[Música adaptativa](musica-adaptativa.md)** tem as Fases 1 a 3 (MA01–MA12 e MA14a: autoria, relógio, memória, transporte, pedidos, publicação com reserva estéreo, preset portátil, cenas, controles e política para a mesa online) implementadas em código; o motor foi medido em Chromium, Firefox e WebKitGTK com `scripts/validar-adaptativa.mjs` e `scripts/validar-adaptativa-webkitgtk.py`, e a cena adaptativa passou por uma fumaça no Chromium, ainda sem escuta manual (Fase 4: MA13, MA14b–c e MA15). ST01–14, IN01–18 e MA01–19 são marcos estáveis; fichas com sufixo são as unidades de execução. **Revisão de 15/12/2026:** a conferência visual mostrou que o Studio expõe o modelo técnico (quadros, matriz, regras) e não segue a identidade de recorte. A Fase 6 do Studio (ST15–ST20) e a Fase 4 da música adaptativa (MA20–MA23) vêm antes das demais entregas e terminam num roteiro curto para o usuário conferir tudo de uma vez. A separação automática de instrumentos só ganha entrada na interface (ST19) depois que IN04–IN08 forem commitados. A tabela abaixo ordena as entregas entre os três; as dependências e a ordem técnica dentro de cada plano prevalecem sobre a ordem numérica dos IDs.

| Plano | Resultado para o mestre | Primeira tarefa |
| --- | --- | --- |
| [Studio](studio.md) | Montar uma trilha, ouvir e publicar uma versão independente do projeto | ST01 |
| [Separação e substituição de instrumentos](instrumentos.md) | Isolar uma parte, corrigir as notas e escolher outro instrumento | IN01 |
| [Música adaptativa](musica-adaptativa.md) | Preparar estados musicais e mudar a intensidade durante a sessão | MA01 |

## Ordem recomendada

| Entrega | Tarefas em ordem | Demonstração que libera a próxima entrega |
| --- | --- | --- |
| 1. Projeto recuperável | ST01–04 | Reabrir duas fontes alinhadas e recuperar uma fonte ausente. |
| 2. Primeira trilha | ST05–08, ST11–13 | Editar, ouvir e publicar uma mixagem simples que toca após reiniciar. |
| 3. Autoria completa | ST09–10, ST14 | Exportar a mixagem com automação e efeitos e recuperar o projeto em outra instalação. |
| 4. Troca controlada | IN01–03, IN09, IN13, IN11–12, IN14 | Trocar uma melodia com canal separado e arquivo MIDI fornecidos pelo usuário; renderizador disponível antes da escuta de notas. |
| 5. Trilha dinâmica | MA01–12 e MA14a, na ordem técnica do plano | Alternar três estados com canais preparados, comandos globais e política de reserva remota comprovados, sem modelos instalados. |
| 6. Música pronta | IN04–08, IN10, IN15–18 | Partir de uma gravação estéreo, avaliar a separação, corrigir a transcrição e publicar a troca. |
| 7. Studio para o usuário | ST15–ST19 e MA20–MA23, na ordem da [Fase 6 do Studio](studio.md#fase-6--fluxo-do-usuário-e-identidade) | Ajustar, fazer loop, juntar, tirar um instrumento e criar música adaptativa pelo modo simples, com a identidade da plataforma. |
| 8. Ensaio integrado | MA13, MA14b–c, MA15 | Ensaiar e executar a trilha com o Studio fechado na Mesa desktop. |
| 9. Conferência do usuário | ST20 | O usuário segue o roteiro curto de `docs/conferencia.md` e escuta o resultado; o editor avançado (MA16–19) é opcional e não bloqueia esta conferência. |
| 10. Fluxos musicais avançados | MA16–19 | Programar decisões no Studio, testar caminhos e publicar para o player. |

**Dois modos de autoria** — MA03–04 oferecem a matriz e a transição simples. MA16–19 integram o [editor compartilhado](../../Atlas/docs/plano/editor-de-fluxos.md) com FG13–15. O trabalho no canvas pode começar após MA04 e FG13. A reprodução básica, a separação e a substituição de instrumentos funcionam sem o editor avançado.

A ordem antecipa uma troca de timbre verificável. A avaliação de modelos em IN04 pode começar logo após IN01. A música adaptativa pode avançar após ST13 e IN03, mesmo se a pesquisa de separação automática atrasar. ST11 deve funcionar com a cadeia básica antes de ST09–10 e ser revalidada com efeitos em ST14.

**Exceções intencionais de numeração:** IN13 precede IN11 para fornecer escuta no piano roll; MA09 precede MA06 para limitar memória antes do transporte; MA14a precede MA11–12 para definir compatibilidade remota antes da entrega de sessão. IN15 permite troca regional manual sem IN08/IN10; esses marcos são exigidos quando a origem for automática. MA16 pode iniciar com MA04/FG13, mas publicação avançada espera runtime e homologação FG15.

## Contratos compartilhados

- **Projeto** é o rascunho editável. Cada revisão guarda fontes por identificador e hash, pistas, clipes, automação e extensões versionadas. Fontes originais são imutáveis. Nunca persistir URLs temporárias.
- **Grupo sincronizado** reúne canais separados da mesma composição, os *stems*. Todos usam o mesmo início, taxa de amostragem e comprimento em quadros de áudio. Um quadro contém uma amostra de cada canal. Intervalos usam início inclusivo e fim exclusivo. Converter segundos apenas nas interfaces. Mudanças de andamento ficam em uma grade separada.
- **Derivado** é um arquivo reconstruível. Registrar origem, intervalo, parâmetros, versão da ferramenta e hash do resultado. Uma edição invalida apenas os descendentes afetados. O cache pode ser descartado se o resultado publicado e as edições manuais estiverem preservados.
- **Publicação** congela uma revisão, áudio e metadados validados. O player recebe uma faixa convencional ou um pacote adaptativo com mixagem estéreo de reserva. Uma publicação continua tocando se o projeto mudar ou o processador for removido. Substituir uma versão em uso só com confirmação e depois de validar todos os arquivos.
- **Limite de execução**. Separação, transcrição, síntese e renderização pertencem à preparação. Na sessão o mestre só inicia, escolhe estados e encerra a reprodução. Nenhuma ação da prévia pode publicar no barramento da Mesa.

## Roteiro comum de validação

Produzir material de teste próprio com oito compassos a 120 BPM em 4/4, duração de 16 segundos, a 48 kHz. Usar piano, ambiente e percussão em canais separados, MIDI conhecido do piano e uma soma estéreo. Guardar também uma versão de 44,1 kHz, uma com silêncio inicial e outra com reverberação longa.

1. Montar a cena “Casa vazia”, salvar e reabrir. Confirmar os 768.000 quadros por canal na versão de 48 kHz.
2. Trocar o piano por uma caixa de música só nos compassos 5–8. Ouvir original, acompanhamento e resultado. Conferir os limites e desfazer.
3. Publicar exploração, tensão e combate. Mudar de estado no meio de um compasso, manter a exploração em repetição e encerrar com uma cauda.
4. Fechar o Studio, reiniciar o desktop sem processador e repetir. Verificar ainda uma cena antiga, um efeito por atalho e o caso de arquivo ausente.

## Como executar as tarefas

- Cada tarefa tem um responsável. Executar uma ficha por vez; delegação e paralelismo só quando solicitados. Registrar dependências, arquivos alterados, testes e evidências de escuta antes de marcar a caixa. Nos três planos, concluir todas as fichas de um marco antes de marcá-lo como entregue. Experimento sem alvo aprovado registra decisão negativa e limites; não marcar capacidade inexistente como implementada.
- Seguir [AGENTS.md](../AGENTS.md). Módulos novos com `// @ts-check`, testes puros em `tests/*.test.mjs`. Rodar `npm run typecheck` e `npm test` no Jukebox a cada entrega de código. Atualizar a preparação desktop conforme as regras da plataforma e validar navegador e WebKitGTK.
- Não editar `vendor/`. Se uma extensão do contrato da Mesa se tornar necessária, especificá-la primeiro em Atlas/mesa-core e testar compatibilidade com clientes antigos.
- Os nomes de módulos, tecnologias candidatas e metas de qualidade neste diretório são propostas. Registrar os resultados dos experimentos antes de fixar dependências ou prometer suporte a um instrumento.

## Padrão de planejamento

O [AGENTS.md](../AGENTS.md) define o processo. Um plano de produto descreve fluxos e resultados; uma ficha executável também define diagnóstico no código atual, decisões, dependências, arquivos a ler/alterar, passos técnicos, exclusões, testes, aceite e commit. Não usar extensão do documento como medida de qualidade.

Detalhar mais as fronteiras de alto custo de mudança: persistência, tempo, mídia, áudio e compatibilidade. Dividir sistemas inteiros em entregas verificáveis, separando domínio puro, I/O e interface. Manter decisões compartilhadas no cabeçalho e referenciá-las nas fichas. Registrar capacidade ainda não medida como hipótese e dar ao experimento uma decisão de saída.

Ao iniciar uma ficha futura, conferir suas referências contra o código e as entregas anteriores. O detalhamento reduz decisões improvisadas; não elimina revalidação nem autoriza implementar tarefas fora do pedido.
