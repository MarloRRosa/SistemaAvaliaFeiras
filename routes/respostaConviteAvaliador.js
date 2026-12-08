const express = require('express');
const { validarTokenCsrf } = require('../utils/csrf');
const crypto = require('crypto');
const QRCode = require('qrcode');
const router = express.Router();

const ConviteAvaliador = require('../models/ConviteAvaliador');
const Avaliador = require('../models/Avaliador');
const Feira = require('../models/Feira');
const Escola = require('../models/Escola');
const { sendEmail } = require('../utils/emailSender');
const {
  generatePin,
  hashPin,
  generateAccessToken,
  hashAccessToken
} = require('../utils/avaliadorCredentials');

function escaparHtml(valor = '') {
  return String(valor).replace(/[&<>"']/g, caractere => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[caractere]);
}

function hashConvite(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function gerarPinUnico() {
  for (let tentativa = 0; tentativa < 20; tentativa++) {
    const pin = generatePin(6);
    const existe = await Avaliador.exists({ pinHash: hashPin(pin) });
    if (!existe) return pin;
  }
  throw new Error('Não foi possível gerar um PIN único.');
}

async function carregarConvite(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) return null;
  const convite = await ConviteAvaliador.findOne({ tokenHash: hashConvite(token) })
    .select('+tokenHash');
  if (!convite) return null;
  if (convite.status === 'pendente' && convite.expiraEm <= new Date()) {
    convite.status = 'expirado';
    await convite.save();
  }
  return convite;
}

router.get('/convite-avaliador/:token', async (req, res) => {
  try {
    const convite = await carregarConvite(req.params.token);
    if (!convite) {
      return res.status(404).render('public/convite-avaliador', {
        layout: 'layouts/public', titulo: 'Convite não encontrado',
        convite: null, mensagem: 'Este convite é inválido ou não está mais disponível.',
        credenciais: null
      });
    }
    const [origem, destino, escola] = await Promise.all([
      Feira.findById(convite.feiraOrigem).lean(),
      Feira.findById(convite.feiraDestino).lean(),
      Escola.findById(convite.escolaId).lean()
    ]);
    return res.render('public/convite-avaliador', {
      layout: 'layouts/public',
      titulo: 'Convite para avaliador',
      convite,
      origem,
      destino,
      escola,
      mensagem: null,
      credenciais: null
    });
  } catch (err) {
    console.error('Erro ao abrir convite de avaliador:', err);
    return res.status(500).send('Não foi possível carregar este convite.');
  }
});

router.post('/convite-avaliador/:token', validarTokenCsrf, async (req, res) => {
  let conviteEmProcessamentoId = null;
  try {
    const convite = await carregarConvite(req.params.token);
    if (!convite) {
      return res.status(404).render('public/convite-avaliador', {
        layout: 'layouts/public', titulo: 'Convite não encontrado',
        convite: null, mensagem: 'Este convite é inválido ou não está mais disponível.',
        credenciais: null
      });
    }
    if (convite.status !== 'pendente') {
      return res.render('public/convite-avaliador', {
        layout: 'layouts/public', titulo: 'Convite respondido',
        convite, mensagem: 'Este convite já foi respondido ou expirou.',
        credenciais: null
      });
    }

    const decisao = req.body.decisao;
    if (decisao === 'recusar') {
      const conviteRecusado = await ConviteAvaliador.findOneAndUpdate(
        {
          _id: convite._id,
          status: 'pendente',
          expiraEm: { $gt: new Date() }
        },
        { $set: { status: 'recusado', respondidoEm: new Date() } },
        { new: true }
      );
      if (!conviteRecusado) {
        const estadoAtual = await ConviteAvaliador.findById(convite._id);
        return res.render('public/convite-avaliador', {
          layout: 'layouts/public', titulo: 'Convite respondido',
          convite: estadoAtual || convite,
          mensagem: 'Este convite já foi respondido ou expirou.',
          credenciais: null
        });
      }
      return res.render('public/convite-avaliador', {
        layout: 'layouts/public', titulo: 'Convite recusado',
        convite: conviteRecusado, mensagem: 'Sua resposta foi registrada. Obrigado pelo retorno.',
        credenciais: null
      });
    }

    if (decisao !== 'aceitar') {
      return res.status(400).send('Resposta inválida.');
    }

    // Reserva atomicamente o convite: apenas uma requisição pode processar o aceite.
    const conviteReservado = await ConviteAvaliador.findOneAndUpdate(
      {
        _id: convite._id,
        expiraEm: { $gt: new Date() },
        $or: [
          { status: 'pendente' },
          {
            status: 'processando',
            processandoEm: { $lte: new Date(Date.now() - 5 * 60 * 1000) }
          }
        ]
      },
      { $set: { status: 'processando', processandoEm: new Date() } },
      { new: true }
    );

    if (!conviteReservado) {
      const estadoAtual = await ConviteAvaliador.findById(convite._id);
      return res.render('public/convite-avaliador', {
        layout: 'layouts/public', titulo: 'Convite respondido',
        convite: estadoAtual || convite,
        mensagem: 'Este convite já está sendo processado, foi respondido ou expirou.',
        credenciais: null
      });
    }
    conviteEmProcessamentoId = conviteReservado._id;

    const feiraDestino = await Feira.findOne({
      _id: conviteReservado.feiraDestino,
      escolaId: conviteReservado.escolaId
    });
    if (!feiraDestino) {
      await ConviteAvaliador.updateOne(
        { _id: conviteReservado._id, status: 'processando' },
        { $set: { status: 'expirado' }, $unset: { processandoEm: 1 } }
      );
      conviteEmProcessamentoId = null;
      return res.status(410).render('public/convite-avaliador', {
        layout: 'layouts/public', titulo: 'Edição indisponível',
        convite, mensagem: 'A edição para a qual você foi convidado não está mais disponível.',
        credenciais: null
      });
    }

    let avaliador = await Avaliador.findOne({
      escolaId: conviteReservado.escolaId,
      feira: conviteReservado.feiraDestino,
      email: conviteReservado.email
    });

    let pin = null;
    let linkAcesso = null;
    if (!avaliador) {
      pin = await gerarPinUnico();
      const accessToken = generateAccessToken();
      linkAcesso = `${(process.env.APP_URL || '').replace(/\/$/, '')}/avaliador/acesso-direto/${accessToken}`;
      if (!process.env.APP_URL) throw new Error('APP_URL não está configurada no ambiente.');
      const qrcode = await QRCode.toDataURL(linkAcesso);
      avaliador = new Avaliador({
        nome: conviteReservado.nome,
        email: conviteReservado.email,
        escolaId: conviteReservado.escolaId,
        feira: conviteReservado.feiraDestino,
        pinHash: hashPin(pin),
        accessTokenHash: hashAccessToken(accessToken),
        projetosAtribuidos: [],
        qrcode,
        ativo: true,
        criadoVia: 'manual'
      });
      await avaliador.save();
    }

    conviteReservado.status = 'aceito';
    conviteReservado.respondidoEm = new Date();
    conviteReservado.avaliadorDestino = avaliador._id;
    conviteReservado.processandoEm = null;
    await conviteReservado.save();
    conviteEmProcessamentoId = null;

    let emailEnviado = true;
    if (pin && linkAcesso) {
      try {
        await sendEmail({
          to: avaliador.email,
          subject: `Acesso de avaliador - ${escaparHtml(feiraDestino.nome)}`,
          html: `
            <p>Olá, ${escaparHtml(avaliador.nome)}!</p>
            <p>Seu aceite foi registrado e seu cadastro como avaliador foi criado para <strong>${escaparHtml(feiraDestino.nome)}</strong>.</p>
            <p><strong>PIN de acesso:</strong> ${pin}</p>
            <p><strong>Acesso direto:</strong> <a href="${linkAcesso}">Entrar no AvaliaFeiras</a></p>
            <p>Você ainda não possui projetos atribuídos. A organização da feira fará essa distribuição posteriormente.</p>
          `
        });
      } catch (emailErr) {
        emailEnviado = false;
        console.error('Avaliador cadastrado, mas falhou o envio das credenciais:', emailErr);
      }
    }

    return res.render('public/convite-avaliador', {
      layout: 'layouts/public',
      titulo: 'Convite aceito',
      convite: conviteReservado,
      mensagem: emailEnviado
        ? 'Sua participação foi confirmada! Enviamos seus novos dados de acesso por e-mail.'
        : 'Sua participação foi confirmada e seu cadastro foi criado, mas não conseguimos enviar o e-mail. Guarde os dados abaixo.',
      credenciais: !emailEnviado && pin ? { pin, linkAcesso } : null
    });
  } catch (err) {
    if (conviteEmProcessamentoId) {
      try {
        await ConviteAvaliador.updateOne(
          { _id: conviteEmProcessamentoId, status: 'processando' },
          { $set: { status: 'pendente' }, $unset: { processandoEm: 1 } }
        );
      } catch (restoreErr) {
        console.error('Não foi possível liberar o convite após falha:', restoreErr);
      }
    }
    console.error('Erro ao responder convite de avaliador:', err);
    return res.status(500).send('Não foi possível processar sua resposta. Entre em contato com a organização da feira.');
  }
});

module.exports = router;
