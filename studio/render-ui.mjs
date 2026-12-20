// @ts-check
// Lógica pura da interface de render do Studio (ST11, UI): pedido, textos, resumo, nome do arquivo, laço de
// jobs (um por vez, com confirmação explícita de clipping) e textos da publicação.

import { alvosDeStemsPorPista, POLITICAS_CAUDA } from './renderizador.js';
import { CATALOGO_EFEITOS } from './efeitos-catalogo.mjs';
import { fimDosClipes, formatarQuadroComoTempo } from './geometria.mjs';
import { formatarPico } from './mixer.mjs';

export const FORMATO_WAV_TEXTO = 'WAV PCM 16-bit, estéreo';
export const TEXTO_PUBLICAR = 'Publicar…';
export const TEXTO_STEMS_SEM_PUBLICACAO = 'Stems só podem ser baixados na V1; a publicação na biblioteca vale para a mix completa.';
export const TEXTO_PUBLICAR_INDISPONIVEL = 'Publicar… (disponível em breve)';

export const ROTULOS_POLITICA_CAUDA = Object.freeze({
    [POLITICAS_CAUDA.CORTE_EXATO]: 'Cortar no fim da seleção (loop exato)',
    [POLITICAS_CAUDA.PRESERVAR_CAUDA]: 'Preservar a cauda dos efeitos',
});

export const TIPOS_ALVO_UI = Object.freeze({
    MIX: 'mix',
    PISTA: 'pista',
    GRUPO: 'grupo',
    STEMS: 'stems',
});

/**
 * @typedef {import('./renderizador.js').AlvoRender} AlvoRender
 * @typedef {{ ok: true, inicioFrame: number, fimFrame: number, alvos: AlvoRender[], stems: boolean, origemIntervalo: 'regua' | 'projeto' | 'sugestao', politicaCauda: string }} PedidoRender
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
 *   politicaCauda?: string,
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
    const politicaCauda = e.politicaCauda === POLITICAS_CAUDA.PRESERVAR_CAUDA ? POLITICAS_CAUDA.PRESERVAR_CAUDA : POLITICAS_CAUDA.CORTE_EXATO;
    return { ok: true, ...intervalo, alvos, stems: e.tipo === TIPOS_ALVO_UI.STEMS, origemIntervalo: origem, politicaCauda };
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
 * @param {{ caudaFrames?: number, caudaTruncada?: boolean }} e
 * @param {number} sampleRate
 */
function textoCauda(e, sampleRate) {
    if (!(e.caudaFrames && e.caudaFrames > 0)) return '';
    return ` (inclui ${formatarQuadroComoTempo(e.caudaFrames, sampleRate)} de cauda dos efeitos${e.caudaTruncada ? ', limitada ao teto de 30 s' : ''})`;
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
            texto: `Memória estimada: ${formatarTamanho(e.bytesTotal)} de ${formatarTamanho(e.limite)}. WAV final: ${formatarTamanho(e.bytesWav)}, ${formatarQuadroComoTempo(e.frames, sampleRate)}${textoCauda(e, sampleRate)}.`,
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
 *   render: { frames: number, caudaFrames?: number, caudaTruncada?: boolean, sampleRate: number, bytesWav: number, analise: { picoAmostra: number, amostrasClipping: number, amostrasNaoFinitas: number } },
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
        { rotulo: 'Duração', valor: `${formatarQuadroComoTempo(e.render.frames, e.render.sampleRate)}${textoCauda(e.render, e.render.sampleRate)}` },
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
 *   aoResultado: (entrada: { alvo: AlvoRender, nome: string, bytes: Uint8Array, render: any, confirmouClipping: boolean, revisao: number, resumo: { rotulo: string, valor: string }[], indice: number, total: number }) => void | Promise<void>,
 *   alteracoesNaoSalvas?: boolean,
 * }} p
 * @returns {{ cancelar: () => void, concluido: Promise<{ ok: boolean, cancelado: boolean, pulados: number, entregues: number, erro: { codigo: string, mensagem: string } | null, sugestao: unknown }> }}
 */
