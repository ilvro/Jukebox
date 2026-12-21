// @ts-check
// Salvar análises e correções de instrumentos sem sobrescrever (domínio puro, sem I/O).
// Cada operação recebe o documento do projeto, não o muta e devolve um novo documento com os comandos
// `direta`/`inversa` de extensão (substituição do envelope `extensions.instrumentos`) para o histórico.

import { clonarProjeto } from '../projeto.mjs';
import { NAMESPACE_INSTRUMENTOS as NAMESPACE, criarDadosVazios, criarEnvelopeInstrumentos, lerExtensaoInstrumentos, validarDadosInstrumentos } from './documento.mjs';
import { reconciliarRevisoes } from './derivados.mjs';
import { lerMidi, selecionarEventos } from './midi.mjs';
import { criarPartituraDeMidi } from './notas.mjs';
import { mapaDoMidi, tickParaQuadro } from './tempo-midi.mjs';

/** @typedef {import('./documento.mjs').DadosInstrumentos} DadosInstrumentos */
/** @typedef {import('./documento.mjs').Tomada} Tomada */
/** @typedef {import('./documento.mjs').Nota} Nota */
/** @typedef {import('./documento.mjs').Partitura} Partitura */
/** @typedef {import('./documento.mjs').Receita} Receita */
/** @typedef {import('./documento.mjs').EnvelopeInstrumentos} EnvelopeInstrumentos */

export const TIPO_COMANDO_EXTENSAO_INSTRUMENTOS = 'extensao-instrumentos';

export const CODIGOS_REVISAO = Object.freeze({
    SOMENTE_LEITURA: 'SOMENTE_LEITURA',
    EXTENSAO_INVALIDA: 'EXTENSAO_INVALIDA',
    RESULTADO_INVALIDO: 'RESULTADO_INVALIDO',
    ID_EXISTENTE: 'ID_EXISTENTE',
    INEXISTENTE: 'INEXISTENTE',
    PARTITURA_BRUTA_IMUTAVEL: 'PARTITURA_BRUTA_IMUTAVEL',
    COMANDO_INVALIDO: 'COMANDO_INVALIDO',
    MIDI_INVALIDO: 'MIDI_INVALIDO',
    OPCAO_INVALIDA: 'OPCAO_INVALIDA',
});

/**
 * Comando de extensão: substitui (ou remove, com `envelope: null`) `extensions.instrumentos`.
 * @typedef {{ tipo: 'extensao-instrumentos', envelope: EnvelopeInstrumentos | null }} ComandoExtensaoInstrumentos
 */
/** @typedef {{ codigo: string, caminho: string, mensagem: string, problemas?: Array<{ codigo: string, caminho: string, mensagem: string }> }} ErroRevisao */
/**
 * @template [T={}]
 * @typedef {({ ok: true, documento: any, direta: ComandoExtensaoInstrumentos, inversa: ComandoExtensaoInstrumentos } & T) | { ok: false, erro: ErroRevisao }} ResultadoRevisao
 */
/** @typedef {{ gerarId?: (prefixo?: string) => string }} OpcoesRevisao */

/** @param {string} codigo @param {string} mensagem @param {string} [caminho] @returns {{ ok: false, erro: ErroRevisao }} */
const falha = (codigo, mensagem, caminho = '$') => ({ ok: false, erro: { codigo, caminho, mensagem } });

/**
 * @param {OpcoesRevisao} opcoes
 * @param {string} prefixo
 * @param {Set<string>} usados
 * @returns {string}
 */
export function novoId(opcoes, prefixo, usados) {
    for (let i = 0; i < 1000; i++) {
        const id = opcoes.gerarId ? opcoes.gerarId(prefixo) : `${prefixo}-${globalThis.crypto.randomUUID()}`;
        if (!usados.has(id)) {
            usados.add(id);
            return id;
        }
    }
    throw new Error('O gerador de IDs não produziu um ID livre.');
}

