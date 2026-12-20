// @ts-check
// Lógica pura da interface de render do Studio (ST11, UI): pedido (alvo + intervalo), textos de etapa e
// de estimativa, resumo do resultado, nome do arquivo e o laço de jobs (um por vez, com confirmação
// explícita de clipping). Sem DOM. O renderizador e o gerenciador de jobs entram por injeção.

import { alvosDeStemsPorPista } from './renderizador.js';
import { fimDosClipes, formatarQuadroComoTempo } from './geometria.mjs';
import { formatarPico } from './mixer.mjs';

export const FORMATO_WAV_TEXTO = 'WAV PCM 16-bit, estéreo';
export const TEXTO_PUBLICAR_INDISPONIVEL = 'Publicar… (disponível em breve)';

export const TIPOS_ALVO_UI = Object.freeze({
    MIX: 'mix',
    PISTA: 'pista',
    GRUPO: 'grupo',
    STEMS: 'stems',
});

/**
 * @typedef {import('./renderizador.js').AlvoRender} AlvoRender
 * @typedef {{ ok: true, inicioFrame: number, fimFrame: number, alvos: AlvoRender[], stems: boolean, origemIntervalo: 'regua' | 'projeto' | 'sugestao' }} PedidoRender
 */

/**
 * Monta o pedido a partir das escolhas do diálogo.
 * @param {{
 *   projeto: import('./projeto.mjs').ProjetoStudioV1,
 *   tipo: string,
 *   alvoId?: string | null,
 *   usarSelecao: boolean,
 *   selecaoRegua: { inicioFrame: number, fimFrame: number } | null,
 *   intervaloSugerido?: { inicioFrame: number, fimFrame: number } | null,
 * }} e
 * @returns {PedidoRender | { ok: false, mensagem: string }}
 */
export function montarPedidoRender(e) {
    /** @type {{ inicioFrame: number, fimFrame: number }} */
    let intervalo;
    /** @type {PedidoRender['origemIntervalo']} */
    let origem;
    if (e.intervaloSugerido) {
        intervalo = e.intervaloSugerido;
        origem = 'sugestao';
    } else if (e.usarSelecao) {
        if (!e.selecaoRegua || e.selecaoRegua.fimFrame <= e.selecaoRegua.inicioFrame) {
            return { ok: false, mensagem: 'Não há seleção marcada na régua. Marque um intervalo ou escolha o projeto inteiro.' };
        }
        intervalo = e.selecaoRegua;
        origem = 'regua';
    } else {
        const fim = fimDosClipes(e.projeto.clips);
        if (fim <= 0) return { ok: false, mensagem: 'O projeto não tem clipes para renderizar.' };
        intervalo = { inicioFrame: 0, fimFrame: fim };
        origem = 'projeto';
    }
    /** @type {AlvoRender[]} */
    let alvos;
    switch (e.tipo) {
        case TIPOS_ALVO_UI.MIX:
            alvos = [{ tipo: 'mix' }];
            break;
        case TIPOS_ALVO_UI.PISTA:
            if (!e.alvoId || !e.projeto.tracks.some((p) => p.id === e.alvoId)) return { ok: false, mensagem: 'Escolha uma pista.' };
            alvos = [{ tipo: 'pista', id: e.alvoId }];
            break;
        case TIPOS_ALVO_UI.GRUPO:
            if (!e.alvoId || !e.projeto.groups.some((g) => g.id === e.alvoId)) return { ok: false, mensagem: 'Escolha um grupo.' };
            alvos = [{ tipo: 'grupo', id: e.alvoId }];
            break;
        case TIPOS_ALVO_UI.STEMS:
            alvos = alvosDeStemsPorPista(e.projeto, intervalo.inicioFrame, intervalo.fimFrame);
            if (alvos.length === 0) return { ok: false, mensagem: 'Nenhuma pista tem áudio no intervalo escolhido.' };
            break;
        default:
            return { ok: false, mensagem: 'Alvo de render desconhecido.' };
    }
    return { ok: true, ...intervalo, alvos, stems: e.tipo === TIPOS_ALVO_UI.STEMS, origemIntervalo: origem };
}

/**
 * @param {AlvoRender} alvo
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @returns {string}
 */
export function descreverAlvo(alvo, projeto) {
    if (alvo.tipo === 'mix') return 'Mix completa';
    if (alvo.tipo === 'pista') return `Pista ${projeto.tracks.find((p) => p.id === alvo.id)?.name ?? alvo.id}`;
    return `Grupo ${projeto.groups.find((g) => g.id === alvo.id)?.name ?? alvo.id}`;
}

