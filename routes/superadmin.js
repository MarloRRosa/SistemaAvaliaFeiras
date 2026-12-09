// routes/superadmin.js
const express = require('express');
const { validarTokenCsrf } = require('../utils/csrf');
const router = express.Router();

// Todas as operações que alteram dados exigem token CSRF válido.
router.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return validarTokenCsrf(req, res, next);
  }
  return next();
});
const mongoose = require('mongoose');
const Escola = require('../models/Escola');
const Admin = require('../models/Admin');
const SuperAdmin = require('../models/SuperAdmin');
const Avaliador = require('../models/Avaliador');
const Projeto = require('../models/Projeto');
const Avaliacao = require('../models/Avaliacao');
const Criterio = require('../models/Criterio');
const Feira = require('../models/Feira');
const bcrypt = require('bcryptjs');
const SolicitacaoAcesso = require('../models/SolicitacaoAcesso');
require('dotenv').config();
const Feedback = require('../models/Feedback');
const Mensagem = require('../models/mensagensSuporte');

const { Resend } = require('resend');

// ========================================================================
// Funções Auxiliares e Configurações
// ========================================================================

const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

/**
 * Envia e-mail via Resend.
 * Requer:
 * - RESEND_API_KEY
 * - EMAIL_FROM
 */
async function sendEmail({ to, subject, html }) {
  if (!process.env.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY não configurada');
  }
  if (!process.env.EMAIL_FROM) {
    throw new Error('EMAIL_FROM não configurada');
  }
  if (!resend) {
  throw new Error('Serviço de e-mail não inicializado.');
  }

  return resend.emails.send({
    from: process.env.EMAIL_FROM,
    to: Array.isArray(to) ? to : [to],
    subject,
    html
  });
}

/**
 * Hashes uma senha usando bcrypt.
 * @param {string} password A senha em texto plano.
 * @returns {Promise<string>} A senha hashed.
 */
async function hashPassword(password) {
  const salt = await bcrypt.genSalt(10);
  const hash = await bcrypt.hash(password, salt);
  return hash;
}

/**
 * Gera uma senha temporária aleatória.
 * @param {number} length O comprimento da senha (padrão: 8).
 * @returns {string} A senha temporária.
 */
