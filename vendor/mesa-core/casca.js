import { ehApp, ehRef } from './refs.js';
/**
 * Casca da Mesa: o protocolo entre a Mesa (que hospeda os aplicativos em `iframe`s da mesma origem) e o aplicativo embutido.
 * O parâmetro `?casca=1` marca a página como embutida na casca. Não confundir com `?embutido=1` do Atlas, que é o Modo Sessão.
 */
export const CANAL_CASCA = 'mesa:casca';
export const VERSAO_CASCA = 1;
const ATALHOS_DA_CASCA = ['busca'];
const ehObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const TIPOS_DE_ACAO = ['normal', 'destaque', 'perigo'];
const ehAcao = (v) => ehObj(v) && typeof v.id === 'string' && v.id !== '' && typeof v.rotulo === 'string'
    && (v.tipo === undefined || (typeof v.tipo === 'string' && TIPOS_DE_ACAO.includes(v.tipo)))
    && (v.ativa === undefined || typeof v.ativa === 'boolean');
const VALIDADORES = {
    'casca.pronto': d => ehApp(d.app),
    'casca.titulo': d => typeof d.titulo === 'string' && (d.subtitulo === undefined || typeof d.subtitulo === 'string'),
    'casca.acoes': d => Array.isArray(d.acoes) && d.acoes.every(ehAcao),
    'casca.abrir': d => ehRef(d.ref),
    'casca.ola': d => d.app === undefined || ehApp(d.app),
    'casca.navegar': d => ehRef(d.ref),
    'casca.acao': d => typeof d.id === 'string' && d.id !== '',
    'casca.atalho': d => typeof d.atalho === 'string' && ATALHOS_DA_CASCA.includes(d.atalho),
};
/** Devolve a mensagem se for do canal, da versão e de um tipo conhecido, com dados válidos; senão `null`. Nunca lança. */
export function validarMensagemDaCasca(v) {
    try {
        if (!ehObj(v) || v.canal !== CANAL_CASCA || v.versao !== VERSAO_CASCA || typeof v.tipo !== 'string' || !ehObj(v.dados))
            return null;
        if (!Object.prototype.hasOwnProperty.call(VALIDADORES, v.tipo))
            return null;
        return VALIDADORES[v.tipo](v.dados) ? v : null;
    }
    catch {
        return null;
    }
}
/** `?casca=1` no endereço: a página está dentro da casca da Mesa. */
export function ehEmbutidoNaCasca(busca) {
    try {
        return new URLSearchParams(busca ?? location.search).get('casca') === '1';
    }
    catch {
        return false;
    }
}
const montar = (tipo, dados) => ({ canal: CANAL_CASCA, versao: VERSAO_CASCA, tipo, dados });
/**
 * Repassa um atalho global (Ctrl K) à casca, sem precisar de `conectarACasca`. Só envia se a página está num `iframe`
 * (pai diferente da própria janela); devolve se enviou.
 */
export function avisarAtalhoDaCasca(atalho, opcoes = {}) {
    const janela = opcoes.janela ?? window;
    const pai = opcoes.pai ?? window.parent;
    if (pai === janela)
        return false;
    pai.postMessage(montar('casca.atalho', { atalho }), opcoes.origem ?? location.origin);
    return true;
}
/** Lado do aplicativo: avisa a casca que está pronto e passa a ouvi-la. Só aceita mensagens do pai, da mesma origem. */
export function conectarACasca(opcoes) {
    const janela = opcoes.janela ?? window;
    const pai = opcoes.pai ?? window.parent;
    const origem = opcoes.origem ?? location.origin;
    const semPai = pai === janela;
    let ola = false;
    const ouvinte = (e) => {
        if (e.origin !== origem || e.source !== pai)
            return;
        const m = validarMensagemDaCasca(e.data);
        if (!m)
            return;
        if (m.tipo === 'casca.ola') {
            ola = true;
            opcoes.aoOla?.();
        }
        else if (m.tipo === 'casca.navegar')
            opcoes.aoNavegar?.(m.dados.ref);
        else if (m.tipo === 'casca.acao')
            opcoes.aoAcao?.(m.dados.id);
    };
    const enviar = (m) => { if (!semPai)
        pai.postMessage(m, origem); };
    if (!semPai) {
        janela.addEventListener('message', ouvinte);
        enviar(montar('casca.pronto', { app: opcoes.app }));
    }
    return {
        titulo: (titulo, subtitulo) => enviar(montar('casca.titulo', subtitulo === undefined ? { titulo } : { titulo, subtitulo })),
        acoes: lista => enviar(montar('casca.acoes', { acoes: lista })),
        abrir: ref => enviar(montar('casca.abrir', { ref })),
        atalho: atalho => enviar(montar('casca.atalho', { atalho })),
        recebeuOla: () => ola,
        fechar: () => { if (!semPai)
            janela.removeEventListener('message', ouvinte); },
    };
}
/** Lado da casca: ouve o `iframe` (só a mesma origem e só o alvo atual) e responde `casca.ola` ao `casca.pronto`. */
export function hospedarNaCasca(opcoes) {
    const janela = opcoes.janela ?? window;
    const origem = opcoes.origem ?? location.origin;
    const enviar = (m) => { opcoes.alvo()?.postMessage(m, origem); };
    const ouvinte = (e) => {
        const alvo = opcoes.alvo();
        if (!alvo || e.origin !== origem || e.source !== alvo)
            return;
        const m = validarMensagemDaCasca(e.data);
        if (!m)
            return;
        if (m.tipo === 'casca.pronto') {
            opcoes.aoPronto?.(m.dados.app);
            enviar(montar('casca.ola', { app: m.dados.app }));
        }
        else if (m.tipo === 'casca.titulo')
            opcoes.aoTitulo?.(m.dados.titulo, m.dados.subtitulo);
        else if (m.tipo === 'casca.acoes')
            opcoes.aoAcoes?.(m.dados.acoes);
        else if (m.tipo === 'casca.abrir')
            opcoes.aoAbrir?.(m.dados.ref);
        else if (m.tipo === 'casca.atalho')
            opcoes.aoAtalho?.(m.dados.atalho);
    };
    janela.addEventListener('message', ouvinte);
    return {
        navegar: ref => enviar(montar('casca.navegar', { ref })),
        acao: id => enviar(montar('casca.acao', { id })),
        fechar: () => janela.removeEventListener('message', ouvinte),
    };
}