/**
 * Nome de arquivo seguro: só letras, números, hífen e sublinhado.
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {AlvoRender} alvo
 * @returns {string}
 */
export function nomeArquivoWav(projeto, alvo) {
    /** @param {string} t */
    const limpar = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'studio';
    const sufixo = alvo.tipo === 'mix' ? 'mix' : `${alvo.tipo}-${limpar(descreverAlvo(alvo, projeto).replace(/^(Pista|Grupo) /, ''))}`;
    return `${limpar(projeto.name)}-${sufixo}-rev${projeto.revision}.wav`;
}

/** @param {number} bytes @returns {string} */
export function formatarTamanho(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    const un = ['KiB', 'MiB', 'GiB'];
    let v = bytes / 1024;
    let i = 0;
    while (v >= 1024 && i < un.length - 1) {
        v /= 1024;
        i += 1;
    }
    return `${v.toFixed(1).replace('.', ',')} ${un[i]}`;
}

const ROTULOS_ETAPA = Object.freeze({
    'na-fila': 'Na fila: aguardando o render anterior terminar',
    estimando: 'Estimando a memória',
    'preparando-fontes': 'Preparando as fontes',
    renderizando: 'Renderizando (o navegador não informa o andamento)',
    analisando: 'Analisando os picos',
    codificando: 'Codificando o WAV',
    concluido: 'Concluído',
    cancelado: 'Cancelado',
    erro: 'Falhou',
});

/**
 * Texto de progresso por etapa, sem percentual.
 * @param {{ estado: string, etapaIndice: number, totalEtapas: number }} snap
 * @param {{ indice: number, total: number } | null} [stem]
 * @returns {string}
 */
export function textoEtapa(snap, stem = null) {
    const rotulo = /** @type {Record<string, string>} */ (ROTULOS_ETAPA)[snap.estado] ?? snap.estado;
    const ativa = !['concluido', 'cancelado', 'erro'].includes(snap.estado);
    const prefixo = stem && stem.total > 1 ? `Stem ${stem.indice + 1} de ${stem.total}: ` : '';
    return `${prefixo}${rotulo}${ativa ? ` (etapa ${snap.etapaIndice + 1} de ${snap.totalEtapas})` : ''}`;
}

/**
 * Texto da estimativa ou da recusa, com a sugestão de seleção menor quando houver.
 * @param {any} estimativa Retorno de `renderizador.estimar`.
 * @param {number} sampleRate
 * @returns {{ ok: boolean, texto: string, sugestao: { inicioFrame: number, fimFrame: number, frames: number } | null }}
 */
export function textoEstimativa(estimativa, sampleRate) {
    if (estimativa.ok) {
        const e = estimativa.estimativa;
        return {
            ok: true,
            texto: `Memória estimada: ${formatarTamanho(e.bytesTotal)} de ${formatarTamanho(e.limite)}. WAV final: ${formatarTamanho(e.bytesWav)}, ${formatarQuadroComoTempo(e.frames, sampleRate)}.`,
            sugestao: null,
        };
    }
    /** @type {string[]} */
    const partes = [estimativa.mensagem];
    const s = estimativa.sugestao ?? null;
    if (s) {
        partes.push(`Sugestão: renderize só do quadro ${s.inicioFrame} ao ${s.fimFrame} (${formatarQuadroComoTempo(s.frames, sampleRate)}), que cabe na memória.`);
    } else if (estimativa.motivoSemSugestao) {
        partes.push('Nenhuma seleção menor cabe: as fontes completas já ocupam a memória disponível.');
    }
    return { ok: false, texto: partes.join(' '), sugestao: s };
}

/**
 * Campos do resumo mostrado ao concluir (nome, duração, formato, tamanho, revisão, pico e clipping).
 * @param {{
 *   projeto: import('./projeto.mjs').ProjetoStudioV1,
 *   alvo: AlvoRender,
 *   render: { frames: number, sampleRate: number, bytesWav: number, analise: { picoAmostra: number, amostrasClipping: number, amostrasNaoFinitas: number } },
 *   revisao: number,
 *   alteracoesNaoSalvas?: boolean,
 * }} e
 * @returns {{ rotulo: string, valor: string }[]}
 */