function generateTemporaryPassword(length = 8) {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+';
  let password = '';
  for (let i = 0; i < length; i++) {
    password += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return password;
}

/**
 * Envia um e-mail com a senha temporária do administrador (via Resend).
 * @param {object} admin Objeto do administrador com nome e email.
 * @param {string} temporaryPassword A senha temporária gerada.
 * @param {string} appUrl A URL base da aplicação para links.
 * @returns {Promise<boolean>} True se o e-mail foi enviado, false caso contrário.
 */
async function sendAdminTemporaryPasswordEmail(admin, temporaryPassword, appUrl) {
  const subject = 'Sua Senha de Administrador do AvaliaFeiras foi Redefinida';
  const html = `
      <p>Olá, ${admin.nome},</p>
      <p>Sua senha de administrador da escola no sistema AvaliaFeiras foi redefinida pelo Super Admin.</p>
      <p>Sua nova senha provisória é: <strong>${temporaryPassword}</strong></p>
      <p>Recomendamos fortemente que você altere sua senha imediatamente após o login para garantir a segurança da sua conta.</p>
      <p>Clique aqui para fazer login: <a href="${appUrl}/admin/login">${appUrl}/admin/login</a></p>
      <p>Atenciosamente,<br>Equipe AvaliaFeiras</p>
      <hr>
      <p style="font-size: 10px; color: #777;">Este é um e-mail automático, por favor, não responda.</p>
  `;

  try {
    await sendEmail({
      to: admin.email,
      subject,
      html
    });

    console.log(`E-mail com senha provisória enviado para ${admin.email}`);
    return true;
  } catch (error) {
    console.error(`Erro ao enviar e-mail de senha provisória para ${admin.email}:`, error);
    return false;
  }
}

/**
 * Middleware para verificar se o usuário é um Super Admin e está autenticado.
 * @param {object} req Objeto de requisição.
 * @param {object} res Objeto de resposta.
 * @param {function} next Próxima função middleware.
 */
function verificarSuperAdmin(req, res, next) {
  if (res.headersSent) {
    console.warn('Headers já enviados em verificarSuperAdmin, abortando.');
    return;
  }
  if (req.session && req.session.superAdminId) {
    return next();
  }
  req.flash('error_msg', 'Você precisa estar logado como Super Admin para acessar esta área.');
  res.redirect('/superadmin/login');
}

// ========================================================================
// ROTAS DE AUTENTICAÇÃO DO SUPER ADMIN
// ========================================================================

// Rota para o formulário de login do Super Admin
router.get('/login', (req, res) => {
  const message = req.query.message;
  const error = req.query.error;

  if (message === 'logout_success') {
    req.flash('success_msg', 'Você foi desconectado com sucesso.');
  } else if (message) {
    req.flash('success_msg', message);
  }

  if (error === 'logout_failed') {
    req.flash('error_msg', 'Erro ao fazer logout.');
  } else if (error) {
    req.flash('error_msg', error);
  }

  // Limpar query params message/error para evitar loop
  if (req.originalUrl.includes('?')) {
    const url = new URL(req.originalUrl, `http://${req.headers.host}`);
    const hasParamsToClear =
      url.searchParams.has('message') || url.searchParams.has('error');

    url.searchParams.delete('message');
    url.searchParams.delete('error');

    if (hasParamsToClear) {
      res.redirect(url.pathname + url.search);
      return;
    }
  }

  if (req.session.superAdminId) {
    return res.redirect('/superadmin/dashboard');
  }

  res.render('superadmin/login', {
    titulo: 'Login Super Admin',
    layout: false,
    error_msg: req.flash('error_msg'),
    success_msg: req.flash('success_msg')
  });
});

// Rota para lidar com o login do Super Admin
router.post('/login', validarTokenCsrf, async (req, res) => {
  const { email, senha } = req.body;

  if (!email || !senha || typeof email !== 'string' || typeof senha !== 'string') {
    req.flash('error_msg', 'Por favor, preencha todos os campos.');
    return res.render('superadmin/login', {
      titulo: 'Login Super Admin',
      layout: false,
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  }

  try {
    const emailLowerCase = email.trim().toLowerCase();
    const superAdmin = await SuperAdmin.findOne({ email: emailLowerCase });

    // A mesma mensagem é usada para e-mail inexistente ou senha incorreta.
    if (!superAdmin || !(await bcrypt.compare(senha, superAdmin.senha))) {
      req.flash('error_msg', 'Credenciais inválidas.');
      return res.render('superadmin/login', {
        titulo: 'Login Super Admin',
        layout: false,
        error_msg: req.flash('error_msg'),
        success_msg: req.flash('success_msg')
      });
    }

    // Evita fixação de sessão: cria um ID novo após autenticação.
    req.session.regenerate(err => {
      if (err) {
        console.error('Falha ao regenerar sessão do Super Admin:', err.message);
        req.flash('error_msg', 'Não foi possível iniciar sua sessão. Tente novamente.');
        return res.redirect('/superadmin/login');
      }

      req.session.superAdminId = superAdmin._id.toString();
      req.session.save(saveErr => {
        if (saveErr) {
          console.error('Falha ao salvar sessão do Super Admin:', saveErr.message);
          return req.session.destroy(() => res.redirect('/superadmin/login'));
        }
        req.flash('success_msg', 'Bem-vindo ao Painel Super Admin!');
        return res.redirect('/superadmin/dashboard');
      });
    });
  } catch (err) {
    console.error('Erro no login do Super Admin:', err.message);
    if (!res.headersSent) {
      req.flash('error_msg', 'Ocorreu um erro ao tentar fazer login. Tente novamente.');
      return res.render('superadmin/login', {
        titulo: 'Login Super Admin',
        layout: false,
        error_msg: req.flash('error_msg'),
        success_msg: req.flash('success_msg')
      });
    }
  }
});

// Encerrar sessão somente por POST: um link ou pré-carregamento GET
// não deve conseguir desconectar o usuário.
function encerrarSessaoSuperAdmin(req, res) {
  req.session.destroy(err => {
    if (err) {
      console.error('Erro ao destruir sessão do Super Admin:', err.message);
      return res.redirect('/superadmin/login?error=logout_failed');
    }
    res.clearCookie('connect.sid');
    return res.redirect('/superadmin/login?message=logout_success');
  });
}

router.post('/logout', verificarSuperAdmin, encerrarSessaoSuperAdmin);

// Alteração da senha do próprio Super Admin.
// O formulário correspondente está disponível no modal do dashboard.ejs.
router.post('/conta/alterar-senha', verificarSuperAdmin, async (req, res) => {
  const { senhaAtual, novaSenha, confirmarSenha } = req.body;
  const retorno = '/superadmin/dashboard';

  if (
    typeof senhaAtual !== 'string' ||
    typeof novaSenha !== 'string' ||
    typeof confirmarSenha !== 'string' ||
    !senhaAtual || !novaSenha || !confirmarSenha
  ) {
    req.flash('error_msg', 'Preencha todos os campos para alterar a senha.');
    return res.redirect(retorno);
  }

  if (novaSenha.length < 12) {
    req.flash('error_msg', 'A nova senha deve ter pelo menos 12 caracteres.');
    return res.redirect(retorno);
  }

  if (novaSenha !== confirmarSenha) {
    req.flash('error_msg', 'A confirmação da nova senha não confere.');
    return res.redirect(retorno);
  }

  if (senhaAtual === novaSenha) {
    req.flash('error_msg', 'A nova senha deve ser diferente da senha atual.');
    return res.redirect(retorno);
  }

  try {
    const superAdmin = await SuperAdmin.findById(req.session.superAdminId);
    if (!superAdmin) {
      req.flash('error_msg', 'Conta Super Admin não encontrada. Faça login novamente.');
      return req.session.destroy(() => res.redirect('/superadmin/login'));
    }

    const senhaAtualValida = await bcrypt.compare(senhaAtual, superAdmin.senha);
    if (!senhaAtualValida) {
      req.flash('error_msg', 'A senha atual está incorreta.');
      return res.redirect(retorno);
    }

    const id = superAdmin._id.toString();
    const senhaHasheada = await hashPassword(novaSenha);

    // Encerra as sessões existentes antes de persistir a nova senha.
    // O connect-mongodb-session guarda os dados como objeto em "session".
    await mongoose.connection.collection('sessions').deleteMany({
      'session.superAdminId': id
    });

    superAdmin.senha = senhaHasheada;
    await superAdmin.save();

    req.session.regenerate(err => {
      if (err) {
        console.error('Senha alterada, mas não foi possível recriar a sessão:', err.message);
        return res.redirect('/superadmin/login?message=Senha%20alterada.%20Entre%20novamente.');
      }

      req.session.superAdminId = id;
      req.session.save(saveErr => {
        if (saveErr) {
          console.error('Senha alterada, mas não foi possível salvar a nova sessão:', saveErr.message);
          return req.session.destroy(() => res.redirect('/superadmin/login'));
        }
        req.flash('success_msg', 'Senha alterada com sucesso. As sessões anteriores foram encerradas.');
        return res.redirect(retorno);
      });
    });
  } catch (err) {
    console.error('Erro ao alterar senha do Super Admin:', err.message);
    req.flash('error_msg', 'Não foi possível alterar a senha. Tente novamente.');
    return res.redirect(retorno);
  }
});

// ========================================================================
// ROTAS DO DASHBOARD E GESTÃO DE ESCOLAS (AGORA COM ABAS E RELATÓRIOS)
// ========================================================================

router.get('/dashboard', verificarSuperAdmin, async (req, res) => {
  try {
    const activeTab = req.query.tab || 'visao-geral';

    let dataForTab = {
      totalEscolas: 0,
      totalAdmins: 0,
      totalAvaliadores: 0,
      totalProjetos: 0,
      totalAvaliacoes: 0,
      totalSolicitacoesPendentes: 0,
      escolasDetalhes: [],
      solicitacoes: [],
      projetosNaoAvaliados: [],
      todasEscolas: [],
      selectedEscolaId: '',
      rankingProjetosPorCategoria: {},
      resumoAvaliadoresPorEscola: []
    };

    const escolasCadastradas = await Escola.find().sort({ nome: 1 }).lean();
    dataForTab.todasEscolas = escolasCadastradas;

    if (activeTab === 'visao-geral') {
      dataForTab.totalEscolas = await Escola.countDocuments();
      dataForTab.totalAdmins = await Admin.countDocuments();
      dataForTab.totalAvaliadores = await Avaliador.countDocuments();
      dataForTab.totalProjetos = await Projeto.countDocuments();
      dataForTab.totalAvaliacoes = await Avaliacao.countDocuments({ status: { $ne: 'anulada' } });
      dataForTab.totalSolicitacoesPendentes = await SolicitacaoAcesso.countDocuments({
        status: 'Pendente'
      });
    } else if (activeTab === 'gerenciar-escolas') {
      const escolasComDetalhes = await Promise.all(
        escolasCadastradas.map(async escola => {
          const adminPrincipal = await Admin.findOne({ escolaId: escola._id });
          const numProjetos = await Projeto.countDocuments({ escolaId: escola._id });
          const numAvaliadores = await Avaliador.countDocuments({ escolaId: escola._id });
          const numAvaliacoes = await Avaliacao.countDocuments({ escolaId: escola._id, status: { $ne: 'anulada' } });

          return {
            ...escola,
            adminEmail: adminPrincipal ? adminPrincipal.email : 'N/A',
            numProjetos,
            numAvaliadores,
            numAvaliacoes
          };
        })
      );
      dataForTab.escolasDetalhes = escolasComDetalhes;
    } else if (activeTab === 'solicitacoes') {
      dataForTab.solicitacoes = await SolicitacaoAcesso.find({ status: 'Pendente' })
        .sort({ dataSolicitacao: 'asc' })
        .lean();
    } else if (activeTab === 'projetos-sem-avaliacao') {
      const selectedEscolaId = req.query.escolaId;
      dataForTab.selectedEscolaId = selectedEscolaId;

      if (selectedEscolaId && mongoose.Types.ObjectId.isValid(selectedEscolaId)) {
        const feiraAtual = await Feira.findOne({ status: 'ativa', escolaId: selectedEscolaId });

        if (feiraAtual) {
          const projetos = await Projeto.find({
            feira: feiraAtual._id,
            escolaId: selectedEscolaId
          }).lean();

          const avaliacoes = await Avaliacao.find({
            feira: feiraAtual._id,
            escolaId: selectedEscolaId,
            status: { $ne: 'anulada' }
          }).lean();

          const avaliadores = await Avaliador.find({
            feira: feiraAtual._id,
            escolaId: selectedEscolaId
          }).lean();

          const criteriosDaFeira = await Criterio.find({
            feira: feiraAtual._id,
            escolaId: selectedEscolaId
          }).select('_id').lean();
          const criteriosValidosDaFeira = new Set(criteriosDaFeira.map(c => String(c._id)));

          for (const projeto of projetos) {
            const avaliacoesDoProjeto = avaliacoes.filter(
              a => a.projeto && String(a.projeto) === String(projeto._id)
            );
            const criteriosDoProjeto = [...new Set(
              (projeto.criterios || []).map(id => String(id))
                .filter(id => criteriosValidosDaFeira.has(id))
            )];

            let isCompleta = false;
            if (criteriosDoProjeto.length > 0) {
              const criteriosComNota = new Set();
              for (const avaliacao of avaliacoesDoProjeto) {
                for (const item of (Array.isArray(avaliacao.itens) ? avaliacao.itens : [])) {
                  const nota = Number(item.nota);
                  const criterioId = String(item.criterio || '');
                  if (criteriosDoProjeto.includes(criterioId) &&
                      Number.isFinite(nota) && nota >= 5 && nota <= 10) {
                    criteriosComNota.add(criterioId);
                  }
                }
              }
              isCompleta = criteriosComNota.size === criteriosDoProjeto.length;
            } else {
              isCompleta = avaliacoesDoProjeto.length > 0;
            }

            if (!isCompleta) {
              const assignedEvaluators = avaliadores
                .filter(
                  av =>
                    av.projetosAtribuidos &&
                    av.projetosAtribuidos.some(pa => String(pa) === String(projeto._id))
                )
                .map(av => av.nome)
                .join(', ');

              dataForTab.projetosNaoAvaliados.push({
                titulo: projeto.titulo,
                turma: projeto.turma,
                avaliadoresDesignados: assignedEvaluators || 'Nenhum avaliador atribuído',
                numAvaliacoesRecebidas: avaliacoesDoProjeto.length,
                totalCriteriosNecessarios: criteriosDoProjeto.length
              });
            }
          }
        }
      }
    } else if (activeTab === 'ranking-projetos') {
      // Carrega projetos, avaliações e critérios em lote para evitar consultas
      // repetidas dentro dos loops (N+1 queries).
      const categorias = await Criterio.aggregate([
        { $match: { feira: { $ne: null } } },
        { $group: { _id: '$categoriaId', nome: { $first: '$categoria.nome' } } },
        {
          $lookup: {
            from: 'categorias',
            localField: '_id',
            foreignField: '_id',
            as: 'categoriaInfo'
          }
        },
        { $unwind: { path: '$categoriaInfo', preserveNullAndEmptyArrays: true } },
        {
          $lookup: {
            from: 'escolas',
            localField: 'categoriaInfo.escolaId',
            foreignField: '_id',
            as: 'escolaInfo'
          }
        },
        { $unwind: { path: '$escolaInfo', preserveNullAndEmptyArrays: true } },
        {
          $lookup: {
            from: 'feiras',
            localField: 'categoriaInfo.feira',
            foreignField: '_id',
            as: 'feiraInfo'
          }
        },
        { $unwind: { path: '$feiraInfo', preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id: 1,
            nome: '$categoriaInfo.nome',
            escolaNome: '$escolaInfo.nome',
            feiraNome: '$feiraInfo.nome'
          }
        }
      ]);

      const categoriaIds = categorias.map(c => c._id).filter(Boolean);
      const escolaIds = escolasCadastradas.map(escola => escola._id);
      const projetos = categoriaIds.length && escolaIds.length
        ? await Projeto.find({
            categoria: { $in: categoriaIds },
            escolaId: { $in: escolaIds }
          }).lean()
        : [];
      const projetoIds = projetos.map(p => p._id);
      const feiraIds = [...new Set(projetos.map(p => p.feira ? String(p.feira) : null).filter(Boolean))];
      const [avaliacoes, criterios] = projetoIds.length
        ? await Promise.all([
            Avaliacao.find({
              projeto: { $in: projetoIds },
              escolaId: { $in: escolaIds },
              feira: { $in: feiraIds },
              status: { $ne: 'anulada' }
            }).lean(),
            Criterio.find({
              _id: { $in: projetos.flatMap(p => p.criterios || []) },
              escolaId: { $in: escolaIds },
              feira: { $in: feiraIds }
            }).lean()
          ])
        : [[], []];

      const avaliacoesPorProjeto = new Map();
      for (const avaliacao of avaliacoes) {
        const key = String(avaliacao.projeto);
        if (!avaliacoesPorProjeto.has(key)) avaliacoesPorProjeto.set(key, []);
        avaliacoesPorProjeto.get(key).push(avaliacao);
      }
      const criteriosPorId = new Map(criterios.map(c => [String(c._id), c]));
      const projetosPorCategoria = new Map();
      for (const projeto of projetos) {
        const key = String(projeto.categoria);
        if (!projetosPorCategoria.has(key)) projetosPorCategoria.set(key, []);
        projetosPorCategoria.get(key).push(projeto);
      }

      const rankingPorCategoria = {};
      for (const categoria of categorias) {
        const projetosDaCategoria = projetosPorCategoria.get(String(categoria._id)) || [];
        const projetosComRanking = [];

        for (const projeto of projetosDaCategoria) {
          const avaliacoesDoProjeto = avaliacoesPorProjeto.get(String(projeto._id)) || [];
          if (avaliacoesDoProjeto.length === 0) continue;

          const criteriosOficiaisProjeto = (projeto.criterios || [])
            .map(id => criteriosPorId.get(String(id)))
            .filter(Boolean);
          const notasPorCriterio = new Map();
          criteriosOficiaisProjeto.forEach(crit => notasPorCriterio.set(String(crit._id), []));

          for (const avaliacao of avaliacoesDoProjeto) {
            for (const item of (avaliacao.itens || [])) {
              const notas = notasPorCriterio.get(String(item.criterio));
              const nota = Number(item.nota);
              if (notas && item.nota !== undefined && item.nota !== null &&
                  item.nota !== '' && Number.isFinite(nota) && nota >= 5 && nota <= 10) {
                notas.push(nota);
              }
            }
          }

          let totalPontuacao = 0;
          let totalPesos = 0;
          const mediasCriteriosProjeto = {};
          for (const criterio of criteriosOficiaisProjeto) {
            const criterioId = String(criterio._id);
            const notas = notasPorCriterio.get(criterioId) || [];
            const peso = Number(criterio.peso);
            if (notas.length > 0) {
              const mediaCriterio = notas.reduce((sum, nota) => sum + nota, 0) / notas.length;
              mediasCriteriosProjeto[criterioId] = mediaCriterio;
              if (Number.isFinite(peso) && peso > 0) {
                totalPontuacao += mediaCriterio * peso;
                totalPesos += peso;
              }
            }
          }

          const mediaGeral = totalPesos > 0 ? (totalPontuacao / totalPesos).toFixed(2) : '0.00';
          projetosComRanking.push({
            titulo: projeto.titulo,
            mediaGeral: parseFloat(mediaGeral),
            numAvaliacoes: avaliacoesDoProjeto.length,
            criterios: criteriosOficiaisProjeto.map(criterio => ({
              id: String(criterio._id),
              ordemDesempate: Number(criterio.ordemDesempate) || 0
            })),
            mediasCriterios: mediasCriteriosProjeto
          });
        }
        projetosComRanking.sort((a, b) => {
          if (b.mediaGeral !== a.mediaGeral) return b.mediaGeral - a.mediaGeral;

          const criteriosComunsPrioritarios = (a.criterios || [])
            .filter(criterio =>
              Number(criterio.ordemDesempate) > 0 &&
              (b.criterios || []).some(outro => outro.id === criterio.id)
            )
            .sort((x, y) =>
              Number(x.ordemDesempate) - Number(y.ordemDesempate)
            );

          for (const criterio of criteriosComunsPrioritarios) {
            const notaA = Number(a.mediasCriterios?.[criterio.id]);
            const notaB = Number(b.mediasCriterios?.[criterio.id]);
            if (Number.isFinite(notaA) && Number.isFinite(notaB) && notaA !== notaB) {
              return notaB - notaA;
            }
          }

          return 0;
        });
        const chaveCategoria = `${categoria.nome || 'Sem Categoria'} — ${categoria.escolaNome || 'Escola não identificada'} — ${categoria.feiraNome || 'Feira não identificada'}`;
        rankingPorCategoria[chaveCategoria] = projetosComRanking;
      }
      dataForTab.rankingProjetosPorCategoria = rankingPorCategoria;
    } else if (activeTab === 'resumo-avaliadores') {
      // Busca todos os avaliadores, projetos atribuídos, avaliações e critérios
      // em lotes. Mantém a mesma regra de avaliação completa usada anteriormente.
      const escolaIds = escolasCadastradas.map(escola => escola._id);
      const avaliadores = escolaIds.length
        ? await Avaliador.find({ escolaId: { $in: escolaIds } }).lean()
        : [];
      const projetosAtribuidosIds = [...new Set(
        avaliadores.flatMap(av => (av.projetosAtribuidos || []).map(id => String(id)))
      )];
      const [projetosAtribuidos, avaliacoes] = projetosAtribuidosIds.length
        ? await Promise.all([
            Projeto.find({ _id: { $in: projetosAtribuidosIds } }).lean(),
            Avaliacao.find({
              avaliador: { $in: avaliadores.map(av => av._id) },
              projeto: { $in: projetosAtribuidosIds },
              status: { $ne: 'anulada' }
            }).lean()
          ])
        : [[], []];

      const projetoPorId = new Map(projetosAtribuidos.map(p => [String(p._id), p]));
      const avaliacaoPorPar = new Map(
        avaliacoes.map(a => [`${String(a.avaliador)}:${String(a.projeto)}`, a])
      );
      const feiraIds = [...new Set(projetosAtribuidos.map(p => p.feira ? String(p.feira) : null).filter(Boolean))];
      const criteriosDaEscola = feiraIds.length && escolaIds.length
        ? await Criterio.find({ feira: { $in: feiraIds }, escolaId: { $in: escolaIds } }).select('_id escolaId feira').lean()
        : [];
      const criteriosValidosPorEscolaFeira = new Map();
      for (const criterio of criteriosDaEscola) {
        const key = `${String(criterio.escolaId)}:${String(criterio.feira)}`;
        if (!criteriosValidosPorEscolaFeira.has(key)) criteriosValidosPorEscolaFeira.set(key, new Set());
        criteriosValidosPorEscolaFeira.get(key).add(String(criterio._id));
      }
      const avaliadoresPorEscola = new Map();
      for (const avaliador of avaliadores) {
        const key = String(avaliador.escolaId);
        if (!avaliadoresPorEscola.has(key)) avaliadoresPorEscola.set(key, []);
        avaliadoresPorEscola.get(key).push(avaliador);
      }

      const resumoAvaliadores = escolasCadastradas.map(escola => {
        const avaliadoresDaEscola = avaliadoresPorEscola.get(String(escola._id)) || [];
        const avaliadoresFormatados = avaliadoresDaEscola.map(avaliador => {
          const projetosIds = avaliador.projetosAtribuidos || [];
          let numAvaliacoesCompletas = 0;

          for (const projetoId of projetosIds) {
            const projeto = projetoPorId.get(String(projetoId));
            const avaliacao = avaliacaoPorPar.get(`${String(avaliador._id)}:${String(projetoId)}`);
            if (!projeto || !projeto.feira || String(projeto.escolaId) !== String(escola._id)) continue;
            if (!avaliacao || String(avaliacao.escolaId) !== String(escola._id) ||
                String(avaliacao.feira) !== String(projeto.feira) ||
                !Array.isArray(avaliacao.itens) || avaliacao.itens.length === 0) continue;

            const criteriosValidos = criteriosValidosPorEscolaFeira.get(
              `${String(escola._id)}:${String(projeto.feira)}`
            ) || new Set();
            const criteriosDoProjeto = new Set(
              (projeto.criterios || []).map(id => String(id))
                .filter(id => criteriosValidos.has(id))
            );
            const criteriosAvaliadosComNota = new Set(
              avaliacao.itens
                .filter(item => {
                  const nota = Number(item.nota);
                  return criteriosDoProjeto.has(String(item.criterio || '')) &&
                    Number.isFinite(nota) && nota >= 5 && nota <= 10;
                })
                .map(item => String(item.criterio))
            );

            if (criteriosDoProjeto.size > 0 &&
                criteriosAvaliadosComNota.size === criteriosDoProjeto.size) {
              numAvaliacoesCompletas++;
            } else if (criteriosDoProjeto.size === 0 &&
                       avaliacao.itens.some(item => Number.isFinite(Number(item.nota)) &&
                         Number(item.nota) >= 5 && Number(item.nota) <= 10)) {
              numAvaliacoesCompletas++;
            }
          }

          return {
            nome: avaliador.nome,
            email: avaliador.email,
            status: avaliador.ativo ? 'Ativo' : 'Inativo',
            totalAtribuidos: projetosIds.length,
            totalAvaliados: numAvaliacoesCompletas
          };
        });

        return { escolaNome: escola.nome, avaliadores: avaliadoresFormatados };
      });
      dataForTab.resumoAvaliadoresPorEscola = resumoAvaliadores;
    } else if (activeTab === 'feedback') {
      const { categoria, periodo, dataInicio, dataFim } = req.query;
      let filtro = {};

      if (categoria && categoria !== 'todos') {
        filtro.categoria = categoria;
      }

      if (periodo && periodo !== 'personalizado') {
        const dias = parseInt(periodo);
        const dataLimite = new Date();
        dataLimite.setDate(dataLimite.getDate() - dias);
        filtro.criadoEm = { $gte: dataLimite };
      }

      if (periodo === 'personalizado' && dataInicio && dataFim) {
        filtro.criadoEm = {
          $gte: new Date(dataInicio),
          $lte: new Date(dataFim + 'T23:59:59')
        };
      }

      const feedbacks = await Feedback.find(filtro).sort({ criadoEm: -1 }).lean();
      dataForTab.feedbacks = feedbacks;
    } else if (activeTab === 'relatorio-projetos') {
      // Carrega projetos, avaliações e critérios em lote para todas as escolas.
      const escolaIds = escolasCadastradas.map(escola => escola._id);
      const projetos = escolaIds.length
        ? await Projeto.find({ escolaId: { $in: escolaIds } }).populate('categoria').lean()
        : [];
      const projetoIds = projetos.map(proj => proj._id);
      const criterioIds = [...new Set(projetos.flatMap(proj => (proj.criterios || []).map(id => String(id))))];
      const feiraIds = [...new Set(projetos.map(proj => proj.feira ? String(proj.feira) : null).filter(Boolean))];
      const [avaliacoes, criterios] = projetoIds.length
        ? await Promise.all([
            Avaliacao.find({
              projeto: { $in: projetoIds },
              escolaId: { $in: escolaIds },
              feira: { $in: feiraIds },
              status: { $ne: 'anulada' }
            }).lean(),
            Criterio.find({
              _id: { $in: criterioIds },
              escolaId: { $in: escolaIds },
              feira: { $in: feiraIds }
            }).lean()
          ])
        : [[], []];

      const avaliacoesPorProjeto = new Map();
      for (const avaliacao of avaliacoes) {
        const key = String(avaliacao.projeto);
        if (!avaliacoesPorProjeto.has(key)) avaliacoesPorProjeto.set(key, []);
        avaliacoesPorProjeto.get(key).push(avaliacao);
      }
      const criteriosPorId = new Map(criterios.map(criterio => [String(criterio._id), criterio]));
      const projetosPorEscolaMap = new Map();
      for (const projeto of projetos) {
        const key = String(projeto.escolaId);
        if (!projetosPorEscolaMap.has(key)) projetosPorEscolaMap.set(key, []);
        projetosPorEscolaMap.get(key).push(projeto);
      }

      const projetosPorEscola = escolasCadastradas.map(escola => {
        const projetosDaEscola = projetosPorEscolaMap.get(String(escola._id)) || [];
        const categoriasMap = {};

        for (const proj of projetosDaEscola) {
          const categoriaNome = proj.categoria?.nome || 'Sem Categoria';
          if (!categoriasMap[categoriaNome]) categoriasMap[categoriaNome] = [];

          const avaliacoesDoProjeto = avaliacoesPorProjeto.get(String(proj._id)) || [];
          const criteriosOficiaisProjeto = (proj.criterios || [])
            .map(id => criteriosPorId.get(String(id)))
            .filter(Boolean);
          const mediasCriterios = {};
          const nomesCriterios = {};
          let totalPontuacao = 0;
          let totalPesos = 0;

          for (const criterio of criteriosOficiaisProjeto) {
            const criterioId = String(criterio._id);
            mediasCriterios[criterioId] = 'N/A';
            nomesCriterios[criterioId] = criterio.nome;
            const notas = [];
            for (const avaliacao of avaliacoesDoProjeto) {
              for (const item of (avaliacao.itens || [])) {
                const nota = Number(item.nota);
                if (String(item.criterio) === criterioId && item.nota != null &&
                    item.nota !== '' && Number.isFinite(nota) && nota >= 5 && nota <= 10) {
                  notas.push(nota);
                }
              }
            }
            const peso = Number(criterio.peso);
            if (notas.length > 0 && Number.isFinite(peso) && peso > 0) {
              const mediaCriterio = notas.reduce((a, b) => a + b, 0) / notas.length;
              mediasCriterios[criterioId] = mediaCriterio.toFixed(2);
              totalPontuacao += mediaCriterio * peso;
              totalPesos += peso;
            }
          }

          const mediaGeral = totalPesos > 0 ? (totalPontuacao / totalPesos).toFixed(2) : 'N/A';
          categoriasMap[categoriaNome].push({
            titulo: proj.titulo,
            turma: proj.turma,
            premiado: proj.premiado ? 'Sim' : 'Não',
            numAvaliacoes: avaliacoesDoProjeto.length,
            mediasCriterios,
            nomesCriterios,
            mediaGeral
          });
        }
        return { escolaNome: escola.nome, categorias: categoriasMap };
      });
      dataForTab.projetosPorEscola = projetosPorEscola;
    }

    const mensagens = activeTab === 'mensagens'
      ? await Mensagem.find({}).sort({ data: -1 }).lean()
      : [];

    res.render('superadmin/dashboard', {
      titulo: 'Painel Super Admin',
      layout: false,
      activeTab: activeTab,
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg'),
      escolasCadastradas,
      ...dataForTab,
      projetosPorEscola: dataForTab.projetosPorEscola,
      mensagens: mensagens || [],
      feedbacks: dataForTab.feedbacks || [],
      query: req.query,
      periodoSelecionado: req.query.periodo || '',
      categoriaSelecionada: req.query.categoria || 'todos',
      dataInicioSelecionado: req.query.dataInicio || '',
      dataFimSelecionado: req.query.dataFim || ''
    });
  } catch (err) {
    console.error('Erro ao carregar dashboard do Super Admin:', err);
    if (!res.headersSent) {
      req.flash('error_msg', 'Erro ao carregar o painel. Tente novamente.');
      res.redirect('/superadmin/login');
    }
  }
});

router.get('/escolas/nova', verificarSuperAdmin, (req, res) => {
  res.render('superadmin/nova-escola', {
    titulo: 'Nova Escola',
    layout: 'layouts/public',
    escola: {},
    errors: [],
    error_msg: req.flash('error_msg'),
    success_msg: req.flash('success_msg')
  });
});

router.post('/escolas/nova', verificarSuperAdmin, async (req, res) => {
  const { nome, emailAdmin, senhaAdmin } = req.body;
  let errors = [];

  if (typeof nome !== 'string' || nome.trim() === '') {
    errors.push({ text: 'Nome da escola inválido.' });
  }
  if (typeof emailAdmin !== 'string' || emailAdmin.trim() === '') {
    errors.push({ text: 'E-mail do administrador da escola inválido.' });
  } else {
    const emailNormalizado = emailAdmin.trim().toLowerCase();
    const existingAdmin = await Admin.findOne({ email: emailNormalizado });
    if (existingAdmin) {
      errors.push({ text: 'Já existe um administrador com este e-mail.' });
    }
  }
  if (typeof senhaAdmin !== 'string' || senhaAdmin.length < 6) {
    errors.push({ text: 'A senha do administrador da escola deve ter pelo menos 6 caracteres.' });
  }

  if (errors.length > 0) {
    req.flash('error_msg', errors.map(e => e.text).join(', '));
    return res.render('superadmin/nova-escola', {
      titulo: 'Nova Escola',
      layout: 'layouts/public',
      escola: { nome, emailAdmin },
      errors: errors,
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  }

  let escolaCriadaId = null;
  let adminCriadoId = null;

  try {
    const novaEscola = new Escola({
      nome: nome.trim(),
      ativa: true,
      criadaEm: Date.now()
    });
    escolaCriadaId = novaEscola._id;
    await novaEscola.save();

    const hashedPasswordAdmin = await hashPassword(senhaAdmin);

    const novoAdmin = new Admin({
      nome: `Admin ${nome.trim()}`,
      email: emailAdmin.trim().toLowerCase(),
      senha: hashedPasswordAdmin,
      escolaId: novaEscola._id,
      cargo: 'Administrador Principal',
      telefone: ''
    });
    adminCriadoId = novoAdmin._id;
    await novoAdmin.save();

    req.flash('success_msg', 'Escola e administrador inicial criados com sucesso!');
    res.redirect('/superadmin/dashboard?tab=gerenciar-escolas');
  } catch (err) {
    console.error('Erro ao adicionar nova escola:', err);
    try {
      if (adminCriadoId) await Admin.deleteOne({ _id: adminCriadoId });
      if (escolaCriadaId) await Escola.deleteOne({ _id: escolaCriadaId });
    } catch (rollbackErr) {
      console.error('Falha ao reverter criação parcial da escola:', rollbackErr);
    }
    if (!res.headersSent) {
      if (err.code === 11000 && err.keyPattern && err.keyPattern.nome) {
        req.flash(
          'error_msg',
          `Erro: Já existe uma escola com o nome "${err.keyValue.nome}". Por favor, use um nome diferente.`
        );
      } else {
        req.flash('error_msg', 'Erro interno ao adicionar escola. Tente novamente. Detalhes: ' + err.message);
      }
      res.redirect('/superadmin/escolas/nova');
    }
  }
});

router.get('/escolas/:id/editar', verificarSuperAdmin, async (req, res) => {
  try {
    const escola = await Escola.findById(req.params.id).lean();
    if (!escola) {
      req.flash('error_msg', 'Escola não encontrada.');
      return res.redirect('/superadmin/dashboard');
    }

    const admin = await Admin.findOne({ escolaId: escola._id }).lean();
    if (!admin) {
      req.flash(
        'error_msg',
        'Administrador principal não encontrado para esta escola. Você pode criar um ao salvar as edições.'
      );
    }

    res.render('superadmin/editar-escola', {
      titulo: 'Editar Escola',
      escola: escola,
      admin: admin || {},
      layout: 'layouts/public',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  } catch (err) {
    console.error('Erro ao carregar escola para edição:', err);
    if (!res.headersSent) {
      req.flash('error_msg', 'Erro ao carregar escola para edição. Detalhes: ' + err.message);
      res.redirect('/superadmin/dashboard');
    }
  }
});

router.post('/escolas/:id/editar', verificarSuperAdmin, async (req, res) => {
  const {
    nome,
    cnpj,
    endereco,
    telefone,
    email,
    descricao,
    diretor,
    responsavel,
    adminNome,
    adminEmail,
    adminCargo,
    adminTelefone,
    novaSenhaAdmin,
    confirmarSenhaAdmin
  } = req.body;

  let errors = [];

  if (!nome || nome.trim() === '') {
    errors.push('Nome da escola não pode ser vazio.');
  }

  if (!adminNome || adminNome.trim() === '') {
    errors.push('Nome do administrador não pode ser vazio.');
  }
  if (!adminEmail || adminEmail.trim() === '') {
    errors.push('E-mail do administrador não pode ser vazio.');
  } else {
    const existingAdmin = await Admin.findOne({
      email: adminEmail.trim(),
      escolaId: { $ne: req.params.id }
    });
    if (existingAdmin) {
      errors.push('Já existe um administrador com este e-mail.');
    }
  }

  if (novaSenhaAdmin) {
    if (novaSenhaAdmin.length < 6) {
      errors.push('A nova senha do admin deve ter pelo menos 6 caracteres.');
    }
    if (novaSenhaAdmin !== confirmarSenhaAdmin) {
      errors.push('A nova senha e a confirmação de senha do admin não coincidem.');
    }
  }

  if (errors.length > 0) {
    req.flash('error_msg', errors.join(', '));
    const escola = await Escola.findById(req.params.id).lean();
    const admin = await Admin.findOne({ escolaId: req.params.id }).lean();
    return res.render('superadmin/editar-escola', {
      titulo: 'Editar Escola',
      escola: escola,
      admin: admin || {},
      layout: 'layouts/public',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  }

  try {
    // Não grave null no CNPJ: índices únicos podem tratar null como um valor
    // duplicável. Quando o campo estiver vazio, remova-o do documento.
    const dadosAtualizacao = {
      nome: nome.trim(),
      endereco: endereco || null,
      telefone: telefone || null,
      email: email || null,
      descricao: descricao || null,
      diretor: diretor || null,
      responsavel: responsavel || null
    };
    const cnpjNormalizado = typeof cnpj === 'string' ? cnpj.trim() : '';

    if (cnpjNormalizado) {
      dadosAtualizacao.cnpj = cnpjNormalizado;
    } else {
      dadosAtualizacao.$unset = { cnpj: 1 };
    }

    const updatedEscola = await Escola.findByIdAndUpdate(
      req.params.id,
      dadosAtualizacao,
      { new: true, runValidators: true }
    );

    if (!updatedEscola) {
      req.flash('error_msg', 'Escola não encontrada ou erro na atualização.');
      return res.redirect('/superadmin/dashboard');
    }

    let adminEscola = await Admin.findOne({ escolaId: req.params.id });

    if (!adminEscola) {
      const senhaTemporaria = novaSenhaAdmin ? null : generateTemporaryPassword();
      const hashedPassword = await hashPassword(novaSenhaAdmin || senhaTemporaria);

      adminEscola = new Admin({
        nome: adminNome.trim(),
        email: adminEmail.trim(),
        senha: hashedPassword,
        escolaId: req.params.id,
        cargo: adminCargo || null,
        telefone: adminTelefone || null
      });
      await adminEscola.save();

      if (!novaSenhaAdmin) {
        const appUrl = process.env.APP_URL || 'http://localhost:3000';
        const emailEnviado = await sendAdminTemporaryPasswordEmail(adminEscola, senhaTemporaria, appUrl);

        if (emailEnviado) {
          req.flash('success_msg', `Escola atualizada e novo administrador principal (${adminEmail.trim()}) criado. A senha provisória foi enviada ao e-mail cadastrado.`);
        } else {
          req.flash('error_msg', `O administrador (${adminEmail.trim()}) foi criado, mas não foi possível enviar a senha provisória. Verifique as configurações de e-mail e redefina a senha antes de liberar o acesso.`);
        }
      } else {
        req.flash('success_msg', `Escola atualizada e novo administrador principal (${adminEmail.trim()}) criado com sucesso!`);
      }
    } else {
      adminEscola.nome = adminNome.trim();
      adminEscola.email = adminEmail.trim();
      adminEscola.cargo = adminCargo || null;
      adminEscola.telefone = adminTelefone || null;

      if (novaSenhaAdmin) {
        adminEscola.senha = await hashPassword(novaSenhaAdmin);
      }
      await adminEscola.save();

      if (novaSenhaAdmin) {
        await mongoose.connection.collection('sessions').deleteMany({
          'session.adminEscola.id': adminEscola._id.toString()
        });
      }
      req.flash(
        'success_msg',
        novaSenhaAdmin
          ? 'Escola e administrador atualizados. As sessões anteriores do administrador foram encerradas.'
          : 'Escola e administrador atualizados com sucesso!'
      );
    }

    res.redirect('/superadmin/dashboard?tab=gerenciar-escolas');
  } catch (err) {
    console.error('Erro ao atualizar escola ou admin:', err);
    if (!res.headersSent) {
      let errorMessages = [];
      if (err.name === 'ValidationError') {
        for (let field in err.errors) {
          errorMessages.push(err.errors[field].message);
        }
      } else if (err.code === 11000) {
        const fieldName = Object.keys(err.keyPattern)[0];
        const fieldValue = err.keyValue[fieldName];
        errorMessages.push(`O valor "${fieldValue}" para o campo "${fieldName}" já existe. Por favor, insira um valor único.`);
      } else {
        errorMessages.push('Erro interno ao atualizar escola. Verifique os dados. Detalhes: ' + err.message);
      }
      req.flash('error_msg', errorMessages.join(', '));
      res.redirect(`/superadmin/escolas/${req.params.id}/editar`);
    }
  }
});

async function alterarStatusEscola(req, res, ativa) {
  const retorno = '/superadmin/dashboard?tab=gerenciar-escolas';
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    req.flash('error_msg', 'Escola não encontrada.');
    return res.redirect(retorno);
  }

  try {
    const escola = await Escola.findByIdAndUpdate(
      req.params.id,
      { ativa },
      { new: true, runValidators: true }
    );
    if (!escola) {
      req.flash('error_msg', 'Escola não encontrada.');
      return res.redirect(retorno);
    }
    req.flash(
      'success_msg',
      ativa
        ? `Escola "${escola.nome}" ativada com sucesso!`
        : `Escola "${escola.nome}" inativada com sucesso!`
    );
  } catch (err) {
    console.error('Erro ao alterar status da escola:', err);
    req.flash('error_msg', 'Não foi possível alterar o status da escola. Tente novamente.');
  }
  return res.redirect(retorno);
}

// Alterações de estado não devem ser disparadas por links GET.
router.post('/escolas/:id/inativar', verificarSuperAdmin, (req, res) =>
  alterarStatusEscola(req, res, false)
);
router.post('/escolas/:id/ativar', verificarSuperAdmin, (req, res) =>
  alterarStatusEscola(req, res, true)
);

router.post('/escolas/:escolaId/reset-admin-password', verificarSuperAdmin, async (req, res) => {
  const { escolaId } = req.params;

  if (!escolaId || !mongoose.Types.ObjectId.isValid(escolaId)) {
    req.flash('error_msg', 'ID da escola inválido para redefinição de senha do admin.');
    return res.redirect('/superadmin/dashboard?tab=gerenciar-escolas');
  }

  try {
    const escola = await Escola.findById(escolaId);
    if (!escola) {
      req.flash('error_msg', 'Escola não encontrada.');
      return res.redirect('/superadmin/dashboard?tab=gerenciar-escolas');
    }

    const adminEscola = await Admin.findOne({ escolaId: escolaId });
    if (!adminEscola) {
      req.flash('error_msg', 'Nenhum administrador encontrado para esta escola.');
      return res.redirect('/superadmin/dashboard?tab=gerenciar-escolas');
    }

    const novaSenhaProvisoria = generateTemporaryPassword();
    const senhaHasheada = await hashPassword(novaSenhaProvisoria);

    adminEscola.senha = senhaHasheada;
    await adminEscola.save();

    // A redefinição administrativa invalida sessões antigas desse administrador.
    await mongoose.connection.collection('sessions').deleteMany({
      'session.adminEscola.id': adminEscola._id.toString()
    });

    const appUrl = process.env.APP_URL || 'http://localhost:3000';
    const emailSent = await sendAdminTemporaryPasswordEmail(adminEscola, novaSenhaProvisoria, appUrl);

    let successMessage = `Senha do administrador da escola "${escola.nome}" redefinida. A senha provisória foi enviada por e-mail quando possível.`;
    if (!emailSent) {
      successMessage += ' Não foi possível enviar o e-mail de notificação. Verifique as configurações de e-mail antes de orientar o acesso.';
    }

    req.flash('success_msg', successMessage);
    res.redirect('/superadmin/dashboard?tab=gerenciar-escolas');
  } catch (err) {
    console.error('Erro ao redefinir senha do admin da escola:', err);
    if (!res.headersSent) {
      req.flash('error_msg', 'Erro ao redefinir senha do admin da escola. Detalhes: ' + err.message);
      res.redirect('/superadmin/dashboard?tab=gerenciar-escolas');
    }
  }
});

// ========================================================================
// ROTAS PARA GERENCIAR SOLICITAÇÕES DE ACESSO
// ========================================================================

router.get('/solicitacoes', verificarSuperAdmin, async (req, res) => {
  try {
    const solicitacoes = await SolicitacaoAcesso.find({ status: 'Pendente' })
      .sort({ dataSolicitacao: 'asc' })
      .lean();

    res.render('superadmin/solicitacoes', {
      titulo: 'Gerenciar Solicitações de Acesso',
      layout: 'layouts/public',
      solicitacoes: solicitacoes,
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  } catch (err) {
    console.error('Erro ao buscar solicitações de acesso:', err);
    if (!res.headersSent) {
      req.flash('error_msg', 'Erro ao carregar as solicitações de acesso. Detalhes: ' + err.message);
      res.redirect('/superadmin/dashboard?tab=solicitacoes');
    }
  }
});

router.get('/solicitacoes/:id/editar', verificarSuperAdmin, async (req, res) => {
  try {
    const solicitacao = await SolicitacaoAcesso.findById(req.params.id).lean();
    if (!solicitacao) {
      req.flash('error_msg', 'Solicitação de acesso não encontrada.');
      return res.redirect('/superadmin/solicitacoes');
    }

    res.render('superadmin/editar_solicitacao', {
      solicitacao,
      titulo: 'Detalhes da Solicitação',
      layout: 'layouts/public',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  } catch (err) {
    console.error('Erro ao buscar solicitação para edição:', err);
    if (!res.headersSent) {
      req.flash('error_msg', 'Erro ao carregar detalhes da solicitação. Detalhes: ' + err.message);
      res.redirect('/superadmin/solicitacoes');
    }
  }
});

router.post('/solicitacoes/:id/atualizar', verificarSuperAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      req.flash('error_msg', 'ID da solicitação inválido.');
      return res.redirect('/superadmin/solicitacoes');
    }

    const {
      nomeEscola,
      cnpj,
      endereco,
      telefoneEscola,
      nomeResponsavel,
      cargoResponsavel,
      emailContato,
      telefoneContato
    } = req.body;

    const solicitacaoAtualizada = await SolicitacaoAcesso.findOneAndUpdate(
      { _id: req.params.id, status: 'Pendente' },
      {
        nomeEscola,
        cnpj,
        endereco,
        telefoneEscola,
        nomeResponsavel,
        cargoResponsavel,
        emailContato: typeof emailContato === 'string' ? emailContato.trim().toLowerCase() : emailContato,
        telefoneContato
      },
      { new: true, runValidators: true }
    );

    if (!solicitacaoAtualizada) {
      const existe = await SolicitacaoAcesso.exists({ _id: req.params.id });
      req.flash(
        'error_msg',
        existe ? 'Solicitações processadas não podem ser alteradas.' : 'Solicitação não encontrada.'
      );
      return res.redirect('/superadmin/solicitacoes');
    }

    req.flash('success_msg', 'Dados da solicitação atualizados com sucesso!');
    return res.redirect('/superadmin/solicitacoes/' + req.params.id + '/editar');
  } catch (err) {
    console.error('Erro ao atualizar solicitação:', err);
    if (!res.headersSent) {
      if (err.name === 'ValidationError') {
        const errors = Object.values(err.errors).map(el => el.message);
        req.flash('error_msg', errors.join(', '));
      } else if (err.code === 11000) {
        req.flash('error_msg', 'Erro: Dados duplicados (e-mail ou CNPJ) já cadastrados. Por favor, verifique.');
      } else {
        req.flash('error_msg', 'Erro ao atualizar a solicitação. Tente novamente.');
      }
      return res.redirect('/superadmin/solicitacoes/' + req.params.id + '/editar');
    }
  }
});

router.post('/solicitacoes/:id/aprovar', verificarSuperAdmin, async (req, res) => {
  let solicitacaoReservada = null;
  let escolaCriadaId = null;
  let adminCriadoId = null;

  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      req.flash('error_msg', 'ID da solicitação inválido.');
      return res.redirect('/superadmin/solicitacoes');
    }

    // Reserva a solicitação em uma única operação. Uma segunda requisição
    // concorrente (ou uma rejeição simultânea) não poderá processá-la também.
    solicitacaoReservada = await SolicitacaoAcesso.findOneAndUpdate(
      { _id: req.params.id, status: 'Pendente' },
      {
        $set: {
          status: 'Aprovada',
          dataProcessamento: new Date(),
          processadoPor: req.session.superAdminId
        }
      },
      { new: true, runValidators: true }
    );

    if (!solicitacaoReservada) {
      const existe = await SolicitacaoAcesso.exists({ _id: req.params.id });
      req.flash(
        'error_msg',
        existe ? 'Esta solicitação já foi processada.' : 'Solicitação não encontrada.'
      );
      return res.redirect('/superadmin/solicitacoes');
    }

    const novaEscola = new Escola({
      nome: solicitacaoReservada.nomeEscola,
      cnpj: solicitacaoReservada.cnpj,
      endereco: solicitacaoReservada.endereco,
      telefone: solicitacaoReservada.telefoneEscola
    });
    escolaCriadaId = novaEscola._id;
    await novaEscola.save();

    const senhaProvisoria = generateTemporaryPassword();
    const senhaHasheada = await hashPassword(senhaProvisoria);

    const novoAdmin = new Admin({
      nome: solicitacaoReservada.nomeResponsavel,
      email: solicitacaoReservada.emailContato,
      senha: senhaHasheada,
      escolaId: novaEscola._id,
      cargo: solicitacaoReservada.cargoResponsavel,
      telefone: solicitacaoReservada.telefoneContato
    });
    adminCriadoId = novoAdmin._id;
    await novoAdmin.save();

    console.log(`Solicitação aprovada para ${solicitacaoReservada.emailContato}.`);

    const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');
    const escaparHtmlEmail = valor => String(valor ?? '').replace(/[&<>"']/g, caractere => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[caractere]);

    try {
      if (!appUrl) throw new Error('APP_URL não está configurada.');
      await sendEmail({
        to: solicitacaoReservada.emailContato,
        subject: 'Sua Solicitação de Acesso ao AvaliaFeiras foi Aprovada!',
        html: `
            <p>Olá, ${escaparHtmlEmail(solicitacaoReservada.nomeResponsavel)},</p>
            <p>Sua solicitação de acesso para a escola <strong>${escaparHtmlEmail(solicitacaoReservada.nomeEscola)}</strong> no sistema AvaliaFeiras foi aprovada!</p>
            <p>Você pode acessar sua conta de administrador usando as seguintes credenciais:</p>
            <p><strong>E-mail:</strong> ${escaparHtmlEmail(solicitacaoReservada.emailContato)}</p>
            <p><strong>Senha Provisória:</strong> ${escaparHtmlEmail(senhaProvisoria)}</p>
            <p>Recomendamos que você altere a senha imediatamente após o primeiro login.</p>
            <p>Clique aqui para fazer login: <a href="${escaparHtmlEmail(appUrl)}/admin/login">Acessar o AvaliaFeiras</a></p>
            <p>Atenciosamente,<br>Equipe AvaliaFeiras</p>
            <hr>
            <p style="font-size: 10px; color: #777;">Este é um e-mail automático, por favor, não responda.</p>
        `
      });
      req.flash(
        'success_msg',
        `Solicitação aprovada! A escola (${novaEscola.nome}) e o administrador foram criados. A senha provisória foi enviada por e-mail.`
      );
    } catch (errEmail) {
      console.error('Erro ao enviar e-mail de aprovação:', errEmail);
      req.flash(
        'error_msg',
        `A escola (${novaEscola.nome}) e o administrador foram criados, mas o e-mail não foi enviado. Verifique as configurações de e-mail antes de liberar o acesso.`
      );
    }

    return res.redirect('/superadmin/solicitacoes');
  } catch (err) {
    console.error('Erro ao aprovar solicitação:', err);

    // Compensa falhas parciais: não deixa escola/admin órfãos e libera
    // novamente a solicitação somente se esta requisição a reservou.
    const tarefasReversao = [];
    if (adminCriadoId) tarefasReversao.push(Admin.deleteOne({ _id: adminCriadoId }));
    if (escolaCriadaId) tarefasReversao.push(Escola.deleteOne({ _id: escolaCriadaId }));

    const resultadosReversao = await Promise.allSettled(tarefasReversao);
    resultadosReversao.forEach(resultado => {
      if (resultado.status === 'rejected') {
        console.error('Falha ao remover registro criado durante aprovação:', resultado.reason);
      }
    });

    if (solicitacaoReservada) {
      try {
        await SolicitacaoAcesso.updateOne(
          {
            _id: solicitacaoReservada._id,
            status: 'Aprovada',
            processadoPor: req.session.superAdminId
          },
          {
            $set: { status: 'Pendente' },
            $unset: { dataProcessamento: 1, processadoPor: 1 }
          }
        );
      } catch (rollbackErr) {
        console.error('Falha ao liberar novamente a solicitação após erro:', rollbackErr);
      }
    }

    if (!res.headersSent) {
      if (err.code === 11000) {
        let errorMessage = 'Erro: E-mail ou CNPJ já cadastrado para outra escola/administrador.';
        if (err.keyPattern && err.keyPattern.nome) {
          errorMessage = `Erro: Já existe uma escola com o nome "${err.keyValue.nome}". Por favor, use um nome diferente para a escola na solicitação.`;
        }
        req.flash('error_msg', errorMessage);
      } else if (err.name === 'ValidationError') {
        const errors = Object.values(err.errors).map(el => el.message);
        req.flash('error_msg', 'Erro de validação: ' + errors.join(', '));
      } else {
        req.flash('error_msg', 'Erro ao aprovar solicitação. A operação foi revertida quando possível. Tente novamente.');
      }
      return res.redirect('/superadmin/solicitacoes');
    }
  }
});

router.post('/solicitacoes/:id/rejeitar', verificarSuperAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      req.flash('error_msg', 'ID da solicitação inválido.');
      return res.redirect('/superadmin/solicitacoes');
    }

    // A atualização condicional impede rejeição concorrente com uma aprovação.
    const solicitacao = await SolicitacaoAcesso.findOneAndUpdate(
      { _id: req.params.id, status: 'Pendente' },
      {
        $set: {
          status: 'Rejeitada',
          dataProcessamento: new Date(),
          processadoPor: req.session.superAdminId
        }
      },
      { new: true, runValidators: true }
    );

    if (!solicitacao) {
      const existe = await SolicitacaoAcesso.exists({ _id: req.params.id });
      req.flash(
        'error_msg',
        existe ? 'Esta solicitação já foi processada.' : 'Solicitação não encontrada.'
      );
      return res.redirect('/superadmin/solicitacoes');
    }

    const escaparHtmlEmail = valor => String(valor ?? '').replace(/[&<>"']/g, caractere => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[caractere]);

    try {
      await sendEmail({
        to: solicitacao.emailContato,
        subject: 'Sua Solicitação de Acesso ao AvaliaFeiras foi Rejeitada',
        html: `
            <p>Olá, ${escaparHtmlEmail(solicitacao.nomeResponsavel)},</p>
            <p>Informamos que sua solicitação de cadastro para a escola <strong>${escaparHtmlEmail(solicitacao.nomeEscola)}</strong> no sistema AvaliaFeiras foi revisada e, infelizmente, não pôde ser aprovada neste momento.</p>
            <p>Se tiver alguma dúvida ou desejar mais informações, por favor, entre em contato conosco.</p>
            <p>Atenciosamente,<br>Equipe AvaliaFeiras</p>
            <hr>
            <p style="font-size: 10px; color: #777;">Este é um e-mail automático, por favor, não responda.</p>
        `
      });
      console.log(`E-mail de rejeição enviado para ${solicitacao.emailContato}`);
    } catch (errEmail) {
      console.error('Erro ao enviar e-mail de rejeição:', errEmail);
    }

    req.flash('success_msg', `Solicitação de "${solicitacao.nomeEscola}" rejeitada com sucesso.`);
    return res.redirect('/superadmin/solicitacoes');
  } catch (err) {
    console.error('Erro ao rejeitar solicitação:', err);
    if (!res.headersSent) {
      req.flash('error_msg', 'Erro ao rejeitar a solicitação. Tente novamente.');
      return res.redirect('/superadmin/solicitacoes');
    }
  }
});

module.exports = router;
