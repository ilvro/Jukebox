# Fixtures de instrumentos (IN01a)

Material de teste do plano [instrumentos.md](../../../docs/instrumentos.md): a cena de 8 compassos, 120 BPM, 4/4 (16 s, 768.000 quadros a 48 kHz) do roteiro comum de validação. O protocolo de uso está em [instrumentos-validacao.md](../../../docs/instrumentos-validacao.md).

## O que é versionado e o que não é

- Versionados aqui (pequenos): `cena.json` (notas por stem, controles, metadados e o inventário de hashes) e `piano.mid` (SMF formato 0, 480 PPQ, 120 BPM, canal 0 com CC64, produzido pelo escritor SMF do próprio gerador a partir da variante `seca-48000`). Nenhum áudio.
- **Não versionado:** os WAVs. Eles são gerados localmente, fora do repositório e portanto fora da cópia do app desktop (que copia o Jukebox inteiro). O gerador recusa uma saída dentro do repositório e nunca escreve em `sample/`.
- **Licença:** todo o áudio é sintetizado por `scripts/gerar-fixtures-instrumentos.mjs` (osciladores, ruído e reverb próprios). Não há bancos de sons, amostras, modelos nem rede; não há licença de terceiros a registrar.

## Como gerar

```
node scripts/gerar-fixtures-instrumentos.mjs [--saida <dir>] [--gravar-fixtures]
```

- Saída padrão: `$XDG_CACHE_HOME/jukebox/fixtures-instrumentos` (ou `~/.cache/jukebox/fixtures-instrumentos`); um subdiretório por variante.
- `--gravar-fixtures` reescreve `cena.json` e `piano.mid` nesta pasta (use depois de mudar o gerador e atualize a tabela abaixo; o teste confere os hashes citados aqui).
- Demora cerca de 6 s e é determinístico: duas execuções produzem WAVs idênticos byte a byte.

## Parâmetros registrados

| Item | Valor |
| --- | --- |
| Versão do gerador | 1 |
| Seed (PRNG mulberry32) | 20261213 |
| Andamento / fórmula | 120 BPM, 4/4, 8 compassos (32 batidas de 0,5 s) |
| Quadros, 48 kHz seca | 768.000 |
| Quadros, 44,1 kHz | 705.600 (sintetizada direto da partitura em batidas, sem reamostragem) |
| Silêncio inicial | 0,5 s = 24.000 quadros (todas as notas e controles deslocados; 792.000 quadros) |
| Cauda longa | +4 s = 192.000 quadros (960.000), reverb Schroeder (4 combs + 2 allpass) de RT60 2,5 s, truncado em 20 s |
| Quantização | PCM 16-bit via `studio/wav.mjs`, sem dither; ganho mestre 0,75, sem clipping |
| Notas | `startFrame`, `durationFrames`, `pitch` 0-127, `velocity` 1-127, `channel` 0-15 em quadros da variante |

A soma estéreo (`soma.wav`) é a soma simples dos stems em float antes de quantizar; stems mono entram igualmente em L e R. A conversão de batidas para quadros é `round(batida * 0,5 * taxa) + offset`, e a duração é a diferença entre os quadros de fim e de início.

## Stems

| Stem | Canais | Canal MIDI | Conteúdo |
| --- | --- | --- | --- |
| `baixo` | 1 | 1 | Raízes em Am, F, C, G, duas por compasso. |
| `piano` | 2 | 0 | Acordes com pedal CC64 (desce no compasso, sobe 0,25 batida antes do fim); arpejos nos compassos 5-8. |
| `linha-vibrato` | 1 | 2 | Melodia com vibrato de 5,5 Hz e 30 cents (parte da síntese, não controle). |
| `bateria` | 1 | 9 | Kick 36, caixa 38, chimbal 42 procedurais. |
| `ambiente` | 2 | 3 | Pad de tríades de dois compassos, vozes ±7 cents abertas no estéreo. |
| `sobreposicao` | 1 | 4 e 5 | Duas vozes próximas: semitom afastadas nos compassos 1-4 e em uníssono (voz B +12 cents) nos compassos 5-8. |
| `soma` | 2 | - | Soma estéreo de referência dos seis stems. |

## Inventário e hashes

SHA-256 dos bytes de cada arquivo WAV (cabeçalho de 44 bytes mais PCM).


### `seca-48000` - Seca 48 kHz

Cena seca de 16 s a 48 kHz.

| Arquivo | Canais | Quadros | Taxa | SHA-256 |
| --- | --- | --- | --- | --- |
| `seca-48000/baixo.wav` | 1 | 768000 | 48000 | `071b8d158717d601cd4c4ed15c9c611aa75560351c77cbcc4d56386b7a3b5a54` |
| `seca-48000/piano.wav` | 2 | 768000 | 48000 | `8d8f89623e7405a89087a86dd5e5682867b95288d99446c5b7be7a9ecbf1cb8f` |
| `seca-48000/linha-vibrato.wav` | 1 | 768000 | 48000 | `128dd202d8bc9fce7359883a9feea9307f52993aa628e147142c667ddc520629` |
| `seca-48000/bateria.wav` | 1 | 768000 | 48000 | `d1e76705fcfa78416695d4e1259871de6f870b0985f0e2e2662694bb210be052` |
| `seca-48000/ambiente.wav` | 2 | 768000 | 48000 | `c9b0a441e82b325086dea0411641f3961f8546ce22580ea6370a63e9d5df9a25` |
| `seca-48000/sobreposicao.wav` | 1 | 768000 | 48000 | `cc5f69e3a36a9248606af9d7dfae855392412715d251beadc015b75daf4c59fa` |
| `seca-48000/soma.wav` | 2 | 768000 | 48000 | `78d8e105ed35d72970346969de2efe48164007454fdf9a59b8e6a6c1676ea895` |

