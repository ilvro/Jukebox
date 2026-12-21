// @ts-check
// Planejador puro da troca de instrumento (IN14a): transforma uma partitura já sintetizada (plano + WAV renderizado
// e registrado por hash) em UM lote reversível do Studio: receita + saída, fonte, pista e clipe novos e, só em
// `substituir`, o mudo da pista do alvo original. Não renderiza, não decodifica e não toca armazenamento.
//
// Convenções:
// - O original NUNCA é alterado: nenhuma fonte, clipe, nota ou receita existente muda. `substituir` apenas liga
//   `muted` na(s) pista(s) do alvo (comando `mixer`, reversível); `dobrar` não silencia nada. Os dois modos são
//   explícitos: não há padrão.
// - Ancoragem: `ancoragemFrame` é o quadro do projeto onde cai o quadro 0 da partitura. Padrão: o quadro 0 da
//   fonte do alvo na linha do projeto (`startFrame - sourceOffsetFrame` do primeiro clipe do alvo), isto é, a
//   partitura foi extraída dessa fonte. Outra origem exige `ancoragemFrame` explícito.
// - Latência: o plano atrasa o som em `latencyFrames` (medido/declarado pelo instrumento). O render guarda esse
//   silêncio inicial; o clipe o oculta com `sourceOffsetFrame = latencyFrames` e `startFrame = ancoragemFrame`.
//   Resultado: o ataque da nota que começa em `n.startFrame` soa em `ancoragemFrame + n.startFrame` (equivale a
//   `startFrame = ancoragemFrame - latencyFrames` com o início já cortado, sem quadro negativo). A duração do
//   ataque artístico do timbre (rampa do envelope, transiente da amostra) NÃO é compensada.
// - A pista nova vai para o mesmo grupo do Studio da pista do alvo (ganho do grupo vale), com ganho 1 e pan 0.
//   A saída sintetizada NÃO entra como membro do grupo sincronizado (é derivada, não um stem gravado).
// - Receita idêntica já existente (mesma partitura/revisão, instrumento, parâmetros, taxa, latência e cauda) é
//   reaproveitada; a saída só acrescenta o hash. Atualizar receita cria outra (`supersedes`) e preserva as saídas.

import { aplicarComando, TIPOS_COMANDO } from '../comandos.mjs';
import { criarClipe, criarFonte, criarPista } from '../projeto.mjs';
import { ehQuadroValido } from '../tempo.mjs';
import { LIMITE_BYTES_ARQUIVO_DECODE, LIMITE_BYTES_TRABALHO_PCM, estimarBytesPcm } from '../recursos.mjs';
import { calcularTamanhoWav } from '../wav.mjs';
import { lerExtensaoInstrumentos } from './documento.mjs';
import { serializarCanonico } from './derivados.mjs';
import { atualizarReceita, criarReceita, listarIndisponibilidades, registrarSaidaReceita } from './revisoes.mjs';
import { localizarClipesDoMembro } from './comparacao.mjs';

export const MODOS_TROCA = Object.freeze(['substituir', 'dobrar']);

export const CODIGOS_TROCA = Object.freeze({
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    MODO_INVALIDO: 'MODO_INVALIDO',
    EXTENSAO_BLOQUEADA: 'EXTENSAO_BLOQUEADA',
    PARTITURA_INEXISTENTE: 'PARTITURA_INEXISTENTE',
    PLANO_DESATUALIZADO: 'PLANO_DESATUALIZADO',
    SAIDA_INCONSISTENTE: 'SAIDA_INCONSISTENTE',
    SEM_AUDIO: 'SEM_AUDIO',
    ALVO_INEXISTENTE: 'ALVO_INEXISTENTE',
    ALVO_SEM_CLIPES: 'ALVO_SEM_CLIPES',
    ALVO_COMPARTILHADO: 'ALVO_COMPARTILHADO',
    ANCORAGEM_INVALIDA: 'ANCORAGEM_INVALIDA',
    ORCAMENTO_EXCEDIDO: 'ORCAMENTO_EXCEDIDO',
    RESULTADO_INVALIDO: 'RESULTADO_INVALIDO',
    RECEITA_INEXISTENTE: 'RECEITA_INEXISTENTE',
    CLIPE_INCONSISTENTE: 'CLIPE_INCONSISTENTE',
});

