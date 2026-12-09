/**
 * Fonte única dos resultados da feira.
 *
 * Este módulo é puro: não acessa banco, não grava dados e não depende do Express.
 * Recebe os documentos já carregados pelas rotas e calcula médias/classificação.
 */
function idOf(value) {
  if (value === null || value === undefined) return '';
  return String(value._id || value);
}

function notaValida(value) {
  if (value === undefined || value === null || value === '') return null;
  const nota = Number(value);
  return Number.isFinite(nota) && nota >= 5 && nota <= 10 ? nota : null;
}

function compararEstandeOuTitulo(a, b) {
  const estandeA = a.numeroEstande !== undefined && a.numeroEstande !== null && a.numeroEstande !== ''
    ? Number(a.numeroEstande) : null;
  const estandeB = b.numeroEstande !== undefined && b.numeroEstande !== null && b.numeroEstande !== ''
    ? Number(b.numeroEstande) : null;

  if (estandeA !== null && estandeB !== null && estandeA !== estandeB) return estandeA - estandeB;
  if (estandeA !== null && estandeB === null) return -1;
  if (estandeA === null && estandeB !== null) return 1;

  return String(a.titulo || '').localeCompare(String(b.titulo || ''), 'pt-BR', {
    numeric: true,
    sensitivity: 'base'
  });
}

function compararResultados(a, b, criteriosDesempate) {
  const notaA = a.mediaGeralNumerica;
  const notaB = b.mediaGeralNumerica;

  if (notaA === null && notaB === null) return compararEstandeOuTitulo(a, b);
  if (notaA !== null && notaB === null) return -1;
  if (notaA === null && notaB !== null) return 1;
  if (notaA !== notaB) return notaB - notaA;

  const idsA = new Set((a.criterios || []).map(idOf));
  const idsB = new Set((b.criterios || []).map(idOf));

  for (const criterio of criteriosDesempate) {
    const criterioId = idOf(criterio);
    if (!idsA.has(criterioId) || !idsB.has(criterioId)) continue;

    const criterioA = a.mediasCriteriosNumericas[criterioId];
    const criterioB = b.mediasCriteriosNumericas[criterioId];
    const temMediaA = Number.isFinite(criterioA);
    const temMediaB = Number.isFinite(criterioB);

    if (temMediaA && temMediaB && criterioA !== criterioB) {
      return criterioB - criterioA;
    }
    if (temMediaA && !temMediaB) return -1;
    if (!temMediaA && temMediaB) return 1;
  }

  return compararEstandeOuTitulo(a, b);
}

/**
 * @param {object} dados
 * @param {Array} dados.projetos Projetos com categoria e criterios populados.
 * @param {Array} dados.avaliacoes Avaliações válidas (anuladas já excluídas).
 * @param {Array} dados.criteriosOficiais Critérios oficiais da feira.
 * @param {Array} [dados.avaliadores] Avaliadores com projetosAtribuidos.
 */
