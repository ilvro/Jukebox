# Instrumentos: experimento de banco de amostras (IN13a)

Pergunta: qual formato de banco o Jukebox/Studio executa na síntese de instrumentos (IN13b, IN14), sem nova dependência e sem CDN?
Este documento registra a decisão, o subconjunto suportado e o que ficou pendente. Nada foi baixado; o que depende de rede está marcado **a verificar**.

## Decisão

1. **Base: sampler WAV próprio, formato `sampler-wav-v1`**, descrito por `studio/instrumentos/instrumentos.mjs` e compilado em plano de vozes por `studio/instrumentos/sintese-plano.mjs`.
2. **SF2 e SFZ não estão habilitados nesta fase.** Nenhum importador, nenhuma dependência nova. O descritor rejeita `format` diferente de `sampler-wav-v1` (`FORMATO_NAO_SUPORTADO`).
3. Um banco é um descritor JSON (zonas, envelope, capacidades) mais WAVs locais **identificados por SHA-256**. O `instrument.bankHash` da receita é o hash canônico do descritor; as amostras são conferidas por hash (IN13b). Sem CDN: o banco vive no armazenamento local do projeto.
4. Falha ou limite de um formato avançado nunca bloqueia o sampler básico.

## Subconjunto suportado (`sampler-wav-v1`)

- Zonas: faixa de altura, faixa de velocidade, nota raiz, hash/taxa/quadros/bytes da amostra, ganho, loop opcional (`[startFrame, endFrame)` em quadros da amostra).
- Escolha de zona: cobre altura e velocidade; desempate por menor faixa de altura, menor faixa de velocidade, menor distância à raiz, menor id.
- Altura: transposição por razão de reprodução `2^((pitch - raiz + bend)/12)`; sem afinação fina, sem filtros, sem LFO, sem modulação.
- Envelope ADSR global do instrumento (em segundos no descritor, em quadros no plano). Release a partir do note-off efetivo.
- Pedal de sustain (CC64) por canal, só se `capabilities.pedal`; pitch bend por canal em degraus, só se `pitchBendRangeSemitones` for declarado. Sem declaração o plano **recusa** (padrão) ou ignora com aviso, nunca presume.
- Capacidades que bloqueiam o excesso: extensão (`minPitch`/`maxPitch`), polifonia máxima (sem roubo de voz), latência, cauda máxima, tamanho do banco. Limites de vozes totais e duração são do plano.
- Não suportado de propósito: roubo de voz, grupos de exclusão (choke), camadas por round-robin, cross-fade de velocidade, filtros por zona, reverberação do banco, efeitos. Quem precisar disso deve simplificar a partitura ou esperar uma versão nova do formato.

## Comparação

| Critério | Sampler WAV próprio (`sampler-wav-v1`) | SF2 (SoundFont 2) | SFZ |
| --- | --- | --- | --- |
| O que precisaria ser implementado | Já coberto: zonas, ADSR, loop, `playbackRate`. | Parser RIFF (`sfbk`, `pdta`, `sdta`), presets/instrumentos/zonas, 58 geradores (`initialAttenuation`, `coarseTune`, `sampleModes`, envelopes volume/modulação em timecents, filtro passa-baixa, LFOs), moduladores padrão (velocidade para atenuação etc.), amostras 16/24 bits, `exclusiveClass`. O subconjunto honesto seria só zonas, raiz, ADSR de volume e loop, o que equivale ao nosso sampler com um conversor. | Parser de texto (`<region>`, `<group>`, `<global>`, `#include`, `#define`), opcodes `sample`, `lokey/hikey`, `lovel/hivel`, `pitch_keycenter`, `loop_mode/start/end`, `ampeg_*`, `tune`, `volume`, `group/off_by`, `trigger`, `cutoff`; muitos bancos dependem de `#include`, caminhos relativos a vários arquivos e formatos de amostra (FLAC/OGG/WAV). |
| Risco de compatibilidade | Nenhum fora do que declaramos. | Alto: bancos reais usam moduladores, filtros e `exclusiveClass`; aceitar "SF2" e tocar diferente do esperado viola a regra de capacidades explícitas. | Alto: dialetos (SFZ v1, v2, ARIA, Sforzando); opcode desconhecido é ignorado por convenção, o que contradiz "sem descarte silencioso". |
| Licença do formato/bibliotecas JS | Código próprio. | Formato aberto, especificação publicada. Bibliotecas JS conhecidas (por exemplo SpessaSynth, js-synthesizer/FluidSynth compilado para WASM, TinySoundFont em WASM): **a verificar** licença e versão de cada uma antes de qualquer adoção; FluidSynth é LGPL (copyleft, relevante para WASM embutido). | Formato aberto. Players JS: **a verificar**. Sforzando/ARIA são proprietários, não servem de referência de código. |
| Licença dos bancos gratuitos | Amostras próprias (direitos nossos). | Bancos gratuitos populares (GM livres, "free SF2" de piano) têm licenças diversas, com restrições comuns de redistribuição ou de uso comercial: **a verificar, banco a banco**. Não incluir nenhum no repositório sem licença confirmada. | Idem; bibliotecas SFZ gratuitas (piano, cordas) variam entre CC0, CC-BY e licenças próprias: **a verificar**. |
| Tamanho | Pequeno e controlado por `maxBytes`. | De centenas de KB (GM minúsculo) a centenas de MB (piano de concerto). Decodificação inteira em memória: mesma preocupação de memória do Studio (`studio/recursos.mjs`). | Mesma ordem; amostras separadas em muitos arquivos. |
| Offline / WebKitGTK | Só APIs padrão: `OfflineAudioContext` + `AudioBufferSourceNode` com `playbackRate` e `loop`/`loopStart`/`loopEnd`. | Idem após converter para zonas; síntese completa (filtro, moduladores) exigiria AudioWorklet/WASM, mais um risco no WebKitGTK. | Idem. |
| Distribuição | Descritor + WAVs por hash, sem CDN. | Um arquivo grande por banco; sem CDN, vai do disco do usuário. | Pasta de arquivos; empacotar e conferir hash por arquivo. |

