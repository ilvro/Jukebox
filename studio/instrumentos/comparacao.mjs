// @ts-check
// Planejador puro de importação e revisão de stems sincronizados (IN03b): monta lotes de comandos do Studio
// (fontes, grupo, pistas, clipes e a extensão `instrumentos`) para que cada operação seja UMA entrada de
// histórico. Não decodifica, não reamostra, não estica o tempo e não toca armazenamento.
//
// Convenções:
// - O grupo sincronizado fica na extensão e aponta para o grupo do Studio (`studioGroupId`); as pistas do
//   grupo (`parentGroupId`) carregam um clipe por stem, em `inicioFrame + offsetFrames` do membro normalizado.
// - Deslocar por marcador coloca o INÍCIO do stem no quadro do marcador (offset = marcador - inicioFrame).
// - Fonte com o mesmo hash já presente no projeto é reutilizada (não duplica).
// - Remover membro remove os clipes dele nas pistas do grupo e as pistas que ficam vazias; a fonte só sai
//   junto quando nenhum clipe, tomada ou outro grupo a referencia (ou se `manterFonte` for falso e ela estiver
//   órfã); caso contrário permanece.
// - "Aceitar como sincronizado" exige medição de início e fim de todo membro que não é a origem, com deriva
//   dentro da tolerância. Sem medição ou acima da tolerância é recusado; nunca há correção automática.

import { aplicarComando, TIPOS_COMANDO } from '../comandos.mjs';
import { criarFonte, criarGrupo, criarPista, criarClipe, clonarProjeto } from '../projeto.mjs';
import { ehQuadroValido } from '../tempo.mjs';
import {
    criarDadosVazios,
    criarEnvelopeInstrumentos,
    lerExtensaoInstrumentos,
    validarDadosInstrumentos,
} from './documento.mjs';
import { TOLERANCIA_DERIVA_PADRAO, avaliarDeriva, criarGrupoAlinhado, criarMembroAlinhado, definirOrigem, deslocarMembro, medirAtraso, uniaoDosMembros } from './alinhamento.mjs';

/** @typedef {import('./documento.mjs').Grupo} Grupo */
/** @typedef {import('./documento.mjs').DadosInstrumentos} DadosInstrumentos */
/** @typedef {{ codigo: string, caminho: string, mensagem: string, problemas?: unknown[] }} ErroPlano */

/** Sugestões de papel musical; o papel é texto livre não vazio. */
export const PAPEIS_MUSICAIS = Object.freeze(['piano', 'baixo', 'percussao', 'ambiente', 'mistura', 'outro']);

export const CODIGOS_COMPARACAO = Object.freeze({
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    EXTENSAO_BLOQUEADA: 'EXTENSAO_BLOQUEADA',
    GRUPO_INEXISTENTE: 'GRUPO_INEXISTENTE',
    MEMBRO_INEXISTENTE: 'MEMBRO_INEXISTENTE',
    MARCADOR_INEXISTENTE: 'MARCADOR_INEXISTENTE',
    ULTIMO_MEMBRO: 'ULTIMO_MEMBRO',
    ORIGEM_REMOVIDA: 'ORIGEM_REMOVIDA',
    SEM_MEDICAO: 'SEM_MEDICAO',
    DERIVA_EXCEDE: 'DERIVA_EXCEDE',
    RESULTADO_INVALIDO: 'RESULTADO_INVALIDO',
});

/** @param {string} codigo @param {string} mensagem @param {string} [caminho] @returns {{ ok: false, erro: ErroPlano }} */
const falha = (codigo, mensagem, caminho = '$') => ({ ok: false, erro: { codigo, caminho, mensagem } });

/**
 * Metadados de um stem já registrado.
 * @typedef {Object} StemRegistrado
 * @property {string} chave Identificador do stem neste pedido (único); usado em `referencia`.
 * @property {string} hash
 * @property {string} nome
 * @property {string} mimeType
 * @property {number} originalSampleRate
 * @property {number} channels
 * @property {number} originalFrames
 * @property {string} papel Papel musical (texto livre; ver `PAPEIS_MUSICAIS`).
 * @property {{ frames?: number, marcadorId?: string }} [deslocamento] Inteiro com sinal em quadros do projeto, ou marcador.
 */

