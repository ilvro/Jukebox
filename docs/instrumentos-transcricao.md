# Benchmark de Transcrição de Instrumentos (IN10a)

Relatório técnico da ficha **IN10a — Benchmark de notas** (`docs/instrumentos.md`).

## 1. Candidatos fixados

Catálogo definido em [`studio/instrumentos/transcricao.mjs`](../studio/instrumentos/transcricao.mjs) (`CANDIDATOS_TRANSCRICAO`):

| Candidato | Tipo | Versão fixada | Licença | Suporta confiança | Suporta pitch bend | Requer separação automática | Runtime local | Decisão atual |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `yin-pyin-monofonico` | Melódico monofônico | `pyin-ref-0.10` | ISC | Sim | Sim | Não | `ausente-localmente` | Bloqueado até instalação local e medição real |
| `basic-pitch` (`spotify/basic-pitch`) | Polifônico | `0.4.0` | Apache-2.0 | Sim | Sim | Não (recomendação oficial: um instrumento por vez) | `ausente-localmente` | Bloqueado até instalação local e medição real |
| `controle-canal-limpo` | Controle determinístico local | `1.0.0` | Interno (Jukebox) | Não | Não | Não | `disponivel-localmente` | Controle local do protocolo e canal limpo |

## 2. Contrato de tempo, confiança, pitch bend e silêncio

Implementado em `normalizarSaidaTranscricao` (`studio/instrumentos/transcricao.mjs`):

- **Tempos absolutos para quadros:** cada evento converte `origemSegundos + startSeconds` e `origemSegundos + endSeconds` via arredondamento único (`Math.round(seg * sampleRate)`), nunca acumulando deltas.
- **Preservação de proveniência:** `saidaBruta`, `metadadosModelo` (ferramenta, versão e parâmetros) e `origemSegundos` são conservados intactos.
- **Confiança (`confidence`):** incluída na nota apenas quando `suportaConfianca === true` e o modelo fornece número finito em `[0, 1]`. Ausência de confiança permanece `undefined` (nunca é inventada).
- **Pitch bend (`pitchBend`):** convertido para `controls` de tipo `'pitch-bend'` apenas quando `suportaPitchBend === true` e o modelo fornece eventos explícitos com `timeSeconds` e `value` finitos. Nunca são gerados bends sintéticos.
- **Guarda de silêncio:** se `rmsTrecho < 1e-6` (`LIMIAR_SILENCIO_RMS`) e ainda assim houver notas estimadas, a candidata é marcada com `silencioSuspeito: true` e a conciliação bloqueia aceitação (`SILENCIO_REQUER_REVISAO`) sem confirmação explícita do usuário.

## 3. Resultados reais executados

Comando executado:

```bash
node scripts/avaliar-transcricao.mjs
```

Protocolo: `parearNotas` (`scripts/avaliar-instrumentos.mjs`), taxa `48000 Hz`, janela de ataque `±50 ms`, fixtures `tests/fixtures/instrumentos/cena.json` (`variantes["seca-48000"]`).

| Candidato | Caso (`categoria`) | Ref | Est | VP | FP | FN | F1 | Erros de oitava | Erro médio ataque (quadros) | `silencioSuspeito` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `controle-canal-limpo` | `silencio` (`silencio`) | 0 | 0 | 0 | 0 | 0 | `n/a` | 0 | `n/a` | `false` |
| `controle-canal-limpo` | `baixo` (`monofonico`) | 16 | 16 | 16 | 0 | 0 | `1.0` | 0 | `0` | `false` |
| `controle-canal-limpo` | `piano` (`acorde-pedal`) | 48 | 48 | 48 | 0 | 0 | `1.0` | 0 | `0` | `false` |
| `yin-pyin-monofonico` | todos | — | — | — | — | — | `não medido` | — | — | — |
| `basic-pitch` | todos | — | — | — | — | — | `não medido` | — | — | — |

## 4. Decisão reproduzível por material

1. **Silêncio (`silencio`):** protegido por guarda explícita (`silencioSuspeito`). Nenhuma sequência espúria pode ser aceita automaticamente sem revisão e confirmação explícita.
2. **Monofônico (`monofonico`, ex.: baixo/melodia limpa):** canal manual limpo funciona sem exigir separação automática. O backend `yin-pyin-monofonico` permanece **bloqueado** (`habilitado: false`) até instalação local do runtime e medição real.
3. **Acorde/pedal (`acorde-pedal`, ex.: piano):** `basic-pitch` (Apache-2.0, recomendação oficial de um instrumento por vez) permanece **bloqueado** (`habilitado: false`) até instalação local do runtime e medição real de F1, erros de oitava, ataques e duração sob pedal sustentado.

Saídas gravadas em disco pelo CLI (`--saida <dir>`) recusam qualquer caminho dentro de `Jukebox/` (padrão externo: `~/.cache/jukebox/bench-transcricao`).