/**
 * Executa `mutar` sobre uma cópia dos dados, reconcilia revisões, valida contra o projeto e monta os comandos.
 * Qualquer falha devolve erro sem produzir documento (nada parcial).
 * @param {any} documento
 * @param {(dados: DadosInstrumentos) => ({ erro?: ErroRevisao } & Record<string, any>)} mutar Devolve `{ erro }` ou os campos extras do resultado.
 * @returns {any} Um `ResultadoRevisao` (tipado nas funções públicas).
 */
export function transacao(documento, mutar) {
    const leitura = lerExtensaoInstrumentos(documento);
    if (leitura.estado === 'futura') return falha(CODIGOS_REVISAO.SOMENTE_LEITURA, 'A extensão de instrumentos é de uma versão futura: somente leitura.', 'extensions.instrumentos');
    if (leitura.estado === 'invalida') {
        return { ok: false, erro: { codigo: CODIGOS_REVISAO.EXTENSAO_INVALIDA, caminho: leitura.problemas[0].caminho, mensagem: leitura.problemas[0].mensagem, problemas: leitura.problemas } };
    }
    const antes = leitura.estado === 'suportada' ? leitura.dados : criarDadosVazios();
    const envelopeAntes = leitura.estado === 'suportada' ? leitura.envelope : null;

    const rascunho = clonarProjeto(antes);
    const extra = mutar(rascunho);
    if (extra.erro) return { ok: false, erro: extra.erro };
    const depois = reconciliarRevisoes(antes, rascunho);

    const problemas = validarDadosInstrumentos(depois, {
        fontes: Array.isArray(documento.sources) ? documento.sources.map((/** @type {any} */ f) => ({ id: f.id, hash: f.hash })) : undefined,
        sampleRate: documento.sampleRate,
        gruposStudio: Array.isArray(documento.groups) ? documento.groups.map((/** @type {any} */ g) => g.id) : undefined,
    });
    if (problemas.length > 0) {
        return { ok: false, erro: { codigo: CODIGOS_REVISAO.RESULTADO_INVALIDO, caminho: problemas[0].caminho, mensagem: problemas[0].mensagem, problemas } };
    }

    const envelopeDepois = criarEnvelopeInstrumentos(depois);
    const novo = clonarProjeto(documento);
    novo.extensions = { ...(novo.extensions ?? {}), [NAMESPACE]: envelopeDepois };
    return {
        ok: true,
        documento: novo,
        direta: { tipo: TIPO_COMANDO_EXTENSAO_INSTRUMENTOS, envelope: envelopeDepois },
        inversa: { tipo: TIPO_COMANDO_EXTENSAO_INSTRUMENTOS, envelope: envelopeAntes && clonarProjeto(envelopeAntes) },
        ...extra,
    };
}

/**
 * Aplica um comando de extensão (direta ou inversa) sem mutar o documento. `envelope: null` remove a extensão.
 * @param {any} documento
 * @param {ComandoExtensaoInstrumentos} comando
 * @returns {{ ok: true, documento: any } | { ok: false, erro: ErroRevisao }}
 */
export function aplicarComandoExtensaoInstrumentos(documento, comando) {
    if (comando?.tipo !== TIPO_COMANDO_EXTENSAO_INSTRUMENTOS) return falha(CODIGOS_REVISAO.COMANDO_INVALIDO, 'Comando de extensão de instrumentos desconhecido.', '$.tipo');
    const novo = clonarProjeto(documento);
    const extensoes = { ...(novo.extensions ?? {}) };
    if (comando.envelope === null) delete extensoes[NAMESPACE];
    else extensoes[NAMESPACE] = clonarProjeto(comando.envelope);
    novo.extensions = extensoes;
    const leitura = lerExtensaoInstrumentos(novo);
    if (leitura.estado === 'invalida') return { ok: false, erro: { codigo: CODIGOS_REVISAO.RESULTADO_INVALIDO, caminho: leitura.problemas[0].caminho, mensagem: leitura.problemas[0].mensagem, problemas: leitura.problemas } };
    return { ok: true, documento: novo };
}