/**
 * @typedef {Object} PlanoEstrutura
 * @property {true} ok
 * @property {Record<string, any>} comando Lote pronto para `aplicarComando`/histórico.
 * @property {any} documento Projeto resultante (já validado).
 * @property {Record<string, any>} direta
 * @property {Record<string, any>} inversa
 * @property {Grupo} grupo Grupo sincronizado resultante (ausente em remoção do grupo inteiro).
 */

/** @param {any} documento */
function lerDados(documento) {
    const leitura = lerExtensaoInstrumentos(documento);
    if (leitura.estado === 'futura') return falha(CODIGOS_COMPARACAO.EXTENSAO_BLOQUEADA, 'A extensão de instrumentos é de versão futura: somente leitura.', 'extensions.instrumentos');
    if (leitura.estado === 'invalida') return falha(CODIGOS_COMPARACAO.EXTENSAO_BLOQUEADA, leitura.problemas[0].mensagem, leitura.problemas[0].caminho);
    return { ok: /** @type {const} */ (true), dados: leitura.estado === 'suportada' ? leitura.dados : criarDadosVazios() };
}

/**
 * Aplica comandos estruturais, monta a extensão nova sobre o resultado, valida e devolve o lote final.
 * @param {any} projeto
 * @param {Record<string, any>[]} estrutura Comandos aplicados antes da extensão (podem ser vazios).
 * @param {(dados: DadosInstrumentos, intermediario: any) => (ErroPlano | null)} mutar
 * @param {(dados: DadosInstrumentos) => Grupo | undefined} escolherGrupo
 * @returns {PlanoEstrutura | { ok: false, erro: ErroPlano }}
 */
function montarLote(projeto, estrutura, mutar, escolherGrupo) {
    let intermediario = projeto;
    if (estrutura.length > 0) {
        const r = aplicarComando(projeto, { tipo: TIPOS_COMANDO.LOTE, comandos: estrutura });
        if (!r.ok) return { ok: false, erro: r.erro };
        intermediario = r.documento;
    }
    // Parte da extensão do projeto original: a do intermediário pode referenciar fontes que a estrutura removeu.
    const lida = lerDados(projeto);
    if (!lida.ok) return lida;
    const dados = clonarProjeto(lida.dados);
    const erro = mutar(dados, intermediario);
    if (erro) return { ok: false, erro };
    const problemas = validarDadosInstrumentos(dados, {
        fontes: intermediario.sources.map((/** @type {any} */ f) => ({ id: f.id, hash: f.hash })),
        sampleRate: intermediario.sampleRate,
        gruposStudio: intermediario.groups.map((/** @type {any} */ g) => g.id),
    });
    if (problemas.length > 0) return { ok: false, erro: { codigo: CODIGOS_COMPARACAO.RESULTADO_INVALIDO, caminho: problemas[0].caminho, mensagem: problemas[0].mensagem, problemas } };
    const comando = {
        tipo: TIPOS_COMANDO.LOTE,
        comandos: [...estrutura, { tipo: TIPOS_COMANDO.EXTENSAO_INSTRUMENTOS, envelope: criarEnvelopeInstrumentos(dados) }],
    };
    const final = aplicarComando(projeto, comando);
    if (!final.ok) return { ok: false, erro: final.erro };
    return { ok: true, comando, documento: final.documento, direta: final.direta, inversa: final.inversa, grupo: /** @type {Grupo} */ (escolherGrupo(dados)) };
}

/**
 * Importa um conjunto de stems como grupo sincronizado em UM lote: fontes novas, grupo do Studio, uma pista
 * por stem (filha do grupo), clipes alinhados e o grupo sincronizado na extensão.
 * @param {any} projeto
 * @param {{ stems: StemRegistrado[], referencia: string, nome?: string, composicao?: Grupo['composition'], inicioFrame?: number, paddingInicioFrames?: number, paddingFimFrames?: number }} pedido
 * @param {{ gerarId?: (prefixo?: string) => string }} [opcoes]
 */