/** @typedef {import('./sintese-plano.mjs').PlanoSintese} PlanoSintese */
/** @typedef {{ codigo: string, caminho: string, mensagem: string }} ErroTroca */

/** @param {string} codigo @param {string} mensagem @param {string} [caminho] @returns {{ ok: false, erro: ErroTroca }} */
const falha = (codigo, mensagem, caminho = '$') => ({ ok: false, erro: { codigo, caminho, mensagem } });

/**
 * Alvo da troca: membro de um grupo sincronizado, ou uma pista qualquer do projeto.
 * @typedef {{ grupoId: string, sourceId: string } | { trackId: string }} AlvoTroca
 */

/**
 * @typedef {Object} PedidoTroca
 * @property {'substituir' | 'dobrar'} modo
 * @property {string} scoreId Partitura (e revisão) que foi sintetizada.
 * @property {PlanoSintese} plano Plano compilado e renderizado (nunca recalculado aqui).
 * @property {{ hash: string, channels: number, frames: number, mimeType?: string, nome?: string }} saida WAV renderizado, já registrado por hash.
 * @property {AlvoTroca} alvo
 * @property {string} [instrumentoNome] Nome legível do timbre (vai à receita e ao nome da pista).
 * @property {Record<string, unknown>} [parametros] Parâmetros da receita (entram na chave de cache).
 * @property {number} [ancoragemFrame] Quadro do projeto do quadro 0 da partitura; ver convenção acima.
 * @property {string} [nomePista]
 */

/**
 * Orçamento do render e do arquivo antes de renderizar (ST03): memória de trabalho e tamanho decodificável.
 * @param {{ lengthFrames: number }} plano
 * @param {number} canais
 * @param {{ limiteBytesTrabalho?: number, limiteBytesArquivo?: number }} [limites]
 * @returns {{ ok: true, bytesFloat: number, bytesWav: number } | { ok: false, erro: ErroTroca }}
 */
export function verificarOrcamentoTroca(plano, canais, limites = {}) {
    const wav = calcularTamanhoWav(plano.lengthFrames, canais);
    if (!wav.ok) return falha(CODIGOS_TROCA.ORCAMENTO_EXCEDIDO, wav.mensagem, '$.plano.lengthFrames');
    const bytesFloat = estimarBytesPcm(plano.lengthFrames, canais);
    const limiteTrabalho = limites.limiteBytesTrabalho ?? LIMITE_BYTES_TRABALHO_PCM;
    const limiteArquivo = limites.limiteBytesArquivo ?? LIMITE_BYTES_ARQUIVO_DECODE;
    if (bytesFloat === null || bytesFloat + wav.bytesTotal > limiteTrabalho) {
        return falha(CODIGOS_TROCA.ORCAMENTO_EXCEDIDO, `O render exige cerca de ${(bytesFloat ?? 0) + wav.bytesTotal} bytes de memória, acima do teto de ${limiteTrabalho}. Troque um trecho menor.`, '$.plano.lengthFrames');
    }
    if (wav.bytesTotal > limiteArquivo) {
        return falha(CODIGOS_TROCA.ORCAMENTO_EXCEDIDO, `O WAV renderizado teria ${wav.bytesTotal} bytes, acima do limite de ${limiteArquivo} bytes que o Studio consegue decodificar. Troque um trecho menor.`, '$.plano.lengthFrames');
    }
    return { ok: true, bytesFloat, bytesWav: wav.bytesTotal };
}

/**
 * Pistas e clipes do alvo. `mudar` é a lista de pistas a silenciar em `substituir`.
 * @param {any} projeto
 * @param {import('./documento.mjs').DadosInstrumentos} dados
 * @param {AlvoTroca} alvo
 * @returns {{ ok: true, sourceId: string | null, pistas: any[], clipes: any[], grupoStudioId: string | null, ancoragemPadrao: number | null } | { ok: false, erro: ErroTroca }}
 */