Consequência: o que um SF2/SFZ simples faz de útil (zonas, raiz, ADSR, loop) já é o `sampler-wav-v1`. O que sobra (moduladores, filtros, choke, round-robin) é justamente o que não conseguimos garantir sem implementar um sintetizador completo. Habilitar importação de SF2/SFZ só faz sentido numa ficha futura que traga um conversor para `sampler-wav-v1` com **relatório do que foi descartado, bloqueando a importação por padrão** quando algo relevante é perdido.

## Plano e execução: a mesma receita

- O plano (`compilarPlanoSintese`) é puro e determinístico: mesma partitura, mesmo descritor e mesmas opções produzem o mesmo `planHash`.
- A escuta e o render offline (IN13b) executam o mesmo plano: nenhuma decisão de voz (zona, razão, fim da voz) é tomada de novo no adaptador de áudio.
- Receita: `instrument.bankHash` = hash do descritor; `latencyFrames` e `tailFrames` vêm do plano (`camposDeReceita`).
- Execução prevista em Web Audio: um `AudioBufferSourceNode` por voz com `playbackRate` (valor inicial e `setValueAtTime` nos `rateSegments`), `loop`/`loopStart`/`loopEnd` convertidos de quadros para segundos, e um `GainNode` com o ADSR (ataque/decaimento a partir de `soundStartFrame`, release a partir de `releaseFrame`, parada em `endFrame`).

## Pendências e riscos

- **Homologação em WebKitGTK pendente.** O experimento só prova o contrato puro com testes unitários; dublês de Web Audio não provam alinhamento nem timbre. Falta, em IN13b, renderizar offline no navegador e no Mesa/WebKitGTK e medir o alinhamento do ataque com um impulso.
- O limite padrão de vozes totais (50.000) e de duração (3.600 s) são tetos de contrato, não medições. Memória de `AudioBuffer` por voz não foi medida; IN13b deve compartilhar o buffer decodificado por `sampleHash` entre vozes.
- `playbackRate` altera a duração e o timbre juntos (sem preservar formantes): longe da nota raiz o resultado soa artificial. Mapeamentos densos (uma amostra a cada poucos semitons) reduzem o problema.
- Licenças de bibliotecas JS e de bancos gratuitos acima estão **a verificar**; esta ficha não adiciona nenhuma.

## Timbres de referência de IN13b

Os três timbres são **timbres de teste, não realistas**, e não podem ser apresentados como piano, caixa de música ou cordas aprovados. Origem e direitos planejados:

| Timbre | Origem | Direitos |
| --- | --- | --- |
| Piano de teste | Amostras sintetizadas proceduralmente por script próprio (soma de parciais levemente inarmônicas, decaimento exponencial, ataque curto), uma amostra a cada 3 semitonos, 2 camadas de velocidade. | Do projeto (código e saída gerados por nós; sem material de terceiros). |
| Caixa de música de teste | Parciais agudos (razões inarmônicas de barra metálica) com decaimento rápido, sem loop. | Idem. |
| Cordas de teste | Dente de serra filtrada com leve detune e vibrato lento, com loop de sustentação. | Idem. |

- O script de geração fica em `scripts/` (IN13b), usa semente fixa, grava WAVs fora do repositório e registra no descritor o hash, a taxa, os quadros e os bytes de cada amostra, como em `scripts/gerar-fixtures-instrumentos.mjs`.
- O descritor de cada timbre declara em `description` a origem, o direito e que é "timbre de teste, não realista".
- Qualquer banco de terceiros só entra com licença confirmada e registrada aqui.