### `seca-44100` - Seca 44,1 kHz

Mesma partitura sintetizada diretamente a 44,1 kHz (705.600 quadros).

| Arquivo | Canais | Quadros | Taxa | SHA-256 |
| --- | --- | --- | --- | --- |
| `seca-44100/baixo.wav` | 1 | 705600 | 44100 | `f204eab4b78d67b08b0f29461cdbabdc10d921b4990a4c9355fc360f9a7ac232` |
| `seca-44100/piano.wav` | 2 | 705600 | 44100 | `7db529f623bdc3153d6ca25d18528a28765caafd905f8b39d4ec26168d10e0f4` |
| `seca-44100/linha-vibrato.wav` | 1 | 705600 | 44100 | `e4defb992a45216291cd28a5443102884e9eca47db4ff12450a459400274a187` |
| `seca-44100/bateria.wav` | 1 | 705600 | 44100 | `ac3a619e56191b96d417eef7344242a0fe54cf74e11eaec8bbeaf22fdf966400` |
| `seca-44100/ambiente.wav` | 2 | 705600 | 44100 | `d227dcfdc135c661fc6aaad25e2175a6e548cbce324808ff0493a1867797cfb0` |
| `seca-44100/sobreposicao.wav` | 1 | 705600 | 44100 | `c5a7d7c993d33a3a9cd042cc96551f7b3352129c1bf399da111bd2be902b14d6` |
| `seca-44100/soma.wav` | 2 | 705600 | 44100 | `c916e5b6aee1d5c239189ac5ab2ba1bb5901982314f5e243fc74abf96baf965f` |

### `silencio-48000` - Silêncio inicial 48 kHz

Seca a 48 kHz com 0,5 s (24.000 quadros) de silêncio inicial; todas as notas deslocadas, comprimento final 792.000.

| Arquivo | Canais | Quadros | Taxa | SHA-256 |
| --- | --- | --- | --- | --- |
| `silencio-48000/baixo.wav` | 1 | 792000 | 48000 | `9be18f1b6c59215596079ccbc3bcb7754ff530a524587a74a147ac86b0b4f413` |
| `silencio-48000/piano.wav` | 2 | 792000 | 48000 | `e3b7927e001aecc0207c9fbdefb005b6e3bd604d13fac99bbfbd683e4c562d45` |
| `silencio-48000/linha-vibrato.wav` | 1 | 792000 | 48000 | `6494c2fb84d000d194cf2423f56150d65145950dd2b1da8a6ec8ccd234914953` |
| `silencio-48000/bateria.wav` | 1 | 792000 | 48000 | `b9c0bd0c3250f332c0569ed48d35c45251e4135b207fb5207b32c00074d6faac` |
| `silencio-48000/ambiente.wav` | 2 | 792000 | 48000 | `fd0c05749e733069266a0057a50d0446c7292de01713bbc0f2bbe2795f5bf4ee` |
| `silencio-48000/sobreposicao.wav` | 1 | 792000 | 48000 | `f8985cef3072fbac698d61290db7f94b19da940bd25f8aa53abd79e62df156f6` |
| `silencio-48000/soma.wav` | 2 | 792000 | 48000 | `113357a3afcd715065df13799c20f66eec57c46128d9a121af72e397250e2910` |

### `cauda-48000` - Cauda longa 48 kHz

Seca a 48 kHz mais 4 s (192.000 quadros) de cauda de reverberação longa (RT60 de 2,5 s, truncada); comprimento final 960.000.

| Arquivo | Canais | Quadros | Taxa | SHA-256 |
| --- | --- | --- | --- | --- |
| `cauda-48000/baixo.wav` | 1 | 960000 | 48000 | `a88f50cbcb93d2a87bdf204788da961578e9c88c7d4fd4c42af134353038024b` |
| `cauda-48000/piano.wav` | 2 | 960000 | 48000 | `81f1b9c22db753f2d6acc50f0799cce54fbbb9435d0e0c0a687a9fae428530ee` |
| `cauda-48000/linha-vibrato.wav` | 1 | 960000 | 48000 | `2c43dfb1ee03e9e445b6a91fe2d992ae0f7a444a288e6f3810f60f5adfaae946` |
| `cauda-48000/bateria.wav` | 1 | 960000 | 48000 | `863803a25218e424326bc69c6a2497803e62f35dda944d82c464f645714b511f` |
| `cauda-48000/ambiente.wav` | 2 | 960000 | 48000 | `d75723bcb98db803624feb3fd22d84e291229b3941b638798719980ca5f4744e` |
| `cauda-48000/sobreposicao.wav` | 1 | 960000 | 48000 | `c7e9f6f8601233eca424b2c94a60f2f5f17cf6d8c3881c0a45c763d2e8d137a2` |
| `cauda-48000/soma.wav` | 2 | 960000 | 48000 | `f06fea516402e3406af83fb4c9adc582ba1303c6f2dc25ab0fba8e83daa00262` |

### MIDI

| Arquivo | Bytes | SHA-256 |
| --- | --- | --- |
| `piano.mid` | 517 | `6844dd9b90c23970f7af6eb60ba6e54c1246dd3de7430ead2b42eb20a735d3bc` |

## Testes

`tests/instrumentos-fixtures.test.mjs` gera em memória (sem disco) as variantes `seca-48000` e `seca-44100` e confere quadros, canais, ausência de clipping, hashes deste inventário e as notas contra `cena.json`. As variantes `silencio-48000` e `cauda-48000` custam cerca de 1 a 1,5 s cada e só entram com `INSTRUMENTOS_FIXTURES_COMPLETO=1 npm test`; suas notas são sempre conferidas.