export function planejarImportacaoStems(projeto, pedido, opcoes = {}) {
    const { stems, referencia } = pedido;
    const inicioFrame = pedido.inicioFrame ?? 0;
    if (!Array.isArray(stems) || stems.length === 0) return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, 'Informe ao menos um stem.', '$.stems');
    if (new Set(stems.map((s) => s.chave)).size !== stems.length) return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, 'As chaves dos stems devem ser únicas.', '$.stems');
    if (!stems.some((s) => s.chave === referencia)) return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, `A referência "${referencia}" não é um dos stems.`, '$.referencia');
    if (!ehQuadroValido(inicioFrame)) return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, 'inicioFrame deve ser um quadro inteiro >= 0.', '$.inicioFrame');
    for (const [i, s] of stems.entries()) {
        if (typeof s.papel !== 'string' || s.papel.trim() === '') return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, 'Todo stem precisa de um papel musical.', `$.stems[${i}].papel`);
    }
    const lida = lerDados(projeto);
    if (!lida.ok) return lida;

    const gerar = opcoes;
    const taxa = projeto.sampleRate;
    const existentes = new Map(projeto.sources.map((/** @type {any} */ f) => [f.hash, f]));
    /** @type {any[]} */
    const fontesNovas = [];
    /** @type {Map<string, any>} */
    const fonteDe = new Map();
    for (const s of stems) {
        let fonte = existentes.get(s.hash);
        if (!fonte) {
            fonte = criarFonte({ hash: s.hash, name: s.nome, mimeType: s.mimeType, originalSampleRate: s.originalSampleRate, channels: s.channels, originalFrames: s.originalFrames, sampleRate: taxa }, gerar);
            fontesNovas.push(fonte);
            existentes.set(s.hash, fonte);
        }
        fonteDe.set(s.chave, fonte);
    }
    if (new Set([...fonteDe.values()].map((f) => f.id)).size !== stems.length) return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, 'Dois stems apontam para a mesma mídia (mesmo hash).', '$.stems');

    const membros = [];
    for (const [i, s] of stems.entries()) {
        const fonte = fonteDe.get(s.chave);
        const m = criarMembroAlinhado({ sourceId: fonte.id, role: s.papel.trim(), hash: fonte.hash, originalSampleRate: fonte.originalSampleRate, originalFrames: fonte.originalFrames }, taxa);
        const d = s.deslocamento ?? {};
        if (d.marcadorId !== undefined) {
            const marcador = projeto.markers.find((/** @type {any} */ k) => k.id === d.marcadorId);
            if (!marcador) return falha(CODIGOS_COMPARACAO.MARCADOR_INEXISTENTE, `Marcador inexistente: "${d.marcadorId}".`, `$.stems[${i}].deslocamento.marcadorId`);
            m.offsetFrames = marcador.frame - inicioFrame;
        } else if (d.frames !== undefined) {
            if (!Number.isSafeInteger(d.frames)) return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, 'O deslocamento deve ser um inteiro seguro (com sinal).', `$.stems[${i}].deslocamento.frames`);
            m.offsetFrames = d.frames;
        }
        membros.push(m);
    }

    const studio = criarGrupo({ name: pedido.nome ?? 'Stems sincronizados' }, gerar);
    const sync = criarGrupoAlinhado({
        id: gerar.gerarId ? gerar.gerarId('sgr') : `sgr-${globalThis.crypto.randomUUID()}`,
        name: pedido.nome,
        composition: pedido.composicao ?? 'stems',
        members: membros,
        originSourceId: fonteDe.get(referencia).id,
        sampleRate: taxa,
        paddingStartFrames: pedido.paddingInicioFrames,
        paddingEndFrames: pedido.paddingFimFrames,
    });
    if (!sync.ok) return { ok: /** @type {const} */ (false), erro: sync.erro };
    const grupoSync = { ...sync.grupo, studioGroupId: studio.id };

    const pistas = [];
    const clipes = [];
    for (const [i, s] of stems.entries()) {
        const m = grupoSync.members[i];
        const pista = criarPista({ name: s.nome || s.papel, parentGroupId: studio.id }, gerar);
        pistas.push(pista);
        clipes.push(criarClipe({ trackId: pista.id, sourceId: m.sourceId, startFrame: inicioFrame + m.offsetFrames, durationFrames: /** @type {number} */ (m.lengthFrames) }, gerar));
    }
    const estrutura = [{ tipo: TIPOS_COMANDO.INSERIR_ESTRUTURA, fontes: fontesNovas, grupos: [studio], pistas, clipes }];
    return montarLote(projeto, estrutura, (dados) => {
        dados.groups.push(grupoSync);
        return null;
    }, () => grupoSync);
}