export function resolverAlvoTroca(projeto, dados, alvo) {
    if ('trackId' in alvo) {
        const pista = projeto.tracks.find((/** @type {any} */ p) => p.id === alvo.trackId);
        if (!pista) return falha(CODIGOS_TROCA.ALVO_INEXISTENTE, `Pista inexistente: "${alvo.trackId}".`, '$.alvo.trackId');
        const clipes = projeto.clips.filter((/** @type {any} */ c) => c.trackId === pista.id);
        if (clipes.length === 0) return falha(CODIGOS_TROCA.ALVO_SEM_CLIPES, `A pista "${pista.id}" não tem clipes.`, '$.alvo.trackId');
        return { ok: true, sourceId: null, pistas: [pista], clipes, grupoStudioId: pista.parentGroupId, ancoragemPadrao: primeiraAncora(clipes) };
    }
    const grupo = dados.groups.find((g) => g.id === alvo.grupoId);
    if (!grupo) return falha(CODIGOS_TROCA.ALVO_INEXISTENTE, `Grupo sincronizado inexistente: "${alvo.grupoId}".`, '$.alvo.grupoId');
    if (!grupo.members.some((m) => m.sourceId === alvo.sourceId)) return falha(CODIGOS_TROCA.ALVO_INEXISTENTE, `"${alvo.sourceId}" não é membro do grupo.`, '$.alvo.sourceId');
    const { clipes } = localizarClipesDoMembro(projeto, grupo, alvo.sourceId);
    if (clipes.length === 0) return falha(CODIGOS_TROCA.ALVO_SEM_CLIPES, `O membro "${alvo.sourceId}" não tem clipes nas pistas do grupo.`, '$.alvo.sourceId');
    const ids = [...new Set(clipes.map((/** @type {any} */ c) => c.trackId))];
    const pistas = ids.map((id) => projeto.tracks.find((/** @type {any} */ p) => p.id === id));
    // Silenciar a pista silenciaria também clipes de outras fontes: bloqueia em vez de calar outro instrumento.
    for (const p of pistas) {
        const outro = projeto.clips.find((/** @type {any} */ c) => c.trackId === p.id && c.sourceId !== alvo.sourceId);
        if (outro) return { ok: false, erro: { codigo: CODIGOS_TROCA.ALVO_COMPARTILHADO, caminho: '$.alvo', mensagem: `A pista "${p.id}" também carrega o clipe "${outro.id}" de outra fonte. Separe o alvo em uma pista própria antes de trocar.` } };
    }
    return { ok: true, sourceId: alvo.sourceId, pistas, clipes, grupoStudioId: grupo.studioGroupId ?? pistas[0].parentGroupId, ancoragemPadrao: primeiraAncora(clipes) };
}

/** @param {any[]} clipes */
function primeiraAncora(clipes) {
    const primeiro = [...clipes].sort((a, b) => a.startFrame - b.startFrame || (a.id < b.id ? -1 : 1))[0];
    return primeiro.startFrame - primeiro.sourceOffsetFrame;
}

/**
 * Planeja a troca num único lote (uma entrada de histórico; desfazer restaura tudo).
 * @param {any} projeto
 * @param {PedidoTroca} pedido
 * @param {{ gerarId?: (prefixo?: string) => string }} [opcoes]
 */
