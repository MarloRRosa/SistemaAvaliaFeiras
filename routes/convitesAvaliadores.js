const express = require('express');
const { validarTokenCsrf } = require('../utils/csrf');
const router = express.Router();
const crypto = require('crypto');

const Feira = require('../models/Feira');
const Avaliador = require('../models/Avaliador');
const ConviteAvaliador = require('../models/ConviteAvaliador');
const { sendEmail } = require('../utils/emailSender');

function verificarAdminEscola(req, res, next) {
  if (req.session?.adminEscola?.role === 'admin' && req.session.adminEscola.escolaId) {
    return next();
  }
  req.flash('error_msg', 'Acesso não autorizado.');
  return res.redirect('/admin/login');
}

function escaparHtml(valor = '') {
  return String(valor).replace(/[&<>"']/g, caractere => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[caractere]);
}

// Tela de seleção de avaliadores de edições anteriores.
router.get('/avaliadores/convites', verificarAdminEscola, async (req, res) => {
  try {
    const escolaId = req.session.adminEscola.escolaId;
    const feiraDestino = await Feira.findOne({ escolaId, status: 'ativa' }).lean();
    if (!feiraDestino) {
      req.flash('error_msg', 'Não há uma feira ativa para receber os convites.');
      return res.redirect('/admin/dashboard?tab=avaliadores');
    }

    const feirasAnteriores = await Feira.find({
      escolaId,
      _id: { $ne: feiraDestino._id }
    }).sort({ criadaEm: -1, inicioFeira: -1 }).lean();

    // Atualiza convites pendentes vencidos para que possam ser identificados e reenviados.
    await ConviteAvaliador.updateMany(
      {
        escolaId,
        feiraDestino: feiraDestino._id,
        status: 'pendente',
        expiraEm: { $lte: new Date() }
      },
      { $set: { status: 'expirado' } }
    );

    const feiraOrigemId = req.query.feiraOrigemId;
    let avaliadores = [];
    let feiraOrigemSelecionada = null;

    if (feiraOrigemId && /^[a-f\d]{24}$/i.test(feiraOrigemId)) {
      feiraOrigemSelecionada = feirasAnteriores.find(f => String(f._id) === feiraOrigemId);
      if (feiraOrigemSelecionada) {
        avaliadores = await Avaliador.find({
          escolaId,
          feira: feiraOrigemSelecionada._id
        }).select('nome email ativo').sort({ nome: 1 }).lean();

        // Relaciona cada avaliador da edição anterior ao convite enviado para a edição atual.
        const convitesAnteriores = await ConviteAvaliador.find({
          escolaId,
          feiraDestino: feiraDestino._id,
          avaliadorOrigem: { $in: avaliadores.map(a => a._id) }
        }).select('avaliadorOrigem status').lean();

        const statusPorAvaliador = new Map(
          convitesAnteriores.map(convite => [String(convite.avaliadorOrigem), convite.status])
        );

        const emails = avaliadores.map(a => a.email);
        const jaCadastradosDestino = await Avaliador.find({
          escolaId,
          feira: feiraDestino._id,
          email: { $in: emails }
        }).select('email').lean();
        const emailsCadastrados = new Set(jaCadastradosDestino.map(a => a.email));

        avaliadores = avaliadores.map(avaliador => ({
          ...avaliador,
          statusConvite: emailsCadastrados.has(avaliador.email)
            ? 'cadastrado'
            : statusPorAvaliador.get(String(avaliador._id)) || null
        }));
      }
    }

    const convites = await ConviteAvaliador.find({
      escolaId,
      feiraDestino: feiraDestino._id
    }).sort({ criadoEm: -1 }).lean();

    return res.render('admin/convites-avaliadores', {
      layout: false,
      titulo: 'Convidar avaliadores',
      feiraDestino,
      feirasAnteriores,
      feiraOrigemSelecionada,
      avaliadores,
      convites,
      success_msg: req.flash('success_msg'),
      error_msg: req.flash('error_msg'),
      embed: req.query.embed === '1'
    });
  } catch (err) {
    console.error('Erro ao carregar convites de avaliadores:', err);
    req.flash('error_msg', 'Não foi possível carregar os avaliadores das edições anteriores.');
    return res.redirect('/admin/dashboard?tab=avaliadores');
  }
});

// Envia convites individuais; cada convite possui token aleatório, armazenado somente como hash.
router.post('/avaliadores/convites', verificarAdminEscola, validarTokenCsrf, async (req, res) => {
  const escolaId = req.session.adminEscola.escolaId;
  const feiraOrigemId = req.body.feiraOrigemId;
  const idsRecebidos = Array.isArray(req.body.avaliadores)
    ? req.body.avaliadores
    : req.body.avaliadores ? [req.body.avaliadores] : [];

  try {
    const feiraDestino = await Feira.findOne({ escolaId, status: 'ativa' });
    const feiraOrigem = await Feira.findOne({ _id: feiraOrigemId, escolaId });
    if (!feiraDestino || !feiraOrigem || String(feiraDestino._id) === String(feiraOrigem._id)) {
      req.flash('error_msg', 'Selecione uma edição anterior válida e confirme que existe uma feira ativa.');
      return res.redirect(req.query.embed === '1' ? '/admin/avaliadores/convites?embed=1' : '/admin/avaliadores/convites');
    }
    if (!idsRecebidos.length) {
      req.flash('error_msg', 'Selecione pelo menos um avaliador.');
      return res.redirect(`/admin/avaliadores/convites?feiraOrigemId=${feiraOrigem._id}${req.query.embed === '1' ? '&embed=1' : ''}`);
    }

    const idsValidos = [...new Set(idsRecebidos.filter(id => /^[a-f\d]{24}$/i.test(id)))];
    const avaliadores = await Avaliador.find({
      _id: { $in: idsValidos },
      escolaId,
      feira: feiraOrigem._id
    }).select('nome email').lean();

    if (!avaliadores.length) {
      req.flash('error_msg', 'Nenhum avaliador válido foi encontrado nessa edição.');
      return res.redirect(`/admin/avaliadores/convites?feiraOrigemId=${feiraOrigem._id}${req.query.embed === '1' ? '&embed=1' : ''}`);
    }

    const baseUrl = (process.env.APP_URL || '').replace(/\/$/, '');
    if (!baseUrl) throw new Error('APP_URL não está configurada no ambiente.');

    let enviados = 0;
    let ignorados = 0;

    for (const avaliador of avaliadores) {
      const jaCadastrado = await Avaliador.exists({
        escolaId,
        feira: feiraDestino._id,
        email: avaliador.email
      });
      const conviteExistente = await ConviteAvaliador.findOne({
        escolaId,
        feiraDestino: feiraDestino._id,
        avaliadorOrigem: avaliador._id
      }).select('+tokenHash');

      if (jaCadastrado || (conviteExistente && conviteExistente.status !== 'expirado')) {
        ignorados++;
        continue;
      }

      const token = crypto.randomBytes(32).toString('hex');
      const tokenHashAnterior = conviteExistente?.tokenHash;
      const expiraEmAnterior = conviteExistente?.expiraEm;
      const statusAnterior = conviteExistente?.status;

      const convite = conviteExistente || new ConviteAvaliador({
        escolaId,
        feiraOrigem: feiraOrigem._id,
        feiraDestino: feiraDestino._id,
        avaliadorOrigem: avaliador._id
      });
      convite.nome = avaliador.nome;
      convite.email = avaliador.email;
      convite.tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      convite.expiraEm = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
      convite.status = 'pendente';
      convite.respondidoEm = null;
      convite.avaliadorDestino = null;
      await convite.save();

      const link = `${baseUrl}/convite-avaliador/${token}`;
      try {
        await sendEmail({
          to: avaliador.email,
          subject: `Convite para avaliar: ${feiraDestino.nome}`,
          html: `
            <p>Olá, ${escaparHtml(avaliador.nome)}!</p>
            <p>Você participou como avaliador da edição <strong>${escaparHtml(feiraOrigem.nome)}</strong>.</p>
            <p>Estamos convidando você para participar da nova edição <strong>${escaparHtml(feiraDestino.nome)}</strong>.</p>
            <p>Confirme sua participação pelo link individual abaixo. Você poderá aceitar ou recusar o convite:</p>
            <p><a href="${link}">Responder ao convite</a></p>
            <p>Este link é pessoal e expira em 14 dias.</p>
          `
        });
        enviados++;
      } catch (emailErr) {
        if (conviteExistente) {
          convite.tokenHash = tokenHashAnterior;
          convite.expiraEm = expiraEmAnterior;
          convite.status = statusAnterior || 'expirado';
          await convite.save();
        } else {
          await ConviteAvaliador.deleteOne({ _id: convite._id });
        }
        console.error('Falha ao enviar convite para', avaliador.email, emailErr);
        ignorados++;
      }
    }

    req.flash('success_msg', `Convites enviados: ${enviados}. Ignorados ou não enviados: ${ignorados}.`);
    return res.redirect(`/admin/avaliadores/convites?feiraOrigemId=${feiraOrigem._id}${req.query.embed === '1' ? '&embed=1' : ''}`);
  } catch (err) {
    console.error('Erro ao enviar convites de avaliadores:', err);
    req.flash('error_msg', 'Ocorreu um erro ao enviar os convites. Verifique as configurações de e-mail.');
    return res.redirect(req.query.embed === '1' ? '/admin/avaliadores/convites?embed=1' : '/admin/avaliadores/convites');
  }
});

module.exports = router;