/**
 * @param {any} projeto
 * @param {string} grupoId
 */
function localizar(projeto, grupoId) {
    const lida = lerDados(projeto);
    if (!lida.ok) return lida;
    const grupo = lida.dados.groups.find((g) => g.id === grupoId);
    if (!grupo) return falha(CODIGOS_COMPARACAO.GRUPO_INEXISTENTE, `Grupo sincronizado inexistente: "${grupoId}".`, '$.grupoId');
    return { ok: /** @type {const} */ (true), grupo };
}

/**
 * Clipes e pistas de um membro dentro do grupo do Studio.
 * @param {any} projeto
 * @param {Grupo} grupo
 * @param {string} sourceId
 */
export function localizarClipesDoMembro(projeto, grupo, sourceId) {
    const pistasDoGrupo = new Set(projeto.tracks.filter((/** @type {any} */ p) => p.parentGroupId === grupo.studioGroupId).map((/** @type {any} */ p) => p.id));
    const clipes = projeto.clips.filter((/** @type {any} */ c) => c.sourceId === sourceId && pistasDoGrupo.has(c.trackId));
    return { clipes, pistasIds: [...pistasDoGrupo] };
}

/**
 * Desloca um membro por `deltaFrames` (inteiro com sinal): move os clipes dele e atualiza os offsets na
 * extensão no mesmo lote. A normalização pode empurrar os demais membros; todos os clipes acompanham.
 * Remove a aceitação (a sincronia precisa ser medida de novo).
 * @param {any} projeto
 * @param {string} grupoId
 * @param {string} sourceId
 * @param {number} deltaFrames
 */
export function planejarDeslocamentoMembro(projeto, grupoId, sourceId, deltaFrames) {
    const achado = localizar(projeto, grupoId);
    if (!achado.ok) return achado;
    const antes = achado.grupo;
    const r = deslocarMembro(antes, sourceId, deltaFrames);
    if (!r.ok) return { ok: /** @type {const} */ (false), erro: { codigo: r.erro.codigo === 'MEMBRO_INEXISTENTE' ? CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE : CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, caminho: r.erro.caminho, mensagem: r.erro.mensagem } };
    const novo = { ...r.grupo };
    delete novo.acceptance;
    const mover = [];
    for (const m of novo.members) {
        const antigo = /** @type {NonNullable<typeof antes.members[number]>} */ (antes.members.find((x) => x.sourceId === m.sourceId));
        const delta = m.offsetFrames - antigo.offsetFrames;
        if (delta === 0) continue;
        for (const c of localizarClipesDoMembro(projeto, antes, m.sourceId).clipes) {
            mover.push({ tipo: TIPOS_COMANDO.MOVER, clipeId: c.id, startFrame: c.startFrame + delta });
        }
    }
    return montarLote(projeto, mover, (dados) => {
        dados.groups[dados.groups.findIndex((g) => g.id === grupoId)] = novo;
        return null;
    }, () => novo);
}

/**
 * Remove um membro do grupo (ex.: tirar o piano e manter baixo/percussão): clipes do membro, pistas que
 * ficam vazias, a fonte se órfã e o membro na extensão, num único lote. Os demais membros conservam seus
 * offsets (sem renormalizar a linha do tempo). A origem só pode sair se `novaOrigem` for informada.
 * @param {any} projeto
 * @param {string} grupoId
 * @param {string} sourceId
 * @param {{ novaOrigem?: string, manterFonte?: boolean }} [opcoes]
 */