export function planejarTroca(projeto, pedido, opcoes = {}) {
    const { modo, plano, saida } = pedido;
    if (!MODOS_TROCA.includes(modo)) return falha(CODIGOS_TROCA.MODO_INVALIDO, `Escolha explicitamente o modo: ${MODOS_TROCA.join(' ou ')}.`, '$.modo');
    if (!pedido.alvo || typeof pedido.alvo !== 'object') return falha(CODIGOS_TROCA.PARAMETRO_INVALIDO, 'Informe o alvo da troca.', '$.alvo');
    if (!saida || typeof saida.hash !== 'string' || saida.hash === '' || !Number.isSafeInteger(saida.channels) || saida.channels < 1) {
        return falha(CODIGOS_TROCA.PARAMETRO_INVALIDO, 'A saída renderizada precisa de hash e canais.', '$.saida');
    }

    const leitura = lerExtensaoInstrumentos(projeto);
    if (leitura.estado === 'futura') return falha(CODIGOS_TROCA.EXTENSAO_BLOQUEADA, 'A extensão de instrumentos é de versão futura: somente leitura.', 'extensions.instrumentos');
    if (leitura.estado === 'invalida') return falha(CODIGOS_TROCA.EXTENSAO_BLOQUEADA, leitura.problemas[0].mensagem, leitura.problemas[0].caminho);
    if (leitura.estado === 'ausente') return falha(CODIGOS_TROCA.PARTITURA_INEXISTENTE, `Partitura inexistente: "${pedido.scoreId}".`, '$.scoreId');
    const dados = leitura.dados;

    const partitura = dados.scores.find((p) => p.id === pedido.scoreId);
    if (!partitura) return falha(CODIGOS_TROCA.PARTITURA_INEXISTENTE, `Partitura inexistente: "${pedido.scoreId}".`, '$.scoreId');
    if (plano.scoreId !== partitura.id || plano.scoreRevision !== partitura.revision) {
        return falha(CODIGOS_TROCA.PLANO_DESATUALIZADO, `O plano é da revisão ${plano.scoreRevision} de "${plano.scoreId}", mas a partitura está na revisão ${partitura.revision}. Renderize de novo.`, '$.plano');
    }
    if (plano.sampleRate !== projeto.sampleRate) return falha(CODIGOS_TROCA.SAIDA_INCONSISTENTE, `O plano está em ${plano.sampleRate} Hz e o projeto em ${projeto.sampleRate} Hz.`, '$.plano.sampleRate');
    if (saida.frames !== plano.lengthFrames) return falha(CODIGOS_TROCA.SAIDA_INCONSISTENTE, `A saída tem ${saida.frames} quadros; o plano prevê ${plano.lengthFrames}.`, '$.saida.frames');
    const duracao = plano.lengthFrames - plano.latencyFrames;
    if (plano.voices.length === 0 || duracao <= 0) return falha(CODIGOS_TROCA.SEM_AUDIO, 'A partitura não produz áudio audível para trocar.', '$.plano');

    const alvo = resolverAlvoTroca(projeto, dados, pedido.alvo);
    if (!alvo.ok) return alvo;
    const ancoragem = pedido.ancoragemFrame ?? alvo.ancoragemPadrao;
    if (ancoragem === null || !ehQuadroValido(ancoragem)) return falha(CODIGOS_TROCA.ANCORAGEM_INVALIDA, 'A ancoragem deve ser um quadro inteiro >= 0.', '$.ancoragemFrame');

    const ger = opcoes;
    const reaproveitada = projeto.sources.find((/** @type {any} */ f) => f.hash === saida.hash);
    const fonte = reaproveitada ?? criarFonte({ hash: saida.hash, name: saida.nome ?? `${pedido.instrumentoNome ?? 'instrumento'}.wav`, mimeType: saida.mimeType ?? 'audio/wav', originalSampleRate: plano.sampleRate, channels: saida.channels, originalFrames: saida.frames, sampleRate: projeto.sampleRate }, ger);
    if (alvo.sourceId !== null && fonte.id === alvo.sourceId) return falha(CODIGOS_TROCA.SAIDA_INCONSISTENTE, 'A saída renderizada é idêntica à fonte do alvo.', '$.saida.hash');
    const pista = criarPista({ name: pedido.nomePista ?? `${pedido.instrumentoNome ?? 'Instrumento'} (sintetizado)`, parentGroupId: alvo.grupoStudioId }, ger);
    const clipe = criarClipe({ trackId: pista.id, sourceId: fonte.id, startFrame: ancoragem, sourceOffsetFrame: plano.latencyFrames, durationFrames: duracao }, ger);

    /** @type {Record<string, any>[]} */
    const estrutura = [{ tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA, ...(reaproveitada ? {} : { fontes: [fonte] }), pistas: [pista], clipes: [clipe] }];
    /** @type {string[]} */
    const silenciadas = [];
    if (modo === 'substituir') {
        const ajustes = alvo.pistas.filter((p) => !p.muted).map((p) => ({ alvo: 'pista', id: p.id, campo: 'muted', valor: true }));
        for (const a of ajustes) silenciadas.push(a.id);
        if (ajustes.length > 0) estrutura.push({ tipo: TIPOS_COMANDO.MIXER, ajustes });
    }
    const intermediario = aplicarComando(projeto, { tipo: TIPOS_COMANDO.LOTE, comandos: estrutura });
    if (!intermediario.ok) return { ok: false, erro: intermediario.erro };

    // Receita (reaproveita a idêntica) + saída, calculadas sobre o documento já com a estrutura.
    const campos = { instrument: { bankHash: plano.descriptorHash, ...(pedido.instrumentoNome ? { name: pedido.instrumentoNome } : {}) }, parameters: pedido.parametros ?? {}, sampleRate: plano.sampleRate, latencyFrames: plano.latencyFrames, tailFrames: plano.tailFrames };
    const chave = (/** @type {any} */ r) => serializarCanonico({ s: r.scoreId, v: r.scoreRevision, i: r.instrument, p: r.parameters, r: r.sampleRate, l: r.latencyFrames, t: r.tailFrames });
    const alvoChave = chave({ scoreId: partitura.id, scoreRevision: partitura.revision, ...campos });
    const existente = dados.recipes.find((r) => chave(r) === alvoChave);
    let documento = intermediario.documento;
    /** @type {string} */
    let receitaId;
    if (existente) receitaId = existente.id;
    else {
        const c = criarReceita(documento, { scoreId: partitura.id, scoreRevision: partitura.revision, ...campos }, ger);
        if (!c.ok) return c;
        documento = c.documento;
        receitaId = c.recipeId;
    }
    const s = registrarSaidaReceita(documento, receitaId, saida.hash);
    if (!s.ok) return s;

    const comando = { tipo: TIPOS_COMANDO.LOTE, comandos: [...estrutura, s.direta] };
    const final = aplicarComando(projeto, comando);
    if (!final.ok) return { ok: false, erro: { codigo: CODIGOS_TROCA.RESULTADO_INVALIDO, caminho: final.erro.caminho, mensagem: final.erro.mensagem } };
    return {
        ok: /** @type {const} */ (true),
        comando,
        documento: final.documento,
        direta: final.direta,
        inversa: final.inversa,
        modo,
        receitaId,
        receitaReaproveitada: existente !== undefined,
        fonteId: fonte.id,
        fonteReaproveitada: reaproveitada !== undefined,
        pistaId: pista.id,
        clipeId: clipe.id,
        silenciadas,
        pistasAlvo: alvo.pistas.map((p) => p.id),
        ancoragemFrame: ancoragem,
    };
}