/**
 * Incorpora uma análise concluída como NOVA tomada (nunca sobrescreve) e, se vier, a partitura inferida bruta
 * ligada a ela. Não toca em partituras, revisões manuais nem receitas existentes. Análise cancelada ou
 * descartada simplesmente não chama esta função: o documento permanece igual.
 * @param {any} documento
 * @param {{
 *   take: Omit<Tomada, 'id' | 'outputHashes' | 'evaluation'> & { id?: string, outputHashes?: string[], evaluation?: Tomada['evaluation'] },
 *   score?: { id?: string, sampleRate?: number, notes: Array<Omit<Nota, 'id' | 'origin'> & { id?: string }>, controls?: Partitura['controls'], midiOrigin?: Partitura['midiOrigin'] },
 * }} analise
 * @param {OpcoesRevisao} [opcoes]
 * @returns {ResultadoRevisao<{ takeId: string, scoreId?: string }>}
 */
export function incorporarAnalise(documento, analise, opcoes = {}) {
    return transacao(documento, (dados) => {
        const usados = new Set([...dados.takes, ...dados.scores].map((x) => x.id));
        if (analise.take.id !== undefined && usados.has(analise.take.id)) {
            return { erro: { codigo: CODIGOS_REVISAO.ID_EXISTENTE, caminho: '$.take.id', mensagem: `Já existe a tomada "${analise.take.id}": análises novas não sobrescrevem tomadas.` } };
        }
        const takeId = analise.take.id ?? novoId(opcoes, 'tomada', usados);
        usados.add(takeId);
        dados.takes.push({ outputHashes: [], evaluation: 'pendente', ...clonarProjeto(analise.take), id: takeId });
        if (!analise.score) return { takeId };

        if (analise.score.id !== undefined && usados.has(analise.score.id)) {
            return { erro: { codigo: CODIGOS_REVISAO.ID_EXISTENTE, caminho: '$.score.id', mensagem: `Já existe a partitura "${analise.score.id}": a inferência bruta não sobrescreve partituras.` } };
        }
        const scoreId = analise.score.id ?? novoId(opcoes, 'partitura', usados);
        const idsNotas = new Set(analise.score.notes.map((n) => n.id).filter((id) => id !== undefined));
        /** @type {Partitura} */
        const partitura = {
            id: scoreId,
            revision: 1,
            sourceTakeId: takeId,
            sampleRate: analise.score.sampleRate ?? documento.sampleRate,
            origin: 'inferida',
            notes: analise.score.notes.map((n) => ({ ...clonarProjeto(n), id: n.id ?? novoId(opcoes, 'nota', idsNotas), origin: /** @type {const} */ ('inferida') })),
            controls: clonarProjeto(analise.score.controls ?? []),
        };
        if (analise.score.midiOrigin !== undefined) partitura.midiOrigin = clonarProjeto(analise.score.midiOrigin);
        dados.scores.push(partitura);
        return { takeId, scoreId };
    });
}

/**
 * Marca a avaliação de uma tomada (aceita/rejeitada/pendente). Não altera nenhum insumo da tomada.
 * @param {any} documento
 * @param {string} takeId
 * @param {Tomada['evaluation']} avaliacao
 * @returns {ResultadoRevisao}
 */
export function avaliarTomada(documento, takeId, avaliacao) {
    return transacao(documento, (dados) => {
        const tomada = dados.takes.find((t) => t.id === takeId);
        if (!tomada) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.takeId', mensagem: `Tomada inexistente: "${takeId}".` } };
        tomada.evaluation = avaliacao;
        return {};
    });
}

/**
 * Cria a revisão manual como OUTRA partitura (id novo, revisão 1, origem manual, mesma `sourceTakeId`),
 * partindo da cópia da base. A base, bruta ou não, não é alterada.
 * @param {any} documento
 * @param {string} scoreBaseId
 * @param {OpcoesRevisao & { id?: string }} [opcoes]
 * @returns {ResultadoRevisao<{ scoreId: string }>}
 */