export function iniciarRender(p) {
    let cancelado = false;
    /** @type {{ cancelar: () => boolean } | null} */
    let jobAtual = null;
    const total = p.pedido.alvos.length;
    let pulados = 0;
    let entregues = 0;
    /** @param {{ erro?: { codigo: string, mensagem: string } | null, sugestao?: unknown, cancelado?: boolean }} [extra] */
    const encerrar = (extra = {}) => ({ ok: false, cancelado: false, pulados, entregues, erro: null, sugestao: null, ...extra });

    const concluido = (async () => {
        for (let indice = 0; indice < total; indice += 1) {
            if (cancelado) return encerrar({ cancelado: true });
            const alvo = p.pedido.alvos[indice];
            const job = p.gerenciador.iniciar({
                projeto: p.projeto,
                inicioFrame: p.pedido.inicioFrame,
                fimFrame: p.pedido.fimFrame,
                alvo,
                politicaCauda: p.pedido.politicaCauda,
                disponibilidade: p.disponibilidade,
                aoMudar: (snap) => p.aoEtapa?.(snap, { indice, total }),
            });
            jobAtual = job;
            const snap = await job.concluido;
            jobAtual = null;
            if (snap.estado === 'cancelado' || cancelado) return encerrar({ cancelado: true });
            if (snap.estado === 'erro') return encerrar({ erro: snap.erro, sugestao: snap.sugestao });
            const res = job.obterResultado();
            if (!res) return encerrar({ erro: { codigo: 'SEM_RESULTADO', mensagem: 'O render terminou sem resultado.' } });
            let bytes = res.wav;
            let confirmouClipping = false;
            if (!bytes) {
                const decisao = await p.decidirClipping({ alvo, analise: res.render.analise, indice, total });
                if (cancelado) return encerrar({ cancelado: true });
                if (decisao !== 'gerar') {
                    pulados += 1;
                    continue;
                }
                const w = res.render.gerarWav({ confirmarClipping: true });
                if (!w.ok) return encerrar({ erro: { codigo: w.codigo, mensagem: w.mensagem } });
                bytes = w.bytes;
                confirmouClipping = true;
            }
            await p.aoResultado({
                alvo,
                nome: nomeArquivoWav(p.projeto, alvo),
                bytes,
                revisao: snap.revisao,
                render: res.render,
                confirmouClipping,
                resumo: resumoResultado({ projeto: p.projeto, alvo, render: res.render, revisao: snap.revisao, alteracoesNaoSalvas: p.alteracoesNaoSalvas }),
                indice,
                total,
            });
            entregues += 1;
        }
        return { ...encerrar(), ok: true };
    })();

    return {
        cancelar() {
            cancelado = true;
            jobAtual?.cancelar();
        },
        concluido,
    };
}

export const DESTINOS_PUBLICACAO_UI = Object.freeze([
    { valor: 'faixa', rotulo: 'Faixa da biblioteca' },
    { valor: 'sfx', rotulo: 'Efeito SFX' },
    { valor: 'cena', rotulo: 'Cena' },
]);

/** @param {string} valor */
const rotuloDestino = (valor) => DESTINOS_PUBLICACAO_UI.find((d) => d.valor === valor)?.rotulo ?? valor;

/**
 * Só a mix completa publica na V1; stems e renders de pista/grupo apenas baixam.
 * @param {{ alvo: AlvoRender }} entrada
 * @param {boolean} stems
 * @returns {{ ok: true } | { ok: false, motivo: string }}
 */
export function avaliarPublicacao(entrada, stems) {
    if (stems) return { ok: false, motivo: TEXTO_STEMS_SEM_PUBLICACAO };
    if (entrada.alvo.tipo !== 'mix') return { ok: false, motivo: 'Só a mix completa pode ser publicada; este render apenas baixa.' };
    return { ok: true };
}

/**
 * Publicações existentes do mesmo projeto, na última versão, para oferecer "nova versão de <nome>".
 * @param {{ publicacaoId: string, versao: number, projectId: string, nome: string, destino: string }[]} versoes
 * @param {string} projectId
 * @returns {{ publicacaoId: string, nome: string, versao: number, destino: string }[]}
 */
export function publicacoesDoProjeto(versoes, projectId) {
    /** @type {Map<string, { publicacaoId: string, nome: string, versao: number, destino: string }>} */
    const ultimas = new Map();
    for (const m of versoes) {
        if (m.projectId !== projectId) continue;
        const atual = ultimas.get(m.publicacaoId);
        if (!atual || m.versao > atual.versao) ultimas.set(m.publicacaoId, { publicacaoId: m.publicacaoId, nome: m.nome, versao: m.versao, destino: m.destino });
    }
    return [...ultimas.values()];
}

/** @param {string} nome @returns {string | null} Mensagem de erro ou null. */
export function validarNomePublicacao(nome) {
    const t = String(nome ?? '').trim();
    if (!t) return 'Informe um nome para a publicação.';
    if (t.length > 120) return 'O nome pode ter no máximo 120 caracteres.';
    return null;
}

/**
 * Linhas da confirmação de publicação: nome, destino, duração, formato, tamanho, revisão e pico.
 * @param {{ nome: string, destino: string, publicacaoId?: string | null, versaoNova?: number | null,
 *   resumo: { rotulo: string, valor: string }[] }} e
 * @returns {{ rotulo: string, valor: string }[]}
 */