/**
 * Opções de monitoração PRIVADA (fora do documento) para `compilarPlano` no modo `escuta`: comparar o original,
 * o resultado ou os dois, sem mexer em mudo/solo do documento nem na publicação.
 * @param {{ pistaId: string, pistasAlvo: string[] }} troca
 * @param {'original' | 'resultado' | 'ambos'} vista
 * @returns {{ mudoPrivado: string[], solo: string[] }}
 */
export function opcoesEscutaComparacao(troca, vista) {
    if (vista === 'original') return { mudoPrivado: [troca.pistaId], solo: [] };
    if (vista === 'resultado') return { mudoPrivado: troca.pistasAlvo, solo: [] };
    return { mudoPrivado: [], solo: [] };
}

/**
 * Ganho de MONITORAÇÃO (linear, fora do documento) que iguala o nível do resultado ao do original para ouvir a
 * diferença de timbre e não de volume. Nunca altera o áudio, o clipe nem a pista: quem quiser persistir ajusta o
 * ganho da pista pelo mixer (desfazível).
 * @param {number} nivelOriginal RMS (ou pico) do original, linear > 0.
 * @param {number} nivelResultado RMS (ou pico) do resultado, linear > 0.
 * @param {{ limiteDb?: number }} [opcoes] Teto do ajuste (padrão ±24 dB).
 * @returns {{ ganho: number, db: number, limitado: boolean }}
 */
export function sugerirGanhoMonitoracao(nivelOriginal, nivelResultado, opcoes = {}) {
    const limite = opcoes.limiteDb ?? 24;
    if (!(nivelOriginal > 0) || !(nivelResultado > 0) || !Number.isFinite(nivelOriginal) || !Number.isFinite(nivelResultado)) return { ganho: 1, db: 0, limitado: false };
    const db = 20 * Math.log10(nivelOriginal / nivelResultado);
    const limitado = Math.abs(db) > limite;
    const dbFinal = Math.max(-limite, Math.min(limite, db));
    return { ganho: Math.pow(10, dbFinal / 20), db: dbFinal, limitado };
}

/**
 * Pico e RMS (linear) de canais PCM, para comparar volumes sem alterar nada.
 * @param {ArrayLike<number>[]} canais
 * @returns {{ pico: number, rms: number }}
 */
