// @ts-check
// Controles da composição na biblioteca (MA11b): atalhos por letra, configuráveis por composição e sem conflito com os
// atalhos de faixa (1–9), a busca (`/` e Ctrl+K), o Escape e as teclas do Studio; e o modelo do cartão nas cenas, que só
// lê o estado da sessão (o relógio de áudio já agendou tudo). Puro: o DOM fica em `cartao.js`.

export const CHAVE_ATALHOS_ADAPTATIVA = 'jukebox-adaptativa-atalhos-v1';

/** Letras dadas aos estados, na ordem da composição. */
export const TECLAS_ESTADO_PADRAO = Object.freeze(['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p']);
/** @type {Readonly<Record<'agora' | 'cancelar' | 'encerrar', string>>} */
export const TECLAS_ACAO_PADRAO = Object.freeze({ agora: 'a', cancelar: 'x', encerrar: 'z' });

/** @typedef {`estado:${string}` | 'agora' | 'cancelar' | 'encerrar'} AcaoAdaptativa */
/** @typedef {{ id: string, name: string, icon?: string | null }} RotuloEstado */

/** @param {string} id @returns {AcaoAdaptativa} */
export const acaoDoEstado = (id) => /** @type {AcaoAdaptativa} */ (`estado:${id}`);

/** Uma letra de a a z, minúscula, ou `null`. @param {unknown} key */
export function normalizarTecla(key) {
    if (typeof key !== 'string' || key.length !== 1) return null;
    const k = key.toLowerCase();
    return /^[a-z]$/.test(k) ? k : null;
}

/**
 * Por que a tecla não pode ser atalho da composição, ou `null` se pode.
 * @param {unknown} key
 */
export function motivoTeclaRecusada(key) {
    if (typeof key !== 'string' || key === '') return 'Escolha uma letra.';
    if (/^[0-9]$/.test(key)) return 'Os números são dos atalhos de faixa.';
    if (key === '/') return 'A barra abre a busca.';
    if (key === 'Escape') return 'O Escape fecha janelas e painéis.';
    if (normalizarTecla(key) === null) return 'Use uma letra de A a Z.';
    return null;
}

/**
 * Atalhos efetivos de uma composição: os salvos primeiro; os padrões preenchem só ações sem tecla e teclas livres.
 * @param {{ estados: RotuloEstado[], salvos?: Record<string, string> | null }} p
 * @returns {{ porTecla: Map<string, AcaoAdaptativa>, porAcao: Map<AcaoAdaptativa, string> }}
 */
export function mapearAtalhos({ estados, salvos }) {
    /** @type {AcaoAdaptativa[]} */
    const acoes = [...estados.map((s) => acaoDoEstado(s.id)), 'agora', 'cancelar', 'encerrar'];
    /** @type {Map<string, AcaoAdaptativa>} */
    const porTecla = new Map();
    /** @type {Map<AcaoAdaptativa, string>} */
    const porAcao = new Map();
    const usar = (/** @type {AcaoAdaptativa} */ acao, /** @type {unknown} */ tecla) => {
        const k = normalizarTecla(tecla);
        if (!k || porTecla.has(k) || porAcao.has(acao)) return;
        porTecla.set(k, acao);
        porAcao.set(acao, k);
    };
    for (const acao of acoes) usar(acao, salvos?.[acao]);
    estados.forEach((s, i) => usar(acaoDoEstado(s.id), TECLAS_ESTADO_PADRAO[i]));
    for (const [acao, tecla] of Object.entries(TECLAS_ACAO_PADRAO)) usar(/** @type {AcaoAdaptativa} */ (acao), tecla);
    // Estados além das dez letras padrão ganham a primeira letra livre.
    for (const acao of acoes) {
        if (porAcao.has(acao)) continue;
        const livre = 'abcdefghijklmnopqrstuvwxyz'.split('').find((k) => !porTecla.has(k));
        if (livre) usar(acao, livre);
    }
    return { porTecla, porAcao };
}

/**
 * Troca a tecla de uma ação. Tecla já usada por outra ação é recusada com o nome dela, sem trocar em silêncio.
 * @param {{ estados: RotuloEstado[], salvos?: Record<string, string> | null, acao: AcaoAdaptativa, tecla: string }} p
 * @returns {{ ok: true, salvos: Record<string, string> } | { ok: false, motivo: string }}
 */
export function alterarAtalho({ estados, salvos, acao, tecla }) {
    const recusa = motivoTeclaRecusada(tecla);
    if (recusa) return { ok: false, motivo: recusa };
    const k = /** @type {string} */ (normalizarTecla(tecla));
    const { porTecla, porAcao } = mapearAtalhos({ estados, salvos });
    const dona = porTecla.get(k);
    if (dona && dona !== acao) return { ok: false, motivo: `A tecla ${k.toUpperCase()} já é de "${rotuloDaAcao(dona, estados)}".` };
    const novos = Object.fromEntries([...porAcao].map(([a, t]) => [a, t]));
    novos[acao] = k;
    return { ok: true, salvos: novos };
}

/** @param {AcaoAdaptativa} acao @param {RotuloEstado[]} estados */
export function rotuloDaAcao(acao, estados) {
    if (acao === 'agora') return 'Trocar agora';
    if (acao === 'cancelar') return 'Cancelar troca';
    if (acao === 'encerrar') return 'Encerrar';
    const id = acao.slice('estado:'.length);
    return estados.find((s) => s.id === id)?.name ?? id;
}

/**
 * Decide o que uma tecla faz. `null`: não é da composição (segue para os outros atalhos).
 * @param {{ key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, repeat?: boolean }} evento
 * @param {{ studioAtivo: boolean, editavel: boolean, tocando: boolean, modo: 'completo' | 'reserva' | null, porTecla: Map<string, AcaoAdaptativa> }} ctx
 * @returns {{ acao: AcaoAdaptativa, recusa: string | null } | null}
 */
