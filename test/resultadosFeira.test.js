const test = require('node:test');
const assert = require('node:assert/strict');
const { calcularResultadosFeira, notaValida } = require('../services/resultadosFeira');

const categoria = { _id: 'cat1', nome: 'Robótica' };
const criterioA = { _id: 'c1', nome: 'Criatividade', peso: 2, ordemDesempate: 1 };
const criterioB = { _id: 'c2', nome: 'Execução', peso: 1, ordemDesempate: 0 };

function projeto(_id, titulo, numeroEstande, criterios = [criterioA, criterioB]) {
  return { _id, titulo, numeroEstande, categoria, criterios };
}

function avaliacao(projetoId, itens, status = 'valida') {
  return { projeto: projetoId, itens, status };
}

test('aceita somente notas numéricas entre 5 e 10', () => {
  assert.equal(notaValida(5), 5);
  assert.equal(notaValida('10'), 10);
  assert.equal(notaValida(4.99), null);
  assert.equal(notaValida(10.01), null);
  assert.equal(notaValida(''), null);
  assert.equal(notaValida('abc'), null);
});

test('calcula médias por critério e média geral ponderada', () => {
  const resultado = calcularResultadosFeira({
    projetos: [projeto('p1', 'Projeto A', 1)],
    avaliacoes: [
      avaliacao('p1', [{ criterio: 'c1', nota: 8 }, { criterio: 'c2', nota: 10 }]),
      avaliacao('p1', [{ criterio: 'c1', nota: 10 }, { criterio: 'c2', nota: 8 }])
    ],
    criteriosOficiais: [criterioA, criterioB]
  }).resultados[0];

  assert.equal(resultado.mediasCriterios.c1, '9.00');
  assert.equal(resultado.mediasCriterios.c2, '9.00');
  assert.equal(resultado.mediaGeral, '9.00');
  assert.equal(resultado.numAvaliacoes, 2);
});

test('ignora avaliações anuladas, notas inválidas e critérios que não pertencem ao projeto', () => {
  const resultado = calcularResultadosFeira({
    projetos: [projeto('p1', 'Projeto A', 1, [criterioA])],
    avaliacoes: [
      avaliacao('p1', [{ criterio: 'c1', nota: 8 }]),
      avaliacao('p1', [{ criterio: 'c1', nota: 10 }], 'anulada'),
      avaliacao('p1', [{ criterio: 'c1', nota: 4 }]),
      avaliacao('p1', [{ criterio: 'c2', nota: 10 }])
    ],
    criteriosOficiais: [criterioA, criterioB]
  }).resultados[0];

  assert.equal(resultado.mediasCriterios.c1, '8.00');
  assert.equal(resultado.numAvaliacoes, 3);
  assert.equal(resultado.mediaGeral, '8.00');
});

test('usa notas como fallback legado quando itens não existe', () => {
  const resultado = calcularResultadosFeira({
    projetos: [projeto('p1', 'Projeto A', 1, [criterioA])],
    avaliacoes: [{ projeto: 'p1', notas: [{ criterio: 'c1', nota: 7 }] }],
    criteriosOficiais: [criterioA]
  }).resultados[0];

  assert.equal(resultado.mediaGeral, '7.00');
});

test('desempata pela ordem configurada quando a média geral é igual e o critério é comum', () => {
  const projetos = [
    projeto('p2', 'Projeto B', 2),
    projeto('p1', 'Projeto A', 1)
  ];
  const resultado = calcularResultadosFeira({
    projetos,
    avaliacoes: [
      avaliacao('p2', [{ criterio: 'c1', nota: 8 }, { criterio: 'c2', nota: 8 }]),
      avaliacao('p1', [{ criterio: 'c1', nota: 9 }, { criterio: 'c2', nota: 6 }])
    ],
    criteriosOficiais: [criterioA, criterioB]
  });

  // Ambos têm média ponderada 8; Criatividade é o primeiro critério de desempate.
  assert.equal(resultado.resultados.find(p => p._id === 'p1').mediaGeral, '8.00');
  assert.equal(resultado.resultados.find(p => p._id === 'p2').mediaGeral, '8.00');
  assert.deepEqual(resultado.relatorioFinalPorProjeto.Robótica.map(p => p._id), ['p1', 'p2']);
});