export function medirNivel(canais) {
    let pico = 0;
    let soma = 0;
    let n = 0;
    for (const c of canais) {
        for (let i = 0; i < c.length; i++) {
            const a = Math.abs(c[i]);
            if (a > pico) pico = a;
            soma += c[i] * c[i];
        }
        n += c.length;
    }
    return { pico, rms: n > 0 ? Math.sqrt(soma / n) : 0 };
}

// ---------------------------------------------------------------------------
// Recuperação sem banco e religação (IN14b)
// ---------------------------------------------------------------------------

/**
 * Diagnóstico de um projeto reaberto: o que depende de banco/sintetizador e o que continua funcionando sem eles.
 * Só lê. As notas e a receita permanecem editáveis; as fontes sintetizadas continuam tocando (são mídia comum);
 * `religar` é a única ação que exige o banco.
 * @param {any} documento
 * @param {import('./revisoes.mjs').Capacidades} [capacidades] Bancos (hash do descritor) disponíveis agora.
 * @returns {{ notasEditaveis: boolean, semBanco: Array<{ receitaId: string, bankHash: string, mensagem: string, scoreId: string, scoreRevision: number, desatualizada: boolean, fontes: Array<{ id: string, hash: string, disponivel: boolean }>, clipes: string[], acao: { tipo: 'religar', receitaId: string } }> }}
 */
export function diagnosticarRecuperacao(documento, capacidades = {}) {
    const leitura = lerExtensaoInstrumentos(documento);
    if (leitura.estado !== 'suportada') return { notasEditaveis: leitura.estado === 'ausente', semBanco: [] };
    const dados = leitura.dados;
    const semBanco = listarIndisponibilidades(documento, capacidades)
        .filter((i) => i.tipo === 'banco')
        .map((i) => {
            const receita = /** @type {import('./documento.mjs').Receita} */ (dados.recipes.find((r) => r.id === i.id));
            const partitura = dados.scores.find((p) => p.id === receita.scoreId);
            const fontes = documento.sources.filter((/** @type {any} */ f) => receita.outputHashes.includes(f.hash));
            const ids = new Set(fontes.map((/** @type {any} */ f) => f.id));
            return {
                receitaId: receita.id,
                bankHash: receita.instrument.bankHash,
                mensagem: `${i.mensagem} O áudio já sintetizado continua tocando; religue um banco para sintetizar de novo.`,
                scoreId: receita.scoreId,
                scoreRevision: receita.scoreRevision,
                desatualizada: partitura !== undefined && partitura.revision !== receita.scoreRevision,
                fontes: fontes.map((/** @type {any} */ f) => ({ id: f.id, hash: f.hash, disponivel: f.availability === 'disponivel' })),
                clipes: documento.clips.filter((/** @type {any} */ c) => ids.has(c.sourceId)).map((/** @type {any} */ c) => c.id),
                acao: /** @type {const} */ ({ tipo: 'religar', receitaId: receita.id }),
            };
        });
    return { notasEditaveis: true, semBanco };
}

/**
 * Religa uma receita: com a síntese refeita (mesmo banco de novo, ou outro escolhido EXPLICITAMENTE, ou notas
 * editadas desde o último render), troca a fonte dos clipes que tocam a saída antiga pela nova num único lote.
 * Versões anteriores permanecem: a receita antiga fica (`supersedes`) com suas saídas, a fonte antiga continua no
 * projeto e `desfazer` restaura os clipes. Posição de cada clipe preservada em quadros de NOTA (o recorte de
 * origem acompanha a nova latência); fades e ganho do clipe, e a pista, não mudam.
 * Sem mudança real (mesma receita, mesmo áudio, clipes já nele) devolve `semMudanca: true` e nenhum comando.
 * @param {any} projeto
 * @param {{ receitaId: string, plano: PlanoSintese, saida: { hash: string, channels: number, frames: number, mimeType?: string, nome?: string }, instrumentoNome?: string, clipeIds?: string[] }} pedido
 * @param {{ gerarId?: (prefixo?: string) => string }} [opcoes]
 */