function calcularResultadosFeira({
  projetos = [],
  avaliacoes = [],
  criteriosOficiais = [],
  avaliadores = []
} = {}) {
  const avaliacoesPorProjeto = new Map();
  const notasPorProjetoCriterio = new Map();
  const notasPorCriterioGlobal = new Map();

  for (const avaliacao of avaliacoes) {
    const projetoId = idOf(avaliacao.projeto);
    if (!projetoId || avaliacao.status === 'anulada') continue;

    avaliacoesPorProjeto.set(projetoId, (avaliacoesPorProjeto.get(projetoId) || 0) + 1);

    // O schema oficial de Avaliacao.js define "itens" como armazenamento.
    // "notas" é mantido como fallback para registros legados já tratados pelo Dashboard.
    const itens = Array.isArray(avaliacao.itens)
      ? avaliacao.itens
      : (Array.isArray(avaliacao.notas) ? avaliacao.notas : []);

    for (const item of itens) {
      const criterioId = idOf(item.criterio);
      const nota = notaValida(item.nota);
      if (!criterioId || nota === null) continue;

      const chave = projetoId + ':' + criterioId;
      const acumulado = notasPorProjetoCriterio.get(chave) || { soma: 0, quantidade: 0 };
      acumulado.soma += nota;
      acumulado.quantidade += 1;
      notasPorProjetoCriterio.set(chave, acumulado);

      const global = notasPorCriterioGlobal.get(criterioId) || { soma: 0, quantidade: 0 };
      global.soma += nota;
      global.quantidade += 1;
      notasPorCriterioGlobal.set(criterioId, global);
    }
  }

  const desempates = criteriosOficiais
    .filter(c => Number(c.ordemDesempate) > 0)
    .slice()
    .sort((a, b) => Number(a.ordemDesempate) - Number(b.ordemDesempate));

  const resultados = projetos.map(projeto => {
    const projetoId = idOf(projeto);
    const criterios = Array.isArray(projeto.criterios) ? projeto.criterios : [];
    const mediasCriterios = {};
    const mediasCriteriosNumericas = {};
    let somaPonderada = 0;
    let somaPesos = 0;

    for (const criterio of criterios) {
      const criterioId = idOf(criterio);
      const acumulado = notasPorProjetoCriterio.get(projetoId + ':' + criterioId);

      if (acumulado && acumulado.quantidade > 0) {
        const media = acumulado.soma / acumulado.quantidade;
        mediasCriterios[criterioId] = media.toFixed(2);
        mediasCriteriosNumericas[criterioId] = media;

        const peso = Number(criterio.peso);
        if (Number.isFinite(peso) && peso > 0) {
          somaPonderada += media * peso;
          somaPesos += peso;
        }
      } else {
        mediasCriterios[criterioId] = '-';
        mediasCriteriosNumericas[criterioId] = null;
      }
    }

    const mediaGeralNumerica = somaPesos > 0 ? somaPonderada / somaPesos : null;
    const numAvaliacoes = avaliacoesPorProjeto.get(projetoId) || 0;
    const totalAvaliadores = avaliadores.filter(av =>
      Array.isArray(av.projetosAtribuidos) &&
      av.projetosAtribuidos.some(p => idOf(p) === projetoId)
    ).length;

    const criteriosAvaliados = new Set();
    for (const criterio of criterios) {
      const criterioId = idOf(criterio);
      const acumulado = notasPorProjetoCriterio.get(projetoId + ':' + criterioId);
      if (acumulado && acumulado.quantidade > 0) criteriosAvaliados.add(criterioId);
    }

    let statusAvaliacao = 'Não Avaliado';
    if (numAvaliacoes > 0) {
      statusAvaliacao = numAvaliacoes < totalAvaliadores || criteriosAvaliados.size < criterios.length
        ? 'Em avaliação'
        : 'Avaliado';
    }

    return {
      ...projeto,
      numAvaliacoes,
      totalAvaliadores,
      statusAvaliacao,
      mediasCriterios,
      mediasCriteriosNumericas,
      mediaGeralNumerica,
      mediaGeral: mediaGeralNumerica === null ? '-' : mediaGeralNumerica.toFixed(2),
      notaFinal: mediaGeralNumerica === null ? '-' : mediaGeralNumerica.toFixed(2),
      criteriosIds: criterios.map(idOf)
    };
  });

  const relatorioFinalPorProjeto = {};
  for (const resultado of resultados) {
    const categoriaNome = resultado.categoria?.nome || 'Sem Categoria';
    if (!relatorioFinalPorProjeto[categoriaNome]) relatorioFinalPorProjeto[categoriaNome] = [];
    relatorioFinalPorProjeto[categoriaNome].push(resultado);
  }

  for (const lista of Object.values(relatorioFinalPorProjeto)) {
    lista.sort((a, b) => compararResultados(a, b, desempates));
  }

  const mediaPorCriterio = {};
  for (const criterio of criteriosOficiais) {
    const acumulado = notasPorCriterioGlobal.get(idOf(criterio));
    if (acumulado && acumulado.quantidade > 0) {
      mediaPorCriterio[criterio.nome] = acumulado.soma / acumulado.quantidade;
    }
  }

  const statusProjetosCount = {
    'Não Avaliado': 0,
    'Em avaliação': 0,
    'Avaliado': 0
  };
  for (const resultado of resultados) {
    statusProjetosCount[resultado.statusAvaliacao] += 1;
  }

  let somaNotasValidas = 0;
  let quantidadeNotasValidas = 0;
  for (const acumulado of notasPorCriterioGlobal.values()) {
    somaNotasValidas += acumulado.soma;
    quantidadeNotasValidas += acumulado.quantidade;
  }

  return {
    resultados,
    relatorioFinalPorProjeto,
    mediaPorCriterio,
    statusProjetosCount,
    projetosAvaliadosCompletosCount: statusProjetosCount['Avaliado'],
    projetosPendentesAvaliacaoCount: statusProjetosCount['Em avaliação'],
    mediaGeralAvaliacoes: quantidadeNotasValidas > 0
      ? (somaNotasValidas / quantidadeNotasValidas).toFixed(2)
      : 'N/A'
  };
}

module.exports = {
  calcularResultadosFeira,
  compararEstandeOuTitulo,
  compararResultados,
  notaValida
};