export function planejarRemocaoMembro(projeto, grupoId, sourceId, opcoes = {}) {
    const achado = localizar(projeto, grupoId);
    if (!achado.ok) return achado;
    let grupo = achado.grupo;
    if (!grupo.members.some((m) => m.sourceId === sourceId)) return falha(CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE, `"${sourceId}" não é membro do grupo.`, '$.sourceId');
    if (grupo.members.length === 1) return falha(CODIGOS_COMPARACAO.ULTIMO_MEMBRO, 'O último membro não pode ser removido; exclua o grupo.', '$.sourceId');
    if (grupo.originSourceId === sourceId) {
        if (opcoes.novaOrigem === undefined) return falha(CODIGOS_COMPARACAO.ORIGEM_REMOVIDA, 'Escolha uma nova origem antes de remover a atual.', '$.novaOrigem');
        const o = definirOrigem(grupo, opcoes.novaOrigem);
        if (!o.ok) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE, caminho: o.erro.caminho, mensagem: o.erro.mensagem } };
        grupo = o.grupo;
    }
    const { clipes, pistasIds } = localizarClipesDoMembro(projeto, grupo, sourceId);
    const clipesIds = new Set(clipes.map((/** @type {any} */ c) => c.id));
    const pistasVazias = pistasIds.filter((id) => !projeto.clips.some((/** @type {any} */ c) => c.trackId === id && !clipesIds.has(c.id)) && clipes.some((/** @type {any} */ c) => c.trackId === id));
    const usadaPorClipe = projeto.clips.some((/** @type {any} */ c) => c.sourceId === sourceId && !clipesIds.has(c.id));
    const lida = lerDados(projeto);
    if (!lida.ok) return lida;
    const usadaNaExtensao = lida.dados.takes.some((t) => t.sourceId === sourceId) || lida.dados.groups.some((g) => g.id !== grupoId && g.members.some((m) => m.sourceId === sourceId));
    const removerFonte = opcoes.manterFonte !== true && !usadaPorClipe && !usadaNaExtensao;
    /** @type {Record<string, any>} */
    const remocao = { tipo: TIPOS_COMANDO.REMOVER_ESTRUTURA, clipes: [...clipesIds], pistas: pistasVazias };
    if (removerFonte) remocao.fontes = [sourceId];

    // Remove o membro sem mover os demais: offsets e comprimento ficam; o silêncio liberado vira padding.
    const restante = structuredClone(grupo.members.filter((m) => m.sourceId !== sourceId));
    const uniao = /** @type {NonNullable<ReturnType<typeof uniaoDosMembros>>} */ (uniaoDosMembros(restante));
    const novo = { ...structuredClone(grupo), members: restante, paddingStartFrames: uniao.inicio, paddingEndFrames: grupo.lengthFrames - uniao.fim };
    // Mudar de origem muda a referência das medições: a aceitação precisa ser refeita.
    if (opcoes.novaOrigem !== undefined) delete novo.acceptance;
    else if (novo.acceptance) delete novo.acceptance.driftFrames[sourceId];
    return montarLote(projeto, [remocao], (dados) => {
        dados.groups[dados.groups.findIndex((g) => g.id === grupoId)] = novo;
        return null;
    }, () => novo);
}

/**
 * Aceitação: só se TODO membro (exceto a origem) tem medição de início e fim e a deriva fica dentro da
 * tolerância. `medicoes[sourceId] = { atrasoInicio, atrasoFim }` (quadros, `null` = não medido).
 * @param {Grupo} grupo
 * @param {Record<string, { atrasoInicio: number | null, atrasoFim: number | null }>} medicoes
 * @param {{ tolerancia?: number }} [opcoes]
 * @returns {{ ok: true, grupo: Grupo } | { ok: false, erro: ErroPlano }}
 */