export function resumoResultado(e) {
    const a = e.render.analise;
    const clipping = a.amostrasClipping > 0 || a.amostrasNaoFinitas > 0
        ? `${a.amostrasClipping} amostra(s) saturariam em 16 bits${a.amostrasNaoFinitas > 0 ? `; ${a.amostrasNaoFinitas} não finita(s)` : ''}`
        : 'Nenhum';
    return [
        { rotulo: 'Nome', valor: nomeArquivoWav(e.projeto, e.alvo) },
        { rotulo: 'Alvo', valor: descreverAlvo(e.alvo, e.projeto) },
        { rotulo: 'Duração', valor: formatarQuadroComoTempo(e.render.frames, e.render.sampleRate) },
        { rotulo: 'Formato', valor: `${FORMATO_WAV_TEXTO}, ${e.render.sampleRate} Hz` },
        { rotulo: 'Tamanho', valor: formatarTamanho(e.render.bytesWav) },
        { rotulo: 'Revisão', valor: `${e.revisao}${e.alteracoesNaoSalvas ? ' (há alterações não salvas que não entram neste render)' : ''}` },
        { rotulo: 'Pico de amostra', valor: formatarPico(a.picoAmostra) },
        { rotulo: 'Clipping', valor: clipping },
    ];
}

/**
 * Executa os alvos um por vez com jobs do gerenciador. Clipping nunca gera WAV sem `decidirClipping`
 * devolver 'gerar'. Cancelar encerra o laço; erro do job encerra com o erro (e a sugestão, se houver).
 * @param {{
 *   projeto: import('./projeto.mjs').ProjetoStudioV1,
 *   pedido: PedidoRender,
 *   gerenciador: ReturnType<typeof import('./render-job.mjs').criarGerenciadorRender>,
 *   disponibilidade?: Record<string, string> | Map<string, string>,
 *   aoEtapa?: (snap: any, stem: { indice: number, total: number }) => void,
 *   decidirClipping: (info: { alvo: AlvoRender, analise: any, indice: number, total: number }) => Promise<'gerar' | 'pular'>,
 *   aoResultado: (entrada: { alvo: AlvoRender, nome: string, bytes: Uint8Array, resumo: { rotulo: string, valor: string }[], indice: number, total: number }) => void | Promise<void>,
 *   alteracoesNaoSalvas?: boolean,
 * }} p
 * @returns {{ cancelar: () => void, concluido: Promise<{ ok: boolean, cancelado: boolean, pulados: number, entregues: number, erro: { codigo: string, mensagem: string } | null, sugestao: unknown }> }}
 */
export function iniciarRender(p) {
    let cancelado = false;
    /** @type {{ cancelar: () => boolean } | null} */
    let jobAtual = null;
    const total = p.pedido.alvos.length;

    const concluido = (async () => {
        let pulados = 0;
        let entregues = 0;
        for (let indice = 0; indice < total; indice += 1) {
            if (cancelado) return { ok: false, cancelado: true, pulados, entregues, erro: null, sugestao: null };
            const alvo = p.pedido.alvos[indice];
            const job = p.gerenciador.iniciar({
                projeto: p.projeto,
                inicioFrame: p.pedido.inicioFrame,
                fimFrame: p.pedido.fimFrame,
                alvo,
                disponibilidade: p.disponibilidade,
                aoMudar: (snap) => p.aoEtapa?.(snap, { indice, total }),
            });
            jobAtual = job;
            const snap = await job.concluido;
            jobAtual = null;
            if (snap.estado === 'cancelado' || cancelado) return { ok: false, cancelado: true, pulados, entregues, erro: null, sugestao: null };
            if (snap.estado === 'erro') return { ok: false, cancelado: false, pulados, entregues, erro: snap.erro, sugestao: snap.sugestao };
            const res = job.obterResultado();
            if (!res) return { ok: false, cancelado: false, pulados, entregues, erro: { codigo: 'SEM_RESULTADO', mensagem: 'O render terminou sem resultado.' }, sugestao: null };
            let bytes = res.wav;
            if (!bytes) {
                const decisao = await p.decidirClipping({ alvo, analise: res.render.analise, indice, total });
                if (cancelado) return { ok: false, cancelado: true, pulados, entregues, erro: null, sugestao: null };
                if (decisao !== 'gerar') {
                    pulados += 1;
                    continue;
                }
                const w = res.render.gerarWav({ confirmarClipping: true });
                if (!w.ok) return { ok: false, cancelado: false, pulados, entregues, erro: { codigo: w.codigo, mensagem: w.mensagem }, sugestao: null };
                bytes = w.bytes;
            }
            await p.aoResultado({
                alvo,
                nome: nomeArquivoWav(p.projeto, alvo),
                bytes,
                resumo: resumoResultado({ projeto: p.projeto, alvo, render: res.render, revisao: snap.revisao, alteracoesNaoSalvas: p.alteracoesNaoSalvas }),
                indice,
                total,
            });
            entregues += 1;
        }
        return { ok: true, cancelado: false, pulados, entregues, erro: null, sugestao: null };
    })();

    return {
        cancelar() {
            cancelado = true;
            jobAtual?.cancelar();
        },
        concluido,
    };
}
