# Tutorial e Limites — Instrumentos no Jukebox Studio (IN18b)

[Plano de instrumentos](instrumentos.md) · [Validação](instrumentos-validacao.md) · [Processador opcional](instrumentos-processador.md) · [Transcrição](instrumentos-transcricao.md) · [Bancos](instrumentos-bancos.md)

Este guia documenta os fluxos reproduzíveis de substituição, reforço, rejeição válida, recuperação sem banco e ciclo de vida do processador opcional local, sem necessidade de consultar o código-fonte.

> **Aviso de escopo:** o **caminho manual** (importação de stems/MIDI, edição no piano roll, síntese local `sampler-wav-v1` e publicação offline estéreo/stems) está operacional e verificado tecnicamente. **Nenhum alvo automático (separação ou transcrição neural) está aprovado para uso padrão** até que haja instalação local consentida de pesos homologados, medição em CPU/GPU e escuta cega humana com pelo menos 3 ouvintes.

---

## Roteiro 1 — Troca manual integral (MIDI + acompanhamento, sem modelos)

Use este fluxo quando você já possui o acompanhamento (stems) e o arquivo MIDI do instrumento que deseja trocar. Não exige processador local nem pesos neurais.

1. **Importe os stems de acompanhamento:** no Studio, importe os arquivos WAV (por exemplo `piano.wav`, `baixo.wav` e `bateria.wav`) escolhendo um stem como referência temporal.
2. **Importe a partitura MIDI:** carregue o arquivo `.mid` correspondente ao instrumento alvo (por exemplo `piano.mid`) na faixa de instrumentos. O andamento e as notas são convertidos para quadros do projeto.
3. **Revise no piano roll:** ajuste altura, duração, velocidade ou pedal (CC64) se necessário. O projeto preserva a revisão da partitura.
4. **Escolha o banco local (`sampler-wav-v1`):** selecione um banco registrado localmente (por exemplo um dos timbres de referência de teste) e escolha o modo **Substituir** (ou **Dobrar** para manter o original em paralelo).
5. **Compare antes de publicar:** use a comparação A/B (original vs troca, com e sem fundo) em volume equivalente.
6. **Publique offline:** exporte a mixagem **estéreo** pronta ou **stems individuais** (compatíveis com MA02). O áudio publicado toca normalmente com o Studio fechado e sem nenhum banco ou processador instalado.

---

## Roteiro 2 — Substituição parcial por região (compassos 5–8, margens, pedal e loop de bordas)

Use este fluxo para trocar apenas um trecho específico da música preservando o restante intacto.

1. **Defina a região alvo:** selecione os compassos desejados (por exemplo compassos 5–8, correspondentes aos quadros `384.000`–`767.999` a 48 kHz / 120 BPM).
2. **Configure margens de contexto:** mantenha margens antes e depois da região para que ataques próximos à borda e a cauda de decaimento/pedal não sejam cortados abruptamente.
3. **Verifique o pedal (CC64):** notas sustentadas por pedal antes ou durante o corte de região devem ter a duração da tecla conferida separadamente da cauda sonora.
4. **Faça loop nas bordas:** ative o loop de prévia sobre a transição de entrada (compasso 4→5) e de saída (compasso 8→9) para conferir se não há estalos, vazamento do timbre antigo ou degrau de volume.
5. **Aplique e publique:** confirme a troca na região; desfazer restaura integralmente os clipes originais.

---

## Roteiro 3 — Reforço vs substituição de bateria

1. **Modo Reforço (Dobrar):** cria uma nova receita/pista sintetizada em paralelo à bateria original, sem silenciar nem apagar a gravação original. Útil para somar peso em bumbo/caixa preservando ambiência e pratos reais.
2. **Modo Substituição:** silencia o clipe original na região escolhida e toca apenas a saída sintetizada.
3. **Limites práticos:** peças percussivas com vazamento de ambiência ou pratos sobrepostos exigem revisão manual de ataques e dinâmica; automação de bateria permanece **experimental/bloqueada**.

---

## Roteiro 4 — Rejeição válida (sobreposição densa / mistura difícil)

Recusar uma separação ou transcrição automática em misturas difíceis é o **comportamento esperado e correto**, não um defeito.

- **Sobreposição de vozes próximas ou em uníssono (`sobreposicao`):** quando dois instrumentos compartilham a mesma faixa de frequência ou uníssono, o isolamento automático não garante separação limpa.
- **Reverberação longa (`cauda-48000`, RT60 2,5 s):** a cauda do timbre original permanece misturada ao fundo mesmo após substituir o ataque.
- **Silêncio com detecção espúria:** se um trecho silencioso (`RMS < 1e-6`) gerar notas candidatas, a guarda de silêncio bloqueia a aceitação automática e exige revisão explícita do usuário.
- **O que fazer:** descarte a candidata automática (o projeto anterior permanece intacto) e use o **Roteiro 1 (manual)** ou **Roteiro 3 (reforço)**.

---

## Roteiro 5 — Recuperação e religação sem banco

Quando um projeto é reaberto em outro ambiente ou após a remoção de um banco de amostras:

1. **Nada é perdido:** as notas da partitura, a receita (com `bankHash` original) e qualquer áudio já sintetizado ou publicado permanecem intactos e tocando normalmente.
2. **Diagnóstico automático:** o Studio sinaliza a receita com banco ausente e mantém as notas editáveis.
3. **Religação explícita:** para renderizar novamente (após editar notas ou trocar de timbre), escolha explicitamente o mesmo banco reinstalado ou um novo banco local e execute **Religar**.
4. **Histórico preservado:** a receita anterior fica registrada (`supersedes`) e o comando **Desfazer** restaura os clipes anteriores.

