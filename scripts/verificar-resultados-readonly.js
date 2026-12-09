/**
 * Verificação somente leitura da fonte central de resultados.
 *
 * Usa a MONGO_URI já configurada no ambiente existente.
 * Executa exclusivamente consultas find/findOne; não cria, altera ou remove dados.
 *
 * Uso: node scripts/verificar-resultados-readonly.js
 */
require('dotenv').config();

const mongoose = require('mongoose');
// Registra o modelo referenciado por Projeto.categoria antes do populate.
require('../models/Categoria');
const Feira = require('../models/Feira');
const Projeto = require('../models/Projeto');
const Avaliacao = require('../models/Avaliacao');
const Criterio = require('../models/Criterio');
const { calcularResultadosFeira } = require('../services/resultadosFeira');

function idOf(value) {
  return value == null ? '' : String(value._id || value);
}

function legacyConsolidado(projetos, avaliacoes, criteriosOficiais) {
  const porProjeto = new Map();

  for (const avaliacao of avaliacoes) {
    const projetoId = idOf(avaliacao.projeto);
    if (!projetoId || avaliacao.status === 'anulada') continue;

    const porCriterio = porProjeto.get(projetoId) || new Map();
    for (const item of (Array.isArray(avaliacao.itens) ? avaliacao.itens : [])) {
      if (!item.criterio || item.nota === undefined || item.nota === null || item.nota === '') continue;
      const nota = Number(item.nota);
      if (!Number.isFinite(nota) || nota < 5 || nota > 10) continue;

      const criterioId = idOf(item.criterio);
      const atual = porCriterio.get(criterioId) || { soma: 0, quantidade: 0 };
      atual.soma += nota;
      atual.quantidade += 1;
      porCriterio.set(criterioId, atual);
    }
    porProjeto.set(projetoId, porCriterio);
  }

  const resultados = projetos.map(projeto => {
    const notas = porProjeto.get(idOf(projeto)) || new Map();
    const mediasCriterios = {};
    let ponderada = 0;
    let pesos = 0;

    for (const criterio of (Array.isArray(projeto.criterios) ? projeto.criterios : [])) {
      const criterioId = idOf(criterio);
      const soma = notas.get(criterioId);
      if (!soma || !soma.quantidade) {
        mediasCriterios[criterioId] = '-';
        continue;
      }
      const media = soma.soma / soma.quantidade;
      mediasCriterios[criterioId] = media.toFixed(2);
      const peso = Number(criterio.peso);
      if (Number.isFinite(peso) && peso > 0) {
        ponderada += media * peso;
        pesos += peso;
      }
    }

    return {
      ...projeto,
      mediaGeral: pesos > 0 ? (ponderada / pesos).toFixed(2) : '-',
      mediasCriterios
    };
  });

  const desempates = criteriosOficiais
    .filter(c => Number(c.ordemDesempate) > 0)
    .slice()
    .sort((a, b) => Number(a.ordemDesempate) - Number(b.ordemDesempate));

  function fallback(a, b) {
    const ea = a.numeroEstande == null || a.numeroEstande === '' ? null : Number(a.numeroEstande);
    const eb = b.numeroEstande == null || b.numeroEstande === '' ? null : Number(b.numeroEstande);
    if (ea !== null && eb !== null && ea !== eb) return ea - eb;
    if (ea !== null && eb === null) return -1;
    if (ea === null && eb !== null) return 1;
    return String(a.titulo || '').localeCompare(String(b.titulo || ''), 'pt-BR', { numeric: true, sensitivity: 'base' });
  }

  const grupos = {};
  for (const projeto of resultados) {
    const categoria = projeto.categoria?.nome || 'Sem Categoria';
    (grupos[categoria] ||= []).push(projeto);
  }

  for (const lista of Object.values(grupos)) {
    lista.sort((a, b) => {
      const na = Number.parseFloat(a.mediaGeral);
      const nb = Number.parseFloat(b.mediaGeral);
      const temA = Number.isFinite(na);
      const temB = Number.isFinite(nb);
      if (!temA && !temB) return fallback(a, b);
      if (temA && !temB) return -1;
      if (!temA && temB) return 1;
      if (na !== nb) return nb - na;

      const idsA = new Set((a.criterios || []).map(idOf));
      const idsB = new Set((b.criterios || []).map(idOf));
      for (const criterio of desempates) {
        const criterioId = idOf(criterio);
        if (!idsA.has(criterioId) || !idsB.has(criterioId)) continue;
        const ma = Number.parseFloat(a.mediasCriterios[criterioId]);
        const mb = Number.parseFloat(b.mediasCriterios[criterioId]);
        if (Number.isFinite(ma) && Number.isFinite(mb) && ma !== mb) return mb - ma;
      }
      return fallback(a, b);
    });
  }
  return { resultados, grupos };
}