export function criarRevisaoManual(documento, scoreBaseId, opcoes = {}) {
    return transacao(documento, (dados) => {
        const base = dados.scores.find((p) => p.id === scoreBaseId);
        if (!base) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.scoreBaseId', mensagem: `Partitura inexistente: "${scoreBaseId}".` } };
        const usados = new Set([...dados.takes, ...dados.scores, ...dados.recipes].map((x) => x.id));
        if (opcoes.id !== undefined && usados.has(opcoes.id)) return { erro: { codigo: CODIGOS_REVISAO.ID_EXISTENTE, caminho: '$.id', mensagem: `Já existe "${opcoes.id}".` } };
        const scoreId = opcoes.id ?? novoId(opcoes, 'partitura', usados);
        /** @type {Partitura} */
        const copia = { ...clonarProjeto(base), id: scoreId, revision: 1, origin: 'manual', derivedFromScoreId: base.id };
        dados.scores.push(copia);
        return { scoreId };
    });
}

/**
 * Edita notas de uma partitura editável (manual ou sem origem declarada). Partitura inferida bruta é imutável:
 * edite uma revisão manual. Notas adicionadas/alteradas passam a ter origem manual. A revisão da partitura
 * sobe sozinha; receitas antigas continuam apontando para a revisão que usaram.
 * @param {any} documento
 * @param {string} scoreId
 * @param {{ adicionar?: Array<Omit<Nota, 'id' | 'origin'> & { id?: string }>, remover?: string[], atualizar?: Array<Partial<Omit<Nota, 'origin'>> & { id: string }> }} edicoes
 * @param {OpcoesRevisao} [opcoes]
 * @returns {ResultadoRevisao}
 */
export function editarNotas(documento, scoreId, edicoes, opcoes = {}) {
    return transacao(documento, (dados) => {
        const partitura = dados.scores.find((p) => p.id === scoreId);
        if (!partitura) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.scoreId', mensagem: `Partitura inexistente: "${scoreId}".` } };
        if (partitura.origin === 'inferida') {
            return { erro: { codigo: CODIGOS_REVISAO.PARTITURA_BRUTA_IMUTAVEL, caminho: '$.scoreId', mensagem: `A partitura "${scoreId}" é a inferência bruta e não pode ser editada; crie uma revisão manual.` } };
        }
        const porId = new Map(partitura.notes.map((n) => [n.id, n]));
        for (const id of [...(edicoes.remover ?? []), ...(edicoes.atualizar ?? []).map((u) => u.id)]) {
            if (!porId.has(id)) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.edicoes', mensagem: `Nota inexistente: "${id}".` } };
        }
        const remover = new Set(edicoes.remover ?? []);
        partitura.notes = partitura.notes.filter((n) => !remover.has(n.id));
        for (const { id, ...campos } of edicoes.atualizar ?? []) {
            const alvo = partitura.notes.find((n) => n.id === id);
            if (alvo) Object.assign(alvo, clonarProjeto(campos), { origin: 'manual' });
        }
        const usados = new Set(partitura.notes.map((n) => n.id));
        for (const n of edicoes.adicionar ?? []) {
            partitura.notes.push({ ...clonarProjeto(n), id: n.id ?? novoId(opcoes, 'nota', usados), origin: 'manual' });
        }
        return {};
    });
}

/**
 * Cria uma receita de síntese. Sem `scoreRevision`, usa a revisão atual da partitura.
 * @param {any} documento
 * @param {{ id?: string, scoreId: string, scoreRevision?: number, instrument: Receita['instrument'], parameters?: Record<string, unknown>, sampleRate?: number, latencyFrames?: number, tailFrames?: number }} dadosReceita
 * @param {OpcoesRevisao} [opcoes]
 * @returns {ResultadoRevisao<{ recipeId: string }>}
 */