export function aceitarComoSincronizado(grupo, medicoes, opcoes = {}) {
    const tolerancia = opcoes.tolerancia ?? TOLERANCIA_DERIVA_PADRAO;
    /** @type {Record<string, number>} */
    const deriva = {};
    for (const m of grupo.members) {
        if (m.sourceId === grupo.originSourceId) continue;
        const med = medicoes[m.sourceId];
        if (!med || med.atrasoInicio === null || med.atrasoFim === null) return falha(CODIGOS_COMPARACAO.SEM_MEDICAO, `Sem medição de início e fim para "${m.sourceId}": não há como aceitar como sincronizado.`, `$.medicoes.${m.sourceId}`);
        const d = med.atrasoFim - med.atrasoInicio;
        if (Math.abs(d) > tolerancia) return falha(CODIGOS_COMPARACAO.DERIVA_EXCEDE, `Deriva de ${d} quadros em "${m.sourceId}" excede a tolerância de ${tolerancia}; o tempo não é esticado automaticamente.`, `$.medicoes.${m.sourceId}`);
        deriva[m.sourceId] = d;
    }
    return { ok: true, grupo: { ...structuredClone(grupo), acceptance: { toleranceFrames: tolerancia, driftFrames: deriva } } };
}

/**
 * Plano de aceitação: valida `aceitarComoSincronizado` e grava `acceptance` na extensão (uma entrada de histórico).
 * @param {any} projeto
 * @param {string} grupoId
 * @param {Record<string, { atrasoInicio: number | null, atrasoFim: number | null }>} medicoes
 * @param {{ tolerancia?: number }} [opcoes]
 */
export function planejarAceitacao(projeto, grupoId, medicoes, opcoes = {}) {
    const achado = localizar(projeto, grupoId);
    if (!achado.ok) return achado;
    const r = aceitarComoSincronizado(achado.grupo, medicoes, opcoes);
    if (!r.ok) return r;
    return montarLote(projeto, [], (dados) => {
        dados.groups[dados.groups.findIndex((g) => g.id === grupoId)] = r.grupo;
        return null;
    }, () => r.grupo);
}

/**
 * Define a origem comum (referência de medição). Remove a aceitação: as medições eram relativas à origem antiga.
 * @param {any} projeto
 * @param {string} grupoId
 * @param {string} sourceId
 */
export function planejarDefinirOrigem(projeto, grupoId, sourceId) {
    const achado = localizar(projeto, grupoId);
    if (!achado.ok) return achado;
    const r = definirOrigem(achado.grupo, sourceId);
    if (!r.ok) return { ok: /** @type {const} */ (false), erro: { codigo: CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE, caminho: r.erro.caminho, mensagem: r.erro.mensagem } };
    const novo = { ...r.grupo };
    if (novo.originSourceId !== achado.grupo.originSourceId) delete novo.acceptance;
    return montarLote(projeto, [], (dados) => {
        dados.groups[dados.groups.findIndex((g) => g.id === grupoId)] = novo;
        return null;
    }, () => novo);
}

/**
 * Renomeia o papel musical de um membro (texto livre não vazio).
 * @param {any} projeto
 * @param {string} grupoId
 * @param {string} sourceId
 * @param {string} papel
 */
export function planejarPapelMembro(projeto, grupoId, sourceId, papel) {
    const achado = localizar(projeto, grupoId);
    if (!achado.ok) return achado;
    if (typeof papel !== 'string' || papel.trim() === '') return falha(CODIGOS_COMPARACAO.PARAMETRO_INVALIDO, 'O papel musical não pode ser vazio.', '$.papel');
    const novo = structuredClone(achado.grupo);
    const membro = novo.members.find((m) => m.sourceId === sourceId);
    if (!membro) return falha(CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE, `"${sourceId}" não é membro do grupo.`, '$.sourceId');
    membro.role = papel.trim();
    return montarLote(projeto, [], (dados) => {
        dados.groups[dados.groups.findIndex((g) => g.id === grupoId)] = novo;
        return null;
    }, () => novo);
}

// ---------------------------------------------------------------------------
// Medição de atraso sobre PCM já decodificado (sem decodificar nem reamostrar aqui)
// ---------------------------------------------------------------------------