export function linhasConfirmacaoPublicacao(e) {
    const pega = (/** @type {string} */ r) => e.resumo.find((x) => x.rotulo === r)?.valor ?? '—';
    return [
        { rotulo: 'Nome', valor: e.nome.trim() },
        { rotulo: 'Destino', valor: rotuloDestino(e.destino) },
        { rotulo: 'Publicação', valor: e.publicacaoId ? `nova versão${e.versaoNova ? ` (v${e.versaoNova})` : ''} de uma publicação existente` : 'nova publicação' },
        { rotulo: 'Duração', valor: pega('Duração') },
        { rotulo: 'Formato', valor: pega('Formato') },
        { rotulo: 'Tamanho', valor: pega('Tamanho') },
        { rotulo: 'Revisão', valor: pega('Revisão') },
        { rotulo: 'Pico de amostra', valor: pega('Pico de amostra') },
    ];
}

/**
 * Traduz o retorno de `publicarEIntegrar`/`integrar`/`confirmarVersao` para o que o diálogo mostra.
 * Êxito só com `integrada === true`.
 * @param {any} r
 * @returns {{ tipo: 'sucesso' | 'pendencia' | 'confirmar' | 'erro', texto: string, integracaoId: string | null, podeRepetir: boolean, podeUsarNovaVersao: boolean }}
 */
export function interpretarResultadoPublicacao(r) {
    const integracaoId = r?.integracao?.integracaoId ?? null;
    if (!r || r.ok === false) {
        return { tipo: 'erro', texto: r?.mensagem ?? 'A publicação falhou.', integracaoId: null, podeRepetir: false, podeUsarNovaVersao: false };
    }
    if (r.integrada === true) {
        const nome = r.manifesto ? `${r.manifesto.nome} (v${r.manifesto.versao})` : 'A publicação';
        const aviso = r.aplicadaAgora === false ? ' A faixa está tocando: a nova versão vale quando ela parar.' : '';
        return { tipo: 'sucesso', texto: `${nome} publicada e integrada à biblioteca.${aviso}`, integracaoId, podeRepetir: false, podeUsarNovaVersao: false };
    }
    if (r.aguardandoConfirmacao === true) {
        const em = r.versaoEmUso ? ` A biblioteca usa a v${r.versaoEmUso}.` : '';
        return {
            tipo: 'confirmar',
            texto: `O áudio foi publicado, mas esta publicação já está na biblioteca em outra versão.${em} Se você usar a nova versão, a reprodução atual mantém a versão que iniciou; a nova vale na próxima vez que tocar.`,
            integracaoId, podeRepetir: false, podeUsarNovaVersao: integracaoId !== null,
        };
    }
    return {
        tipo: 'pendencia',
        texto: `O áudio foi publicado e está salvo, mas a integração ficou pendente: ${r.pendencia ?? 'motivo desconhecido'}`,
        integracaoId, podeRepetir: integracaoId !== null, podeUsarNovaVersao: false,
    };
}

/**
 * Linha textual de uma integração pendente, para o painel de pendências.
 * @param {{ integracaoId: string, publicacaoId: string, versao: number, destino: string }} i
 * @param {{ publicacaoId: string, versao: number, nome: string }[]} versoes
 */
export function descreverPendencia(i, versoes) {
    const nome = versoes.find((m) => m.publicacaoId === i.publicacaoId && m.versao === i.versao)?.nome ?? i.publicacaoId;
    return `${nome} (v${i.versao}) para ${rotuloDestino(i.destino)}`;
}

/**
 * Efeitos ativos e bloqueados que impedem o render, em linguagem de interface.
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {{ codigo: string, trackId?: string, efeitoId?: string }[]} problemas `problemas` da recusa `PLANO_BLOQUEADO`.
 * @returns {{ pistaId: string, pistaNome: string, efeitoId: string, efeitoNome: string, motivo: string }[]}
 */
export function itensIncompativeis(projeto, problemas) {
    /** @type {{ pistaId: string, pistaNome: string, efeitoId: string, efeitoNome: string, motivo: string }[]} */
    const itens = [];
    for (const p of problemas ?? []) {
        if (p.codigo !== 'EFEITO_BLOQUEADO' || !p.trackId || !p.efeitoId) continue;
        const pista = projeto.tracks.find((t) => t.id === p.trackId);
        const efeito = pista?.effects.find((e) => e.id === p.efeitoId);
        if (!pista || !efeito) continue;
        const c = CATALOGO_EFEITOS[efeito.tipo];
        itens.push({ pistaId: pista.id, pistaNome: pista.name, efeitoId: efeito.id, efeitoNome: c?.nome ?? efeito.tipo, motivo: c?.motivoBloqueio ?? 'tipo desconhecido' });
    }
    return itens;
}

/**
 * Comando (um passo de desfazer) que põe em bypass os efeitos incompatíveis; `null` se não houver nenhum.
 * @param {{ pistaId: string, efeitoId: string }[]} itens
 * @returns {Record<string, any> | null}
 */
export function comandoDesativarIncompativeis(itens) {
    if (itens.length === 0) return null;
    return { tipo: 'lote', comandos: itens.map((i) => ({ tipo: 'efeito-bypass', pistaId: i.pistaId, efeitoId: i.efeitoId, bypass: true })) };
}
