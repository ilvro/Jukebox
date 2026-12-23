// Exemplo MA17 (FG15): escolha de transição por estado e intensidade, com ramo alternativo.
import { VERSAO_FORMATO_FLUXO } from '../../vendor/mesa-core/fluxos.js';

const con = (id, de, saida, para) => ({ id, origemNo: de, origemSaida: saida, destinoNo: para, destinoEntrada: 'entrada' });
const no = (id, tipo, parametros = {}) => ({ id, tipo, parametros });

export function transicaoMa17() {
  return {
    versao: VERSAO_FORMATO_FLUXO,
    catalogoApp: 'jukebox',
    versaoCatalogo: 1,
    revisao: 1,
    idRegra: 'ma17-exploracao-para-combate',
    nos: [
      no('e', 'musica.troca-de-estado', { estado: 'exploracao' }),
      no('s', 'musica.condicao-estado', { estado: 'exploracao' }),
      no('i', 'musica.condicao-intensidade', { minimo: 0.6 }),
      no('t1', 'musica.escolher-transicao', { destino: 'combate-intenso', quando: 'proximo-compasso' }),
      no('t2', 'musica.escolher-transicao', { destino: 'combate-leve', quando: 'marcador', marcador: 'frase-2' }),
      no('f', 'comum.fim'),
      no('f2', 'comum.fim'),
    ],
    conexoes: [
      con('1', 'e', 'proximo', 's'),
      con('2', 's', 'sim', 'i'),
      con('3', 's', 'nao', 'f2'),
      con('4', 'i', 'sim', 't1'),
      con('5', 'i', 'nao', 't2'),
      con('6', 't1', 'proximo', 'f'),
      con('7', 't2', 'proximo', 'f'),
    ],
    layout: { posicoes: {} },
  };
}

export const estadoMa17 = () => ({ estado: 'exploracao', intensidade: 0.8 });