function compareFair(feira, central, legado, avaliacoes) {
  const oldById = new Map(legado.resultados.map(p => [idOf(p), p]));
  const newById = new Map(central.resultados.map(p => [idOf(p), p]));
  const divergencias = [];

  for (const [projetoId, novo] of newById) {
    const antigo = oldById.get(projetoId);
    if (!antigo) {
      divergencias.push({ tipo: 'projeto-ausente-no-legado' });
      continue;
    }
    if (novo.mediaGeral !== antigo.mediaGeral) {
      divergencias.push({ tipo: 'media-geral', projetoId });
    }
    for (const criterio of (novo.criterios || [])) {
      const criterioId = idOf(criterio);
      if (novo.mediasCriterios[criterioId] !== antigo.mediasCriterios[criterioId]) {
        divergencias.push({ tipo: 'media-criterio', projetoId, criterioId });
      }
    }
  }

  const ordemAntiga = Object.entries(legado.grupos).flatMap(([categoria, lista]) =>
    lista.map(p => categoria + ':' + idOf(p))
  );
  const ordemNova = Object.entries(central.relatorioFinalPorProjeto).flatMap(([categoria, lista]) =>
    lista.map(p => categoria + ':' + idOf(p))
  );
  const ordemIgual = JSON.stringify(ordemAntiga) === JSON.stringify(ordemNova);

  return {
    feira: feira.nome || '(sem nome)',
    projetos: central.resultados.length,
    avaliacoesValidas: avaliacoes.length,
    divergenciasDeCalculo: divergencias.length,
    ordemIgual,
    exemplos: divergencias.slice(0, 10)
  };
}

async function main() {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI não está disponível neste ambiente. Nenhuma conexão foi aberta.');
  }

  await mongoose.connect(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
    readPreference: 'primary'
  });

  try {
    const feiras = await Feira.find({ status: 'ativa' }).lean();
    const relatorios = [];

    for (const feira of feiras) {
      const filtro = { feira: feira._id, escolaId: feira.escolaId };
      const [projetos, avaliacoes, criteriosOficiais] = await Promise.all([
        Projeto.find(filtro).populate('categoria').populate('criterios').lean(),
        Avaliacao.find({ ...filtro, status: { $ne: 'anulada' } }).lean(),
        Criterio.find(filtro).sort({ ordemDesempate: 1, nome: 1 }).lean()
      ]);

      const central = calcularResultadosFeira({ projetos, avaliacoes, criteriosOficiais });
      const legado = legacyConsolidado(projetos, avaliacoes, criteriosOficiais);
      relatorios.push(compareFair(feira, central, legado, avaliacoes));
    }

    console.log(JSON.stringify({
      modo: 'SOMENTE LEITURA',
      feirasAtivasAnalisadas: relatorios.length,
      resultados: relatorios
    }, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(error => {
  console.error('Falha na verificação somente leitura:', error.message);
  process.exitCode = 1;
});