export function criarReceita(documento, dadosReceita, opcoes = {}) {
    return transacao(documento, (dados) => {
        const partitura = dados.scores.find((p) => p.id === dadosReceita.scoreId);
        if (!partitura) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.scoreId', mensagem: `Partitura inexistente: "${dadosReceita.scoreId}".` } };
        const usados = new Set([...dados.takes, ...dados.scores, ...dados.recipes].map((x) => x.id));
        if (dadosReceita.id !== undefined && usados.has(dadosReceita.id)) return { erro: { codigo: CODIGOS_REVISAO.ID_EXISTENTE, caminho: '$.id', mensagem: `Já existe "${dadosReceita.id}".` } };
        const recipeId = dadosReceita.id ?? novoId(opcoes, 'receita', usados);
        dados.recipes.push({
            id: recipeId,
            scoreId: partitura.id,
            scoreRevision: dadosReceita.scoreRevision ?? partitura.revision,
            instrument: clonarProjeto(dadosReceita.instrument),
            parameters: clonarProjeto(dadosReceita.parameters ?? {}),
            sampleRate: dadosReceita.sampleRate ?? documento.sampleRate,
            latencyFrames: dadosReceita.latencyFrames ?? 0,
            tailFrames: dadosReceita.tailFrames ?? 0,
            outputHashes: [],
        });
        return { recipeId };
    });
}

/**
 * Atualiza uma receita criando outra (`supersedes`) com as mudanças pedidas. A receita antiga e as saídas
 * de áudio que ela produziu permanecem no documento e resolvíveis; a nova começa sem saídas.
 * @param {any} documento
 * @param {string} recipeId
 * @param {Partial<Pick<Receita, 'scoreRevision' | 'instrument' | 'parameters' | 'sampleRate' | 'latencyFrames' | 'tailFrames'>>} mudancas
 * @param {OpcoesRevisao & { id?: string }} [opcoes]
 * @returns {ResultadoRevisao<{ recipeId: string }>}
 */
export function atualizarReceita(documento, recipeId, mudancas, opcoes = {}) {
    return transacao(documento, (dados) => {
        const antiga = dados.recipes.find((r) => r.id === recipeId);
        if (!antiga) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.recipeId', mensagem: `Receita inexistente: "${recipeId}".` } };
        const usados = new Set([...dados.takes, ...dados.scores, ...dados.recipes].map((x) => x.id));
        if (opcoes.id !== undefined && usados.has(opcoes.id)) return { erro: { codigo: CODIGOS_REVISAO.ID_EXISTENTE, caminho: '$.id', mensagem: `Já existe "${opcoes.id}".` } };
        const novaId = opcoes.id ?? novoId(opcoes, 'receita', usados);
        dados.recipes.push({ ...clonarProjeto(antiga), ...clonarProjeto(mudancas), id: novaId, supersedes: antiga.id, outputHashes: [] });
        return { recipeId: novaId };
    });
}

/**
 * Registra o hash de um áudio renderizado/publicado por uma receita (só acrescenta).
 * @param {any} documento
 * @param {string} recipeId
 * @param {string} hash
 * @returns {ResultadoRevisao}
 */
export function registrarSaidaReceita(documento, recipeId, hash) {
    return transacao(documento, (dados) => {
        const receita = dados.recipes.find((r) => r.id === recipeId);
        if (!receita) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.recipeId', mensagem: `Receita inexistente: "${recipeId}".` } };
        if (!receita.outputHashes.includes(hash)) receita.outputHashes.push(hash);
        return {};
    });
}

/**
 * @typedef {Object} Capacidades
 * @property {string[]} [bancos] Hashes de bancos/instrumentos disponíveis.
 * @property {string[]} [ferramentas] Ferramentas de análise disponíveis.
 * @property {string[]} [pesos] Hashes de pesos de modelo disponíveis.
 */

