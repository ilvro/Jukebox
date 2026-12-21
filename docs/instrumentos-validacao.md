# Protocolo de validação de instrumentos

[Plano de instrumentos](instrumentos.md) · [Ordem de entrega e contratos](README.md) · [Fixtures](../tests/fixtures/instrumentos/README.md)

Protocolo e baseline da ficha IN01b. **Nenhum resultado abaixo foi medido ou escutado:** todas as linhas de resultado estão **pendentes** e só são preenchidas quando o protocolo for executado ao fim do plano (IN18a). Metas de qualidade são propostas do plano, não capacidades comprovadas.

Ferramentas: `scripts/gerar-fixtures-instrumentos.mjs` (material) e `scripts/avaliar-instrumentos.mjs` (medidas e ordem de escuta). Ambas são determinísticas, sem rede e sem dependências.

## 1. Material de ajuste e material de avaliação

A cena de referência tem 8 compassos, 120 BPM, 4/4, 16 s, 48 kHz (768.000 quadros). Os limites abaixo são em quadros da variante `seca-48000`; as demais variantes usam a mesma partitura em batidas (ver o README das fixtures).

| Uso | Material | Regra |
| --- | --- | --- |
| Ajuste | Compassos 1-4 (batidas 0-16, quadros 0-383.999) da variante `seca-48000`, todos os stems | Único material em que se pode escolher parâmetros, limiares, janelas, bancos e ferramentas candidatas. |
| Avaliação reservada | Compassos 5-8 (quadros 384.000-767.999) de `seca-48000`, onde ficam o arpejo do piano e o uníssono do caso de sobreposição | Não é usado para ajustar nada. |
| Avaliação de robustez | Variantes `seca-44100`, `silencio-48000` (início deslocado 24.000 quadros) e `cauda-48000` (RT60 2,5 s, +192.000 quadros), integrais | Idem; servem à taxa, ao alinhamento e à rejeição em mistura difícil. |
| Material do usuário | Trechos reais escolhidos antes da avaliação | **Pendente:** definir, com direitos, antes do fim do plano. Entra só como avaliação. |

Regras:

- Nenhuma decisão de limiar ou de aprovação é tomada olhando o material reservado. Se ele for usado para ajustar algo, deixa de ser reservado: registrar o fato e gerar nova cena (mudar a seed e a versão do gerador).
- O limiar numérico de SI-SDR para aprovar um alvo **não está fixado**. Será proposto com o material de ajuste e registrado aqui antes da primeira medida de avaliação.
- Fontes originais nunca são alteradas. Normalização, corte e conversões existem só nas cópias usadas na comparação.

## 2. Medidas por etapa

Seguem o "Protocolo comum de validação" do plano. A coluna "Como" indica a ferramenta.

| Etapa | Medida | Como |
| --- | --- | --- |
| Integridade e sincronismo | Hash, quadros, taxa, canais e deriva final | Hashes do inventário das fixtures; comprimentos divergentes ou erro acima de um quadro após compensação reprovam o grupo. |
| Separação | SI-SDR do alvo e do fundo, erro absoluto máximo, RMS do resíduo, escuta | `siSdr`, `erroAbsolutoMaximo` e `rms`; avaliar por alvo. Soma perfeita não prova isolamento. |
| Transcrição | Precisão, cobertura, F1, erro de duração, erros de oitava, tempo manual de correção | `parearNotas` (seção 3); curvas e pedal reportados à parte. |
| Substituição | Notas de 1 a 5 em inteligibilidade, melodia, dinâmica, resíduos e naturalidade, com e sem fundo, fones e caixas | Escuta cega com ordem da seção 5; metas propostas de mediana 4/5 por alvo com pelo menos três ouvintes. Sem ouvintes suficientes, o resultado musical fica pendente. |
| Robustez | Quota, conexão perdida, hash errado, fonte/banco/modelo ausente, job tardio, reinício | Casos de IN18a; resultado parcial nunca entra como válido. |
| Sessão e portabilidade | Studio fechado, processador removido, outro perfil, pacote ST14 | Casos de IN18a. |

### Silêncio e SI-SDR

`siSdr` calcula `alpha = <est,ref>/<ref,ref>`, alvo `alpha*ref` e ruído `est - alvo`, somando os canais. Se o RMS da referência é menor que 1e-6 (cerca de -120 dBFS), a razão não existe: o resultado traz `silencio: true`, `siSdrDb: null`, `erroAbsolutoMaximo` e `rmsErro`. Estimativa proporcional à referência dá `+Infinity`; estimativa sem componente da referência, `-Infinity`.

## 3. Pareamento de notas

Referência e estimativa são pareadas um-a-um por `parearNotas`:

1. Candidatos: mesma altura MIDI e `|startFrame_est - startFrame_ref| <= janela`, janela inclusiva de `round(50 ms * taxa)` quadros (2.400 a 48 kHz, 2.205 a 44,1 kHz).
2. Ordem: custo crescente `(|Δataque|, |Δduração|, índice da referência, índice da estimativa)`. Os índices são posições nos arrays de entrada.
3. Atribuição gulosa: percorre a lista e forma o par quando ambas as notas ainda estão livres. É reprodutível, mas não minimiza o custo total.
4. Sobras: falsos negativos (referência sem par) e falsos positivos (estimativa sem par).
5. Erros de oitava: o mesmo procedimento nas sobras com altura a ±12 e ataque dentro da janela. São só contados; continuam sendo falso negativo e falso positivo.
6. Métricas: precisão = pares/estimadas, cobertura = pares/referência, F1, erro médio de ataque e de duração (|Δ| em quadros e segundos; o erro médio com sinal é separado). Denominador zero dá `null`.

Duração, velocidade, pedal e curvas não entram no critério de par; são reportados separadamente. A duração de uma nota com pedal sustentado deve ser avaliada pela duração da tecla, não pelo som resultante.

Comando: `node scripts/avaliar-instrumentos.mjs notas <ref.json> <est.json> [--taxa N] [--janela-ms N]`. Cada arquivo é um array de notas ou `{ "notas": [...], "sampleRate": N }`; o resultado é JSON. Notas têm `startFrame`, `durationFrames` e `pitch` (como em `cena.json`).

## 4. Normalização de comparação

- Só para escuta e medidas relativas. `normalizarRmsParaComparacao` devolve cópias com o RMS levado a -20 dBFS (ganho único por estímulo) e nunca altera a fonte.
- Todos os estímulos de uma rodada passam pela mesma normalização antes de ouvir; o ganho aplicado é registrado. Estímulos com e sem fundo são normalizados após a soma.
- RMS não é loudness perceptivo (não usa ponderação K nem gating). Se a diferença de timbre fizer dois estímulos soarem em volumes diferentes, o ouvinte pode registrar o desvio; um medidor de loudness só entra se isso se mostrar um problema.
- Verificar clipping depois do ganho; se houver, reduzir o alvo da rodada inteira, não de um estímulo só.

## 5. Ordem de escuta

- Seed registrada da escuta cega: **20261214**. Mudar a seed só junto com uma nova rodada, registrando o motivo.
- Algoritmo: Fisher-Yates com PRNG `mulberry32(seed)`, de `i = n-1` até 1, `j = floor(rnd() * (i+1))`. A lista de estímulos é fornecida numa ordem fixa (alfabética pelo identificador).
- Comando: `node scripts/avaliar-instrumentos.mjs ordem <seed> <itens...>`. Exemplo conferido, que deve se repetir em qualquer ambiente:

```
node scripts/avaliar-instrumentos.mjs ordem 20261214 original troca-a troca-b troca-c fundo sem-fundo
→ original, troca-a, fundo, sem-fundo, troca-c, troca-b
```

- Os identificadores dos estímulos não revelam a condição ao ouvinte; a tabela de correspondência fica com quem aplica o teste.

## 6. Baseline manual e rejeição válida

Baseline: a troca manual do piano por outro timbre a partir do MIDI conhecido, com acompanhamento disponível, sem modelo nenhum. É o piso que qualquer automação precisa melhorar em tempo de correção ou qualidade para valer a pena. "Rejeição válida" é o caso em que recusar o alvo (ou mantê-lo experimental) é o resultado correto. Todos os valores abaixo estão **pendentes**.

| Cenário | Material | Medida | Resultado |
| --- | --- | --- | --- |
| Troca manual conhecida: piano por outro timbre nos compassos 5-8 com MIDI de `piano.mid` | `seca-48000` | Tempo total e número de correções manuais | **pendente** |
| Idem | `seca-48000` | Notas 1-5 nas cinco dimensões, com e sem fundo, mediana de pelo menos três ouvintes | **pendente** |
| Idem | `silencio-48000` | Erro de alinhamento em quadros (esperado: 24.000 compensados com erro de no máximo 1) | **pendente** |
| Idem | `cauda-48000` | Cauda de reverberação: comparar original, troca e soma, anotar vazamento do timbre antigo | **pendente** |
| Rejeição válida: alvo `sobreposicao` (vozes a um semitom ou em uníssono) | `seca-48000` | Aprovar ou rejeitar o isolamento por voz, com SI-SDR e escuta | **pendente** |
| Rejeição válida: piano na mistura com ambiente e cauda longa | `cauda-48000` | Aprovar ou rejeitar a separação do alvo | **pendente** |
| Rejeição válida: material do usuário em mistura densa | a definir | Aprovar ou rejeitar | **pendente** |

## 7. Reprodução em outro ambiente

1. `node scripts/gerar-fixtures-instrumentos.mjs --saida <dir>`; a saída lista arquivo, canais, quadros e SHA-256. Conferir com o inventário em `tests/fixtures/instrumentos/README.md`.
2. Medir notas com `avaliar-instrumentos.mjs notas`, ordem com `avaliar-instrumentos.mjs ordem`.
3. As funções de sinal (`siSdr`, `erroAbsolutoMaximo`, `rms`, `normalizarRmsParaComparacao`) são exportadas; a leitura de WAV para elas fica para os harnesses de IN10 e IN18.
4. Anotar em `instrumentos.md`, na **Nota:** da ficha, versões, comandos, ouvintes e desvios. Não há resultado de escuta neste documento até lá.