/**
 * Mantém só as amostras com |valor| >= `fracao` do pico da janela (os cliques/impulsos conhecidos) e zera o
 * resto, para que a correlação cruzada seja esparsa. Material sem impulso claro não é medido por inferência.
 * @param {Float32Array} x
 * @param {number} [fracao]
 * @returns {Float32Array}
 */
export function isolarImpulsos(x, fracao = 0.5) {
    let pico = 0;
    for (let i = 0; i < x.length; i++) pico = Math.max(pico, Math.abs(x[i]));
    const saida = new Float32Array(x.length);
    if (pico === 0) return saida;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) >= fracao * pico) saida[i] = x[i];
    return saida;
}

/**
 * Fatia `[a, b)` da linha do tempo do grupo para um membro (canal 0 do PCM): silêncio fora do trecho que o
 * membro ocupa e além do fim da mídia.
 * @param {Grupo} grupo
 * @param {string} sourceId
 * @param {Float32Array} canal
 * @param {number} a
 * @param {number} b
 * @returns {Float32Array}
 */
export function fatiaNaLinhaDoGrupo(grupo, sourceId, canal, a, b) {
    const m = grupo.members.find((x) => x.sourceId === sourceId);
    const fatia = new Float32Array(Math.max(0, b - a));
    if (!m) return fatia;
    const trim = m.trimStartFrames ?? 0;
    const comprimento = m.lengthFrames ?? 0;
    for (let i = 0; i < fatia.length; i++) {
        const rel = a + i - m.offsetFrames;
        if (rel < 0 || rel >= comprimento) continue;
        const idx = trim + rel;
        if (idx < canal.length) fatia[i] = canal[idx];
    }
    return fatia;
}

/**
 * Mede o atraso de um membro contra a origem no início e no fim do grupo (cliques conhecidos) e a deriva.
 * @param {Grupo} grupo
 * @param {string} sourceId
 * @param {Map<string, Float32Array[]>} pcm PCM por fonte, já na taxa do projeto
 * @param {{ janelaMaximaFrames?: number, trechoFrames?: number, tolerancia?: number }} [opcoes]
 * @returns {{ ok: true, atrasoInicio: number | null, atrasoFim: number | null, confiancaInicio: number | null, confiancaFim: number | null, deriva: ReturnType<typeof avaliarDeriva> } | { ok: false, erro: ErroPlano }}
 */
export function medirMembroNoGrupo(grupo, sourceId, pcm, opcoes = {}) {
    const ref = pcm.get(grupo.originSourceId)?.[0];
    const mem = pcm.get(sourceId)?.[0];
    if (!ref || !mem) return falha(CODIGOS_COMPARACAO.SEM_MEDICAO, 'Falta o PCM da origem ou do membro.', '$.pcm');
    if (!grupo.members.some((m) => m.sourceId === sourceId)) return falha(CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE, `"${sourceId}" não é membro do grupo.`, '$.sourceId');
    const janelaMaxima = opcoes.janelaMaximaFrames ?? Math.round(grupo.sampleRate / 4);
    const trecho = Math.min(opcoes.trechoFrames ?? grupo.sampleRate * 3, grupo.lengthFrames);
    const medir = (/** @type {number} */ a, /** @type {number} */ b) => {
        const r = medirAtraso(isolarImpulsos(fatiaNaLinhaDoGrupo(grupo, grupo.originSourceId, ref, a, b)), fatiaNaLinhaDoGrupo(grupo, sourceId, mem, a, b), { janelaMaxima });
        return r;
    };
    const ini = medir(0, trecho);
    const fim = medir(grupo.lengthFrames - trecho, grupo.lengthFrames);
    return {
        ok: true,
        atrasoInicio: ini.atrasoFrames,
        atrasoFim: fim.atrasoFrames,
        confiancaInicio: ini.confianca,
        confiancaFim: fim.confianca,
        deriva: avaliarDeriva(ini.atrasoFrames, fim.atrasoFrames, { tolerancia: opcoes.tolerancia }),
    };
}