/**
 * @typedef {Object} Indisponibilidade
 * @property {'banco' | 'ferramenta' | 'modelo'} tipo
 * @property {string} id Receita ou tomada afetada.
 * @property {string} hash Hash do banco/pesos, ou nome da ferramenta.
 * @property {string} caminho
 * @property {string} mensagem
 */

/**
 * Lista o que o documento precisa e não está disponível (banco por hash, ferramenta, pesos). Só lê: o
 * documento permanece editável (notas) mesmo sem sintetizar. Tomadas manuais não exigem ferramenta.
 * @param {any} documento
 * @param {Capacidades} [capacidades]
 * @returns {Indisponibilidade[]}
 */
export function listarIndisponibilidades(documento, capacidades = {}) {
    const leitura = lerExtensaoInstrumentos(documento);
    if (leitura.estado !== 'suportada') return [];
    const bancos = new Set(capacidades.bancos ?? []);
    const ferramentas = new Set(capacidades.ferramentas ?? []);
    const pesos = new Set(capacidades.pesos ?? []);
    const base = `extensions.${NAMESPACE}.data`;
    /** @type {Indisponibilidade[]} */
    const lista = [];
    leitura.dados.takes.forEach((t, i) => {
        if (t.origin === 'manual') return;
        if (!ferramentas.has(t.tool)) {
            lista.push({ tipo: 'ferramenta', id: t.id, hash: t.tool, caminho: `${base}.takes[${i}].tool`, mensagem: `Ferramenta "${t.tool}" indisponível para reanalisar a tomada "${t.id}".` });
        }
        if (t.weightsHash !== undefined && !pesos.has(t.weightsHash)) {
            lista.push({ tipo: 'modelo', id: t.id, hash: t.weightsHash, caminho: `${base}.takes[${i}].weightsHash`, mensagem: `Pesos do modelo (${t.weightsHash}) indisponíveis para reanalisar a tomada "${t.id}".` });
        }
    });
    leitura.dados.recipes.forEach((r, i) => {
        if (!bancos.has(r.instrument.bankHash)) {
            lista.push({ tipo: 'banco', id: r.id, hash: r.instrument.bankHash, caminho: `${base}.recipes[${i}].instrument.bankHash`, mensagem: `Banco de sons (${r.instrument.bankHash}) indisponível para sintetizar a receita "${r.id}".` });
        }
    });
    return lista;
}

/**
 * Importa um MIDI como nova partitura manual (revisão 1) com `midiOrigin` (bytes, divisão, mapa de tempo, âncora).
 * Âncora: `primeira-nota` (padrão) põe o começo da primeira nota importada em `quadroAncora` (padrão 0);
 * `tick-zero` põe o tick 0 do arquivo em `quadroAncora`. O mapa MIDI não mexe na grade adaptativa nem em outras
 * partituras. Itens que a âncora deixaria antes do quadro 0 (ex. controles anteriores à primeira nota) são
 * omitidos com um aviso `ITEM_ANTES_DA_ORIGEM` por item. MIDI em leitura protegida (tipo 2/SMPTE) é recusado.
 * @param {any} documento
 * @param {Uint8Array | ArrayBuffer} bytesMidi
 * @param {OpcoesRevisao & { id?: string, ancora?: 'primeira-nota' | 'tick-zero', quadroAncora?: number, pistas?: number[], canais?: number[], sourceTakeId?: string }} [opcoes]
 * @returns {ResultadoRevisao<{ scoreId: string, deslocamentoFrames: number, avisos: Array<{ codigo: string, caminho: string, mensagem: string }>, resumo: import('./notas.mjs').ResumoImportacaoMidi }>}
 */