test('não aplica critério de desempate que não pertence aos dois projetos', () => {
  const projetos = [
    projeto('p2', 'Projeto B', 2, [criterioB]),
    projeto('p1', 'Projeto A', 1, [criterioA])
  ];
  const resultado = calcularResultadosFeira({
    projetos,
    avaliacoes: [
      avaliacao('p2', [{ criterio: 'c2', nota: 8 }]),
      avaliacao('p1', [{ criterio: 'c1', nota: 8 }])
    ],
    criteriosOficiais: [criterioA]
  });

  assert.deepEqual(resultado.relatorioFinalPorProjeto.Robótica.map(p => p._id), ['p1', 'p2']);
});

test('projetos sem nota ficam depois dos avaliados e são ordenados por estande', () => {
  const resultado = calcularResultadosFeira({
    projetos: [
      projeto('p3', 'Projeto C', 3),
      projeto('p2', 'Projeto B', 2),
      projeto('p1', 'Projeto A', 1)
    ],
    avaliacoes: [avaliacao('p3', [{ criterio: 'c1', nota: 7 }])],
    criteriosOficiais: [criterioA, criterioB]
  });

  assert.deepEqual(resultado.relatorioFinalPorProjeto.Robótica.map(p => p._id), ['p3', 'p1', 'p2']);
});

test('calcula média global por critério para os indicadores do dashboard', () => {
  const resultado = calcularResultadosFeira({
    projetos: [projeto('p1', 'Projeto A', 1)],
    avaliacoes: [
      avaliacao('p1', [{ criterio: 'c1', nota: 8 }]),
      avaliacao('p1', [{ criterio: 'c1', nota: 10 }])
    ],
    criteriosOficiais: [criterioA]
  });

  assert.equal(resultado.mediaPorCriterio.Criatividade, 9);
});


test('centraliza contagens de status e média geral das notas válidas para o dashboard', () => {
  const projetos = [
    projeto('p1', 'Projeto A', 1, [criterioA]),
    projeto('p2', 'Projeto B', 2, [criterioA]),
    projeto('p3', 'Projeto C', 3, [criterioA])
  ];
  const avaliadores = [
    { _id: 'av1', projetosAtribuidos: ['p1', 'p2'] },
    { _id: 'av2', projetosAtribuidos: ['p1', 'p2'] }
  ];
  const resultado = calcularResultadosFeira({
    projetos,
    avaliacoes: [
      avaliacao('p1', [{ criterio: 'c1', nota: 8 }]),
      avaliacao('p1', [{ criterio: 'c1', nota: 10 }]),
      avaliacao('p2', [{ criterio: 'c1', nota: 7 }])
    ],
    criteriosOficiais: [criterioA],
    avaliadores
  });

  assert.deepEqual(resultado.statusProjetosCount, {
    'Não Avaliado': 1,
    'Em avaliação': 1,
    'Avaliado': 1
  });
  assert.equal(resultado.projetosAvaliadosCompletosCount, 1);
  assert.equal(resultado.projetosPendentesAvaliacaoCount, 1);
  assert.equal(resultado.mediaGeralAvaliacoes, '8.33');
});

test('prioriza projeto com nota no critério de desempate quando o outro não tem nota', () => {
  const projetos = [
    projeto('p2', 'Projeto B', 2),
    projeto('p1', 'Projeto A', 1)
  ];
  const resultado = calcularResultadosFeira({
    projetos,
    avaliacoes: [
      avaliacao('p2', [{ criterio: 'c2', nota: 8 }]),
      avaliacao('p1', [{ criterio: 'c1', nota: 8 }, { criterio: 'c2', nota: 8 }])
    ],
    criteriosOficiais: [criterioA, criterioB]
  });

  assert.equal(resultado.resultados.find(p => p._id === 'p1').mediaGeral, '8.00');
  assert.equal(resultado.resultados.find(p => p._id === 'p2').mediaGeral, '8.00');
  assert.deepEqual(resultado.relatorioFinalPorProjeto.Robótica.map(p => p._id), ['p1', 'p2']);
});