export function decidirTeclaAdaptativa(evento, ctx) {
    if (ctx.studioAtivo || ctx.editavel || !ctx.tocando || ctx.modo === null) return null;
    if (evento.ctrlKey || evento.metaKey || evento.altKey || evento.repeat) return null;
    const k = normalizarTecla(evento.key);
    const acao = k ? ctx.porTecla.get(k) : undefined;
    if (!acao) return null;
    if (ctx.modo === 'reserva' && acao !== 'encerrar') return { acao, recusa: 'Modo reserva: a intensidade não muda. Ative a composição completa para trocar de estado.' };
    return { acao, recusa: null };
}

const FRONTEIRAS_TEXTO = /** @type {Record<string, string>} */ ({
    'imediata-possivel': 'o quanto antes',
    'fallback-ciclo': 'na volta do loop',
    'marcador-proximo-ciclo': 'no marcador, no próximo ciclo',
    'antecedencia-insuficiente': 'na fronteira seguinte',
    'atraso-agendador': 'na fronteira seguinte (o navegador atrasou)',
});

/** @param {number} s */
const segundos = (s) => `${s.toFixed(1).replace('.', ',')} s`;

/**
 * O que o cartão mostra. Texto além de cor: o estado atual e o pendente vêm escritos, não só destacados.
 * @param {{
 *   nome: string,
 *   modo: 'completo' | 'reserva',
 *   estados: RotuloEstado[],
 *   execucao: { fase: string, estavel: string | null, transicao: { de: string | null, para: string } | null,
 *     pendente: { destino: string, fronteira?: { motivo?: string } | null, segundosRestantes: number } | null, mensagem?: string | null } | null,
 *   porAcao: Map<AcaoAdaptativa, string>,
 *   aviso?: string | null,
 * }} p
 */
export function modeloDoCartao({ nome, modo, estados, execucao, porAcao, aviso = null }) {
    const nomeDe = (/** @type {string | null | undefined} */ id) => estados.find((s) => s.id === id)?.name ?? 'mistura';
    const reserva = modo === 'reserva';
    let status = reserva ? 'Tocando a reserva estéreo.' : 'Parada.';
    let contagem = '';
    if (!reserva && execucao) {
        const { fase, estavel, transicao, pendente } = execucao;
        status = transicao ? `Em transição: ${nomeDe(transicao.de)} → ${nomeDe(transicao.para)}.` : `Tocando: ${nomeDe(estavel)}.`;
        if (fase === 'pausado') status += ' Pausada.';
        if (fase === 'encerrando') status += ' Encerrando.';
        if (pendente) {
            status += ` Próximo: ${nomeDe(pendente.destino)}, ${FRONTEIRAS_TEXTO[pendente.fronteira?.motivo ?? ''] ?? 'na próxima fronteira'}.`;
            contagem = `Troca em ${segundos(pendente.segundosRestantes)}`;
        }
        if (execucao.mensagem) status += ` ${execucao.mensagem}`;
    }
    const fase = execucao?.fase ?? 'parado';
    const ativa = !reserva && execucao !== null && fase !== 'parado' && fase !== 'preparado';
    const alvo = execucao?.transicao?.para ?? execucao?.estavel ?? null;
    return {
        titulo: nome,
        modo: reserva ? 'Modo reserva' : 'Composição completa',
        limitacao: reserva ? 'Modo reserva: toca a mistura estéreo pronta, igual para todos; a intensidade não muda.' : null,
        status,
        contagem,
        aviso,
        estados: estados.map((s) => ({
            id: s.id,
            rotulo: s.name,
            tecla: porAcao.get(acaoDoEstado(s.id))?.toUpperCase() ?? null,
            atual: !reserva && s.id === alvo,
            pendente: !reserva && execucao?.pendente?.destino === s.id,
            desativado: !ativa || fase === 'encerrando',
        })),
        acoes: {
            agora: { tecla: porAcao.get('agora')?.toUpperCase() ?? null, desativado: !ativa || !execucao?.pendente },
            cancelar: { tecla: porAcao.get('cancelar')?.toUpperCase() ?? null, desativado: !ativa || (!execucao?.pendente && fase !== 'encerrando') },
            pausar: { rotulo: fase === 'pausado' ? 'Retomar' : 'Pausar', desativado: !ativa },
            encerrar: { tecla: porAcao.get('encerrar')?.toUpperCase() ?? null, desativado: reserva ? false : (!ativa || fase === 'encerrando') },
        },
    };
}

/** @param {Pick<Storage, 'getItem'> | null | undefined} storage @param {string} compositionId @returns {Record<string, string>} */
export function lerAtalhosSalvos(storage, compositionId) {
    try {
        const tudo = JSON.parse(storage?.getItem(CHAVE_ATALHOS_ADAPTATIVA) ?? '{}');
        const salvos = tudo && typeof tudo === 'object' ? tudo[compositionId] : null;
        return salvos && typeof salvos === 'object' ? salvos : {};
    } catch {
        return {};
    }
}

/** @param {Pick<Storage, 'getItem' | 'setItem'> | null | undefined} storage @param {string} compositionId @param {Record<string, string>} salvos */
export function gravarAtalhosSalvos(storage, compositionId, salvos) {
    try {
        const tudo = JSON.parse(storage?.getItem(CHAVE_ATALHOS_ADAPTATIVA) ?? '{}') ?? {};
        tudo[compositionId] = salvos;
        storage?.setItem(CHAVE_ATALHOS_ADAPTATIVA, JSON.stringify(tudo));
        return true;
    } catch {
        return false;
    }
}