export function importarMidi(documento, bytesMidi, opcoes = {}) {
    const ancora = opcoes.ancora ?? 'primeira-nota';
    const quadroAncora = opcoes.quadroAncora ?? 0;
    if (ancora !== 'primeira-nota' && ancora !== 'tick-zero') return falha(CODIGOS_REVISAO.OPCAO_INVALIDA, "ancora deve ser 'primeira-nota' ou 'tick-zero'.", '$.ancora');
    if (!Number.isSafeInteger(quadroAncora) || quadroAncora < 0) return falha(CODIGOS_REVISAO.OPCAO_INVALIDA, 'quadroAncora deve ser um inteiro seguro >= 0.', '$.quadroAncora');
    const midi = lerMidi(bytesMidi);
    if (!midi.ok) return { ok: false, erro: { codigo: CODIGOS_REVISAO.MIDI_INVALIDO, caminho: midi.erro.caminho, mensagem: midi.erro.mensagem, problemas: [midi.erro] } };
    if (midi.classificacao !== 'editavel') return falha(CODIGOS_REVISAO.SOMENTE_LEITURA, midi.explicacao ?? 'MIDI em leitura protegida.', '$.midi');
    const mapa = mapaDoMidi(midi);
    if (!mapa.ok) return falha(CODIGOS_REVISAO.MIDI_INVALIDO, mapa.erro.mensagem, '$.midi');
    const sampleRate = documento.sampleRate;
    /** @type {Array<{ codigo: string, caminho: string, mensagem: string }>} */
    const avisosExtra = [];
    let deslocamentoFrames = quadroAncora;
    if (ancora === 'primeira-nota') {
        const { notas } = selecionarEventos(midi, { pistas: opcoes.pistas, canais: opcoes.canais });
        if (notas.length > 0) deslocamentoFrames = quadroAncora - tickParaQuadro(mapa.mapa, notas[0].tickInicio, sampleRate);
        else avisosExtra.push({ codigo: 'SEM_NOTAS_PARA_ANCORAR', caminho: 'ancora', mensagem: 'Nenhuma nota selecionada: o tick 0 foi posto em quadroAncora.' });
    }
    return transacao(documento, (dados) => {
        const usados = new Set([...dados.takes, ...dados.scores, ...dados.recipes].map((x) => x.id));
        if (opcoes.id !== undefined && usados.has(opcoes.id)) return { erro: { codigo: CODIGOS_REVISAO.ID_EXISTENTE, caminho: '$.id', mensagem: `Já existe "${opcoes.id}".` } };
        const scoreId = opcoes.id ?? novoId(opcoes, 'partitura', usados);
        const r = criarPartituraDeMidi(midi, { id: scoreId, sampleRate, deslocamentoFrames, antesDaOrigem: 'descartar', pistas: opcoes.pistas, canais: opcoes.canais, sourceTakeId: opcoes.sourceTakeId });
        if (!r.ok) return { erro: { codigo: CODIGOS_REVISAO.MIDI_INVALIDO, caminho: r.erro.caminho, mensagem: r.erro.mensagem } };
        dados.scores.push(r.partitura);
        return { scoreId, deslocamentoFrames, avisos: [...avisosExtra, ...r.avisos], resumo: r.resumo };
    });
}

/**
 * Cria uma partitura manual vazia (sem `midiOrigin`), revisão 1.
 * @param {any} documento
 * @param {OpcoesRevisao & { id?: string }} [opcoes]
 * @returns {ResultadoRevisao<{ scoreId: string }>}
 */
export function criarPartituraVazia(documento, opcoes = {}) {
    return transacao(documento, (dados) => {
        const usados = new Set([...dados.takes, ...dados.scores, ...dados.recipes].map((x) => x.id));
        if (opcoes.id !== undefined && usados.has(opcoes.id)) return { erro: { codigo: CODIGOS_REVISAO.ID_EXISTENTE, caminho: '$.id', mensagem: `Já existe "${opcoes.id}".` } };
        const scoreId = opcoes.id ?? novoId(opcoes, 'partitura', usados);
        dados.scores.push({ id: scoreId, revision: 1, sampleRate: documento.sampleRate, origin: 'manual', notes: [], controls: [] });
        return { scoreId };
    });
}