export function planejarReligacao(projeto, pedido, opcoes = {}) {
    const { plano, saida } = pedido;
    const leitura = lerExtensaoInstrumentos(projeto);
    if (leitura.estado === 'futura') return falha(CODIGOS_TROCA.EXTENSAO_BLOQUEADA, 'A extensão de instrumentos é de versão futura: somente leitura.', 'extensions.instrumentos');
    if (leitura.estado === 'invalida') return falha(CODIGOS_TROCA.EXTENSAO_BLOQUEADA, leitura.problemas[0].mensagem, leitura.problemas[0].caminho);
    if (leitura.estado === 'ausente') return falha(CODIGOS_TROCA.RECEITA_INEXISTENTE, `Receita inexistente: "${pedido.receitaId}".`, '$.receitaId');
    const dados = leitura.dados;
    const receita = dados.recipes.find((r) => r.id === pedido.receitaId);
    if (!receita) return falha(CODIGOS_TROCA.RECEITA_INEXISTENTE, `Receita inexistente: "${pedido.receitaId}".`, '$.receitaId');
    const partitura = dados.scores.find((p) => p.id === receita.scoreId);
    if (!partitura) return falha(CODIGOS_TROCA.PARTITURA_INEXISTENTE, `Partitura inexistente: "${receita.scoreId}".`, '$.receitaId');
    if (!saida || typeof saida.hash !== 'string' || saida.hash === '' || !Number.isSafeInteger(saida.channels) || saida.channels < 1) return falha(CODIGOS_TROCA.PARAMETRO_INVALIDO, 'A saída renderizada precisa de hash e canais.', '$.saida');
    if (plano.scoreId !== partitura.id || plano.scoreRevision !== partitura.revision) return falha(CODIGOS_TROCA.PLANO_DESATUALIZADO, `O plano é da revisão ${plano.scoreRevision}, mas a partitura está na revisão ${partitura.revision}. Renderize de novo.`, '$.plano');
    if (plano.sampleRate !== projeto.sampleRate) return falha(CODIGOS_TROCA.SAIDA_INCONSISTENTE, `O plano está em ${plano.sampleRate} Hz e o projeto em ${projeto.sampleRate} Hz.`, '$.plano.sampleRate');
    if (saida.frames !== plano.lengthFrames) return falha(CODIGOS_TROCA.SAIDA_INCONSISTENTE, `A saída tem ${saida.frames} quadros; o plano prevê ${plano.lengthFrames}.`, '$.saida.frames');
    if (plano.voices.length === 0 || plano.lengthFrames - plano.latencyFrames <= 0) return falha(CODIGOS_TROCA.SEM_AUDIO, 'A partitura não produz áudio audível.', '$.plano');

    const fontesAntigas = new Map(projeto.sources.filter((/** @type {any} */ f) => receita.outputHashes.includes(f.hash)).map((/** @type {any} */ f) => [f.id, f]));
    let clipes = projeto.clips.filter((/** @type {any} */ c) => fontesAntigas.has(c.sourceId));
    if (pedido.clipeIds) {
        const alvos = new Set(pedido.clipeIds);
        const inexistente = pedido.clipeIds.find((id) => !clipes.some((/** @type {any} */ c) => c.id === id));
        if (inexistente) return falha(CODIGOS_TROCA.ALVO_INEXISTENTE, `O clipe "${inexistente}" não toca uma saída desta receita.`, '$.clipeIds');
        clipes = clipes.filter((/** @type {any} */ c) => alvos.has(c.id));
    }
    if (clipes.length === 0) return falha(CODIGOS_TROCA.ALVO_SEM_CLIPES, `Nenhum clipe do projeto toca uma saída da receita "${receita.id}".`, '$.receitaId');

    const mudancas = {
        scoreRevision: partitura.revision,
        instrument: { bankHash: plano.descriptorHash, ...(pedido.instrumentoNome ?? receita.instrument.name ? { name: pedido.instrumentoNome ?? receita.instrument.name } : {}) },
        sampleRate: plano.sampleRate,
        latencyFrames: plano.latencyFrames,
        tailFrames: plano.tailFrames,
    };
    const mesmaReceita = receita.scoreRevision === mudancas.scoreRevision && receita.instrument.bankHash === mudancas.instrument.bankHash
        && receita.sampleRate === mudancas.sampleRate && receita.latencyFrames === mudancas.latencyFrames && receita.tailFrames === mudancas.tailFrames;
    const jaNaSaida = clipes.every((/** @type {any} */ c) => projeto.sources.find((/** @type {any} */ f) => f.id === c.sourceId)?.hash === saida.hash);
    if (mesmaReceita && receita.outputHashes.includes(saida.hash) && jaNaSaida) {
        return { ok: /** @type {const} */ (true), semMudanca: /** @type {const} */ (true), receitaId: receita.id, mensagem: 'O áudio já corresponde a esta receita; nada a religar.' };
    }

    const ger = opcoes;
    const existente = projeto.sources.find((/** @type {any} */ f) => f.hash === saida.hash);
    const nova = existente ?? criarFonte({ hash: saida.hash, name: saida.nome ?? `${pedido.instrumentoNome ?? 'instrumento'}.wav`, mimeType: saida.mimeType ?? 'audio/wav', originalSampleRate: plano.sampleRate, channels: saida.channels, originalFrames: saida.frames, sampleRate: projeto.sampleRate }, ger);

    /** @type {any[]} */
    const novos = [];
    /** @type {number[]} */
    const indices = [];
    for (const c of clipes) {
        const antiga = fontesAntigas.get(c.sourceId);
        const compensacaoAntiga = receita.latencyFrames;
        const offset = c.sourceOffsetFrame - compensacaoAntiga + plano.latencyFrames;
        if (offset < 0) return falha(CODIGOS_TROCA.CLIPE_INCONSISTENTE, `O clipe "${c.id}" começa antes da latência da receita antiga e não pode ser mapeado.`, '$.clipeIds');
        const chegavaAoFim = c.sourceOffsetFrame + c.durationFrames >= antiga.projectFrames;
        const fimNovo = Math.min(plano.lengthFrames, chegavaAoFim ? plano.lengthFrames : offset + c.durationFrames);
        const duracao = fimNovo - offset;
        if (duracao <= 0) return falha(CODIGOS_TROCA.CLIPE_INCONSISTENTE, `O trecho do clipe "${c.id}" não existe no novo áudio.`, '$.clipeIds');
        novos.push({ ...structuredClone(c), sourceId: nova.id, sourceOffsetFrame: offset, durationFrames: duracao });
        indices.push(projeto.clips.findIndex((/** @type {any} */ x) => x.id === c.id));
    }

    /** @type {Record<string, any>[]} */
    const estrutura = [
        ...(existente ? [] : [{ tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA, fontes: [nova] }]),
        { tipo: TIPOS_COMANDO.REMOVER_ESTRUTURA, clipes: clipes.map((/** @type {any} */ c) => c.id) },
        { tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA, clipes: novos, indices: { clipes: indices.map((i) => Math.max(0, i)) } },
    ];
    const intermediario = aplicarComando(projeto, { tipo: TIPOS_COMANDO.LOTE, comandos: estrutura });
    if (!intermediario.ok) return { ok: false, erro: { codigo: CODIGOS_TROCA.RESULTADO_INVALIDO, caminho: intermediario.erro.caminho, mensagem: intermediario.erro.mensagem } };

    let documento = intermediario.documento;
    let receitaId = receita.id;
    if (!mesmaReceita) {
        const a = atualizarReceita(documento, receita.id, mudancas, ger);
        if (!a.ok) return a;
        documento = a.documento;
        receitaId = a.recipeId;
    }
    const s = registrarSaidaReceita(documento, receitaId, saida.hash);
    if (!s.ok) return s;

    const comando = { tipo: TIPOS_COMANDO.LOTE, comandos: [...estrutura, s.direta] };
    const final = aplicarComando(projeto, comando);
    if (!final.ok) return { ok: false, erro: { codigo: CODIGOS_TROCA.RESULTADO_INVALIDO, caminho: final.erro.caminho, mensagem: final.erro.mensagem } };
    return {
        ok: /** @type {const} */ (true),
        semMudanca: /** @type {const} */ (false),
        comando,
        documento: final.documento,
        direta: final.direta,
        inversa: final.inversa,
        receitaId,
        receitaAnteriorId: receita.id,
        fonteId: nova.id,
        fonteReaproveitada: existente !== undefined,
        fontesAnteriores: [...new Set(clipes.map((/** @type {any} */ c) => c.sourceId))],
        clipes: clipes.map((/** @type {any} */ c) => c.id),
    };
}