---

## Roteiro 6 — Processador opcional local: instalação consentida, atualização com rollback e remoção limpa

O processador opcional roda localmente em loopback autenticado (`127.0.0.1`), fora da pasta `Jukebox/`, e nunca envia áudio para servidores remotos.

1. **Diretório de dados (fora do repositório):** padrão `$XDG_DATA_HOME/jukebox-processador` ou `~/.local/share/jukebox-processador`. Qualquer caminho dentro de `Jukebox/` é recusado para não contaminar o pacote desktop estático (`Mesa/dist-desktop/Jukebox`).
2. **Instalação consentida offline:** exige confirmação explícita do usuário (`accepted: true`), versão fixada e conferência de SHA-256 em streaming antes de ativar.
3. **Atualização com rollback automático:** novos artefatos são preparados em `staging/`; se qualquer arquivo estiver ausente ou com hash divergente, o staging é descartado e a versão anterior continua ativa sem alterações.
4. **Remoção limpa:** remover o diretório de dados do processador não toca projetos nem publicações do usuário. O Jukebox continua 100% funcional no modo manual.

---

## Direitos e licenças dos bancos de referência

Os três bancos de referência de teste usam o formato próprio `sampler-wav-v1` (descritor JSON + WAVs locais identificados por SHA-256, sem CDN):

| Banco de referência | Origem | Direitos e licença | Observação |
| --- | --- | --- | --- |
| `piano-teste` | Sintetizado proceduralmente por script próprio do projeto (parciais levemente inarmônicas, 2 camadas de velocidade). | Próprio do projeto Jukebox; sem material de terceiros. | **Timbre de teste, não realista.** |
| `caixa-de-musica-teste` | Parciais agudos de barra metálica sintetizados proceduralmente, sem loop. | Próprio do projeto Jukebox; sem material de terceiros. | **Timbre de teste, não realista.** |
| `cordas-teste` | Onda dente de serra filtrada com detune e vibrato lento, com loop de sustentação. | Próprio do projeto Jukebox; sem material de terceiros. | **Timbre de teste, não realista.** |

- **SF2 e SFZ:** fora desta fase (`FORMATO_NAO_SUPORTADO`). Nenhum banco gratuito de terceiros foi incluído no repositório.

---

## Inventário de suporte por ambiente e instrumento

| Capacidade / Alvo | Ambiente verificado | Modo manual | Automação (separação / transcrição) | Estado |
| --- | --- | --- | --- | --- |
| Importação de stems, MIDI e piano roll | Linux x64 (Node v22.23.4) | Disponível | Não se aplica | Aprovado tecnicamente |
| Síntese local `sampler-wav-v1` e religação | Linux x64 (Node v22.23.4) | Disponível | Não se aplica | Aprovado tecnicamente |
| Publicação offline (estéreo e stems MA02) | Linux x64 (Node v22.23.4) | Disponível | Não se aplica | Aprovado tecnicamente |
| Alvo `piano` | Linux x64 CPU (`GPU: nao-testada`) | Disponível (com MIDI) | **Bloqueado** (`experimental-bloqueado`) | Manual OK / Automático bloqueado |
| Alvo `baixo` | Linux x64 CPU (`GPU: nao-testada`) | Disponível (com MIDI) | **Bloqueado** (`experimental-bloqueado`) | Manual OK / Automático bloqueado |
| Alvo `bateria` | Linux x64 CPU (`GPU: nao-testada`) | Disponível (reforço/substituição manual) | **Bloqueado** (`experimental-bloqueado`) | Manual OK / Automático bloqueado |
| Alvo `sobreposicao` | Linux x64 CPU (`GPU: nao-testada`) | Rejeição válida recomendada | **Bloqueado** (`experimental-bloqueado`) | Rejeição válida |
| Processador opcional local (protocolo/ciclo de vida) | `linux-x64-cpu` | Opcional (fallback manual sempre ativo) | Sem pesos neurais instalados | Protocolo verificado; modelos ausentes |
| Windows / macOS / GPU | Não testados | Não verificado | Não suportado | Pendente |

---

## Critérios ainda não atingidos

Os itens abaixo permanecem explicitamente **pendentes** e impedem a aprovação de qualquer alvo automático para uso padrão:

1. **Escuta musical cega humana (`pendente-escuta-humana`):** exige pelo menos **3 ouvintes** e mediana proposta de **4/5** nas cinco dimensões (inteligibilidade, melodia, dinâmica, resíduos e naturalidade), usando a seed registrada `20261214`.
2. **GPU (`nao-testada`):** nenhuma medição de desempenho ou VRAM em GPU foi realizada neste ambiente.
3. **Pesos neurais externos não homologados:** `htdemucs-4stems`, `audio-separator-bs-roformer`, `yin-pyin-monofonico` e `basic-pitch` permanecem `ausente-localmente` e bloqueados até instalação local consentida e medição real.
4. **Reprodução do protocolo de IN01b em outro ambiente:** geração e conferência das fixtures e métricas em uma segunda máquina/sistema operacional ainda pendentes.
5. **Homologação auditiva em WebKitGTK/Mesa desktop:** os ensaios técnicos automatizados validam contratos, integridade e robustez em Node; a escuta real no navegador e no WebKitGTK continua necessária para fechamento musical.

---

## Como reproduzir a homologação técnica

```bash
node scripts/homologar-instrumentos.mjs
node scripts/homologar-instrumentos.mjs --json --saida ~/.cache/jukebox/homologacao-instrumentos
node --test tests/instrumentos-homologacao.test.mjs
```
