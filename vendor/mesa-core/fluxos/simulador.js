/**
 * Núcleo puro do Editor de Fluxos — Simulador passo a passo (FG11).
 *
 * Reutiliza o motor real (`executarFluxo`) com adaptadores 100% fictícios e relógio simulado.
 * Nenhum comando real, áudio, registro, pedido ou publicação ocorre durante o ensaio.
 */
import { clonarDocumentoFluxo, indexarCatalogo, } from './formato.js';
import { criarRelogioSimulado, executarFluxo, } from './motor.js';
function cederMicrotarefas() {
    return new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
}
/**
 * Cria um simulador interativo de fluxo passo a passo.
 * Nunca muta o documento nem produz efeitos colaterais no domínio do aplicativo.
 */
export function criarSimuladorDeFluxo(fluxo, catalogo, opcoes) {
    const docBase = clonarDocumentoFluxo(fluxo);
    const defs = indexarCatalogo(catalogo);
    const respostasCondicoes = new Map(Object.entries(opcoes?.respostasCondicoes ?? {}));
    const respostasConfirmacoes = new Map(Object.entries(opcoes?.respostasConfirmacoes ?? {}));
    let sementeAtual = opcoes?.semente ?? 12345;
    let fotografiaAtual = {
        ...(opcoes?.fotografiaInicial ?? {}),
    };
    let relogio = criarRelogioSimulado(0);
    let controlador;
    let ultimoInstantaneo;
    let previaMudancas = [];
    let contadorExecucoes = 0;
    // Controle do gate passo-a-passo
    let modoContinuo = false;
    let liberarProximoPasso;
    let notificarPassoPausado;
    const construirEstado = () => {
        const inst = controlador ? controlador.estadoAtual() : ultimoInstantaneo;
        const caminhoPercorrido = inst ? inst.passos.map((p) => p.noId) : [];
        const motivosDecisoes = inst
            ? inst.passos
                .filter((p) => p.categoria === 'condicao' ||
                p.categoria === 'controle' ||
                p.motivo !== undefined)
                .map((p) => ({
                noId: p.noId,
                tipo: p.tipo,
                estado: p.estado,
                ...(p.saidaEscolhida !== undefined ? { saidaEscolhida: p.saidaEscolhida } : {}),
                motivo: p.motivo ?? `Passo ${p.noId} concluído com estado "${p.estado}".`,
            }))
            : [];
        return {
            iniciado: controlador !== undefined,
            tempoSimuladoMs: relogio.agora(),
            temEsperaPendente: relogio.pendentes() > 0 || inst?.estado === 'aguardando-espera',
            ...(inst !== undefined ? { instantaneo: inst } : {}),
            caminhoPercorrido,
            motivosDecisoes,
            previaMudancas: [...previaMudancas],
        };
    };
    const iniciarSeNecessario = () => {
        if (controlador)
            return;
        relogio = criarRelogioSimulado(0);
        previaMudancas = [];
        contadorExecucoes++;
        const ocorrenciaId = `sim-${contadorExecucoes}`;
        const adaptadorFicticio = {
            avaliarCondicao(no) {
                const configurada = respostasCondicoes.get(no.id);
                if (configurada) {
                    return {
                        estado: configurada.estado,
                        motivo: configurada.motivo ??
                            `Condição "${no.id}" simulada como ${configurada.estado}.`,
                    };
                }
                const esperado = no.parametros.esperado;
                if (typeof esperado === 'boolean') {
                    return {
                        estado: esperado ? 'verdadeiro' : 'falso',
                        motivo: `Condição "${no.id}" assumida como ${esperado ? 'verdadeiro' : 'falso'} no ensaio.`,
                    };
                }
                return {
                    estado: 'verdadeiro',
                    motivo: `Condição "${no.id}" assumida como verdadeiro por padrão no ensaio.`,
                };
            },
            executarAcao(no) {
                const def = defs.get(no.tipo);
                const previa = {
                    ordem: previaMudancas.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    ...(no.rotulo !== undefined
                        ? { rotulo: no.rotulo }
                        : def?.rotulo !== undefined
                            ? { rotulo: def.rotulo }
                            : {}),
                    parametros: { ...no.parametros },
                    descricao: `Prévia: executaria "${no.rotulo ?? def?.rotulo ?? no.tipo}" sem gravar no domínio.`,
                };
                previaMudancas.push(previa);
                return {
                    estado: 'ok',
                    motivo: previa.descricao,
                    efeito: { simulado: true, parametros: previa.parametros },
                };
            },
            lerContextoAtual() {
                return { ...fotografiaAtual, $simulado: true };
            },
            revalidarContexto() {
                return { valido: true };
            },
            solicitarConfirmacao(decisao) {
                const auto = respostasConfirmacoes.get(decisao.noId);
                if (auto && modoContinuo && controlador) {
                    controlador.confirmarDecisao(decisao.noId, auto.aprovar, auto.motivo);
                }
            },
        };
        controlador = executarFluxo(docBase, catalogo, adaptadorFicticio, {
            ocorrenciaId,
            fotografiaInicial: fotografiaAtual,
            relogio,
            semente: sementeAtual,
            modo: 'simulacao',
            aoAtualizar(inst) {
                ultimoInstantaneo = inst;
            },
            async aguardarPermissaoPasso() {
                if (modoContinuo)
                    return;
                await new Promise((resolve) => {
                    liberarProximoPasso = () => {
                        liberarProximoPasso = undefined;
                        resolve();
                    };
                    notificarPassoPausado?.();
                    notificarPassoPausado = undefined;
                });
            },
        });
    };
    return {
        definirRespostaCondicao(noId, estado, motivo) {
            respostasCondicoes.set(noId, motivo !== undefined ? { estado, motivo } : { estado });
        },
        definirRespostaConfirmacao(noId, aprovar, motivo) {
            respostasConfirmacoes.set(noId, motivo !== undefined ? { aprovar, motivo } : { aprovar });
        },
        definirSemente(semente) {
            sementeAtual = semente;
        },
        definirFotografiaInicial(fotografia) {
            fotografiaAtual = { ...fotografia };
        },
        async avancarPasso() {
            modoContinuo = false;
            iniciarSeNecessario();
            await cederMicrotarefas();
            if (liberarProximoPasso) {
                const esperarProximoGate = new Promise((resolve) => {
                    notificarPassoPausado = resolve;
                });
                liberarProximoPasso();
                await Promise.race([esperarProximoGate, controlador.promessa, cederMicrotarefas()]);
                notificarPassoPausado = undefined;
            }
            return construirEstado();
        },
        async executarTudo() {
            modoContinuo = true;
            iniciarSeNecessario();
            if (liberarProximoPasso) {
                liberarProximoPasso();
            }
            await Promise.race([controlador.promessa, cederMicrotarefas()]);
            // Se pausou em confirmação pré-configurada, aplica e continua
            const inst = controlador?.estadoAtual();
            if (inst?.estado === 'aguardando-confirmacao' && inst.decisaoPendente) {
                const auto = respostasConfirmacoes.get(inst.decisaoPendente.noId);
                if (auto) {
                    controlador.confirmarDecisao(inst.decisaoPendente.noId, auto.aprovar, auto.motivo);
                    await Promise.race([controlador.promessa, cederMicrotarefas()]);
                }
            }
            return construirEstado();
        },
        async pularEspera() {
            if (!controlador)
                return construirEstado();
            const pulou = relogio.pularProximaEspera();
            if (pulou) {
                if (modoContinuo && liberarProximoPasso) {
                    liberarProximoPasso();
                }
                await Promise.race([controlador.promessa, cederMicrotarefas()]);
            }
            return construirEstado();
        },
        async confirmar(noId, aprovar, motivo) {
            if (!controlador)
                return construirEstado();
            controlador.confirmarDecisao(noId, aprovar, motivo);
            if (modoContinuo && liberarProximoPasso) {
                liberarProximoPasso();
            }
            await Promise.race([controlador.promessa, cederMicrotarefas()]);
            return construirEstado();
        },
        reiniciar() {
            if (controlador) {
                controlador.cancelar('Simulação reiniciada.');
            }
            relogio.limpar();
            controlador = undefined;
            ultimoInstantaneo = undefined;
            previaMudancas = [];
            liberarProximoPasso = undefined;
            notificarPassoPausado = undefined;
            modoContinuo = false;
            return construirEstado();
        },
        obterEstado: construirEstado,
    };
}
