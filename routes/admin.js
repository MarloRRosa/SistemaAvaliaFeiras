const express = require('express');
const router = express.Router();
const mongoose = require('mongoose'); // Importar mongoose para validação de ObjectId
const { ZipArchive } = require('archiver');

// Importações dos modelos, garantindo que sejam carregados corretamente
const Escola = require('../models/Escola');
const Feira = require('../models/Feira');
const Projeto = require('../models/Projeto');
const Categoria = require('../models/Categoria');
const Criterio = require('../models/Criterio');
const Avaliador = require('../models/Avaliador');
const Avaliacao = require('../models/Avaliacao');
const Admin = require('../models/Admin');

// Models do módulo de Certificados
const ModeloCertificado = require('../models/ModeloCertificado');
const CertificadoEmitido = require('../models/CertificadoEmitido');

const PreCadastroAvaliador = require('../models/PreCadastroAvaliador');
const ConfiguracaoFormularioPreCadastro = require('../models/ConfiguracaoFormularioPreCadastro');

const bcrypt = require('bcryptjs');
const { sendEmail } = require('../utils/emailSender');
const crypto = require('crypto');
const { validarTokenCsrf } = require('../utils/csrf');

// Todas as operações que alteram dados exigem token CSRF válido.
router.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('multipart/form-data')) {
    return validarTokenCsrf(req, res, next);
  }
  // Formulários multipart são validados depois que o middleware de upload lê o campo _csrf.
  return next();
});
const puppeteer = require('puppeteer-core');
const chromium = require('@sparticuz/chromium').default;
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const QRCode = require('qrcode');
const {
  storageImagem,
  storageLogo,
  storagePdf,
  cloudinary
} = require('../config/cloudinary');

const uploadImagem = multer({ storage: storageImagem });
const uploadLogo = multer({ storage: storageLogo });
const uploadPdf = multer({ storage: storagePdf });
const rotasPreCadastros = require('./preCadastro');
const Mensagem = require('../models/mensagensSuporte');
const enviarMensagemTelegram = require('../utils/telegram');
const MensagemSuporte = require('../models/mensagensSuporte');
const { generatePin, hashPin, generateAccessToken, hashAccessToken } = require('../utils/avaliadorCredentials');


// Carrega variáveis de ambiente (garante que estão disponíveis para este arquivo)
require('dotenv').config();

// ===========================================
// VERIFICAÇÃO DE MODELOS (Adicionado para depuração)
// ===========================================
// Verifica se os modelos foram carregados corretamente.
// Se qualquer um desses for undefined ou não for um Model Mongoose,
// indica um problema de importação/carregamento.
if (!Feira || typeof Feira.findOne !== 'function' ||
    !Projeto || typeof Projeto.findOne !== 'function' ||
    !Categoria || typeof Categoria.findOne !== 'function' ||
    !Criterio || typeof Criterio.findOne !== 'function' ||
    !Avaliador || typeof Avaliador.findOne !== 'function' ||
    !Avaliacao || typeof Avaliacao.findOne !== 'function' ||
    !Admin || typeof Admin.findOne !== 'function' ||
    !Escola || typeof Escola.findOne !== 'function') {
    console.error('ERRO CRÍTICO: Um ou mais modelos Mongoose não foram carregados corretamente. Verifique os caminhos de importação e a exportação dos modelos.');
    // Isso pode causar um erro de inicialização ou impedir o servidor de subir corretamente.
    // Dependendo da criticidade, você pode querer encerrar o processo: process.exit(1);
}

// Gera PIN único no banco (collection Avaliador)
async function generateUniquePin(length = 6, maxAttempts = 20) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const pin = generatePin(length);

    // Compara hashes, sem depender de PIN em texto puro.
    const exists = await Avaliador.exists({ $or: [{ pinHash: hashPin(pin) }, { pin }] });
    if (!exists) return pin;
  }

  throw new Error('Não foi possível gerar um PIN único. Tente novamente.');
}
function getCloudinaryPublicId(url) {
  if (!url) return null;
  const parts = url.split('/');
  const fileName = parts.pop(); // ex: relatorio.pdf
  const folderIndex = parts.indexOf('upload') + 1;
  const folder = parts.slice(folderIndex).join('/');
  const publicId = `${folder}/${fileName.replace(/\.[^/.]+$/, '')}`;
  return publicId;
}

// ===========================================
// FUNÇÕES AUXILIARES
// ===========================================

// Função para formatar data para input HTML (YYYY-MM-DD)
function formatarDataParaInput(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

// ===========================================
// MIDDLEWARE DE AUTENTICAÇÃO
// ===========================================

// Middleware para verificar se o usuário é um admin autenticado e tem escolaId na sessão
function verificarAdminEscola(req, res, next) {
    // É crucial verificar res.headersSent para evitar o erro "Cannot set headers after they are sent to the client"
    if (res.headersSent) {
        console.warn('Headers já enviados, impedindo redirecionamento em verificarAdminEscola.');
        return; // Não faça nada se os headers já foram enviados
    }

    if (req.session.adminEscola && req.session.adminEscola.role === 'admin' && req.session.adminEscola.escolaId) {
        return next();
    }

    // Se o admin logou mas não tem escolaId na sessão (problema de dados ou sessão antiga)
    if (req.session.adminEscola && !req.session.adminEscola.escolaId) {
        const errorMessage = 'Seu perfil de administrador não está vinculado a uma escola válida. Faça login novamente ou entre em contato com o suporte.';
        
        req.session.destroy(err => {
            if (err) console.error('Erro ao destruir sessão por falta de escolaId:', err);
            // Certifica-se de limpar o cookie APENAS se a sessão foi destruída
            if (!res.headersSent) {
                res.clearCookie('connect.sid'); // Limpa o cookie da sessão
                req.flash('error_msg', errorMessage); // Tenta usar flash, mas pode falhar se a sessão já foi embora
                res.redirect('/admin/login');
            }
        });
        return; // Sai da função para evitar o erro "headers already sent"
    }

    // Se não está logado
    req.flash('error_msg', 'Por favor, faça login como administrador para acessar esta página.');
    res.redirect('/admin/login');
}

// ===========================================
// ROTAS DE AUTENTICAÇÃO (ADMIN)
// ===========================================

// Rota de Login (GET) - Renderiza o formulário de login
router.get('/login', (req, res) => {
    res.render('admin/login', {
        layout: 'layouts/public',
        titulo: 'Login Admin',
        error_msg: req.flash('error_msg'),
        success_msg: req.flash('success_msg'),
        error: req.flash('error')
    });
});

// Rota de Login (POST) - Processa o formulário de login
router.post('/login', validarTokenCsrf, async (req, res) => {
    const { usuario, senha } = req.body;

    if (!usuario || !senha) {
        req.flash('error_msg', 'Por favor, preencha todos os campos.');
        return res.render('admin/login', {
            layout: 'layouts/public',
            titulo: 'Login Admin',
            error_msg: req.flash('error_msg'),
            usuario
        });
    }

    try {
        // Popula o campo 'escolaId' para garantir que o objeto escola esteja disponível
        const admin = await Admin.findOne({ email: usuario }).populate('escolaId'); // USANDO escolaId AQUI

        if (!admin) {
            req.flash('error_msg', 'Credenciais inválidas.');
            return res.render('admin/login', {
                layout: 'layouts/public',
                titulo: 'Login Admin',
                error_msg: req.flash('error_msg'),
                usuario
            });
        }

        const isMatch = await bcrypt.compare(senha, admin.senha);

        if (!isMatch) {
            req.flash('error_msg', 'Credenciais inválidas.');
            return res.render('admin/login', {
                layout: 'layouts/public',
                titulo: 'Login Admin',
                error_msg: req.flash('error_msg'),
                usuario
            });
        }

        let escolaIdParaSessao = null;
        // Verifica se 'admin.escolaId' e 'admin.escolaId._id' são válidos
        if (admin.escolaId && admin.escolaId._id) { // USANDO escolaId AQUI
            escolaIdParaSessao = admin.escolaId._id.toString(); // Converte para string
        } else {
            // Se o admin não tem uma escola associada válida (ou a referência está quebrada)
            console.error(`Admin ${admin.email} logado mas não possui uma escola associada válida.`);
            const errorMessage = 'Seu perfil de administrador não está vinculado a uma escola válida. Por favor, entre em contato com o suporte.';
            
            // Destrói a sessão primeiro e, no callback, renderiza a página de login
            req.session.destroy(err => {
                if (err) console.error('Erro ao destruir sessão durante login por falta de escolaId:', err);
                
                // Limpa o cookie da sessão após a destruição da sessão.
                // Verifica se os headers já foram enviados antes de tentar limpar cookies/renderizar.
                if (!res.headersSent) {
                    res.clearCookie('connect.sid'); 
                    // Passa a mensagem de erro diretamente, já que req.flash pode não funcionar após session.destroy
                    res.render('admin/login', {
                        layout: 'layouts/public',
                        titulo: 'Login Admin',
                        error_msg: errorMessage,
                        usuario
                    });
                }
            });
            return; // Sai da função para evitar que o código continue e tente enviar outra resposta
        }

        req.session.regenerate(err => {
            if (err) {
                console.error('Erro ao regenerar sessão do administrador:', err);
                return res.status(500).send('Não foi possível iniciar a sessão. Tente novamente.');
            }

            req.session.adminEscola = {
                id: admin._id.toString(),
                nome: admin.nome,
                email: admin.email,
                role: admin.role || 'admin',
                escolaId: escolaIdParaSessao
            };

            req.flash('success_msg', 'Login de administrador realizado com sucesso!');
            req.session.save(saveErr => {
                if (saveErr) {
                    console.error('Erro ao salvar sessão do administrador:', saveErr);
                    return res.status(500).send('Não foi possível salvar sua sessão. Tente novamente.');
                }
                return res.redirect('/admin/dashboard');
            });
        });

    } catch (err) {
        console.error('Erro no login do admin:', err);
        // Verifica se os headers já foram enviados antes de tentar renderizar uma página de erro
        if (!res.headersSent) {
            req.flash('error_msg', 'Erro no servidor. Tente novamente mais tarde.');
            res.render('admin/login', {
                layout: 'layouts/public',
                titulo: 'Login Admin',
                error_msg: req.flash('error_msg'),
                usuario
            });
        }
    }
});

// Rota de Logout (POST)
router.post('/logout', verificarAdminEscola, (req, res, next) => {
    req.flash('success_msg', 'Você saiu da sua conta de administrador.'); 
    req.session.destroy(err => {
        if (err) {
            console.error('Erro ao destruir sessão:', err);
            return next(err);
        }
        res.clearCookie('connect.sid');
        res.redirect('/admin/login');
    });
});

// ===================================
// ROTAS DE RECUPERAÇÃO DE SENHA
// ===================================

// Rota GET para exibir o formulário de solicitação de recuperação de senha
router.get('/recuperar-senha', (req, res) => {
  res.render('admin/recuperar-senha', {
    titulo: 'Recuperar Senha',
    layout: 'layouts/public',
    error_msg: req.flash('error_msg'),
    success_msg: req.flash('success_msg')
  });
});

// Rota POST para processar a solicitação de recuperação de senha (envia o e-mail)
router.post('/recuperar-senha', validarTokenCsrf, async (req, res) => {
  const emailInformado = typeof req.body.email === 'string'
    ? req.body.email.trim().toLowerCase()
    : '';

  // A mesma resposta é apresentada independentemente da existência da conta.
  // Isso evita revelar quais endereços estão cadastrados no sistema.
  const mensagemPadrao = 'Se houver uma conta associada a esse e-mail, enviaremos as instruções de redefinição.';

  try {
    if (emailInformado && emailInformado.length <= 254) {
      const admin = await Admin.findOne({ email: emailInformado });

      if (admin) {
        const token = crypto.randomBytes(32).toString('hex');
        admin.resetPasswordToken = crypto.createHash('sha256').update(token).digest('hex');
        admin.resetPasswordExpires = Date.now() + 3600000;
        await admin.save();

        const baseUrl = process.env.APP_URL || 'http://localhost:3000';
        const resetURL = `${baseUrl}/admin/resetar-senha/${token}`;

        await sendEmail({
          to: admin.email,
          subject: 'Redefinição de Senha - Sistema AvaliaFeiras',
          html: `
            <p>Olá,</p>
            <p>Foi solicitada uma redefinição de senha para sua conta no Sistema AvaliaFeiras.</p>
            <p><a href="${resetURL}">Clique aqui para redefinir sua senha</a>.</p>
            <p>Este link é válido por 1 hora. Se você não solicitou esta redefinição, ignore este e-mail.</p>
            <p>Atenciosamente,<br>Equipe AvaliaFeiras</p>
          `,
          from: process.env.EMAIL_FROM
        });
      }
    }

    req.flash('success_msg', mensagemPadrao);
    return res.redirect('/admin/recuperar-senha');
  } catch (err) {
    console.error('Erro na solicitação de recuperação de senha:', err);
    // Não revelar existência de conta nem detalhes internos em caso de falha.
    req.flash('success_msg', mensagemPadrao);
    return res.redirect('/admin/recuperar-senha');
  }
});

// Rota GET para exibir o formulário de redefinição de senha (com token)
router.get('/resetar-senha/:token', async (req, res) => {
  try {
    const tokenInformado = typeof req.params.token === 'string' ? req.params.token : '';
    if (!/^[a-f0-9]{64}$/i.test(tokenInformado)) {
      req.flash('error_msg', 'Token de redefinição de senha inválido ou expirado.');
      return res.redirect('/admin/recuperar-senha');
    }
    const tokenHash = crypto.createHash('sha256').update(tokenInformado).digest('hex');
    const admin = await Admin.findOne({
      resetPasswordToken: tokenHash,
      resetPasswordExpires: { $gt: Date.now() }
    });

    if (!admin) {
      req.flash('error_msg', 'Token de redefinição de senha inválido ou expirado.');
      return res.redirect('/admin/recuperar-senha');
    }

    res.render('admin/resetar-senha', {
      titulo: 'Redefinir Senha',
      token: req.params.token,
      layout: 'layouts/public',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });

  } catch (err) {
    console.error('Erro ao carregar página de redefinição:', err);
    req.flash('error_msg', 'Ocorreu um erro ao carregar a página de redefinição. Por favor, tente novamente.');
    return res.redirect('/admin/recuperar-senha');
  }
});

// Rota POST para processar a nova senha
router.post('/resetar-senha/:token', validarTokenCsrf, async (req, res) => {
  const { token } = req.params;
  const { senha, confirmarSenha } = req.body;

  const errors = [];
  if (!senha || !confirmarSenha) errors.push('Preencha todos os campos.');
  if (senha !== confirmarSenha) errors.push('As senhas não coincidem.');
  if (senha && senha.length < 6) errors.push('A senha deve ter pelo menos 6 caracteres.');

  if (errors.length > 0) {
    req.flash('error_msg', errors.join(' '));
    return res.render('admin/resetar-senha', {
      titulo: 'Redefinir Senha',
      token,
      layout: 'layouts/public',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  }

  try {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
      req.flash('error_msg', 'Token de redefinição de senha inválido ou expirado.');
      return res.redirect('/admin/recuperar-senha');
    }
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const admin = await Admin.findOne({
      resetPasswordToken: tokenHash,
      resetPasswordExpires: { $gt: Date.now() }
    });

    if (!admin) {
      req.flash('error_msg', 'Token de redefinição de senha inválido ou expirado.');
      return res.redirect('/admin/recuperar-senha');
    }

    const salt = await bcrypt.genSalt(10);
    admin.senha = await bcrypt.hash(senha, salt);

    admin.resetPasswordToken = undefined;
    admin.resetPasswordExpires = undefined;

    await admin.save();

    // Invalida sessões existentes para impedir que a senha antiga continue
    // permitindo acesso em outros navegadores ou dispositivos.
    await mongoose.connection.collection('sessions').deleteMany({
      'session.adminEscola.id': admin._id.toString()
    });

    req.flash('success_msg', 'Sua senha foi redefinida com sucesso. Faça login com sua nova senha.');
    return res.redirect('/admin/login');

  } catch (err) {
    console.error('Erro na redefinição de senha:', err);
    req.flash('error_msg', 'Ocorreu um erro ao redefinir sua senha. Por favor, tente novamente.');
    return res.render('admin/resetar-senha', {
      titulo: 'Redefinir Senha',
      token,
      layout: 'layouts/public',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  }
});

// ============================================================
// CERTIFICADOS - RESOLVER CAMPOS AUTOMÁTICOS
// ============================================================

function resolverCampoCertificado(
    campo,
    contexto = {}
) {

    const {
        participante = '',
        projeto = null,
        feira = null,
        escola = null,
        avaliador = null
    } = contexto;


    switch (campo) {

        // =====================================================
        // PARTICIPANTE
        // =====================================================

        case 'nomeParticipante':

            return (
                participante ||
                avaliador?.nome ||
                'NOME DO PARTICIPANTE'
            );


        // =====================================================
        // FEIRA
        // =====================================================

        case 'nomeFeira':

            return (
                feira?.nome ||
                'NOME DA FEIRA'
            );


        // =====================================================
        // ESCOLA
        // =====================================================

        case 'nomeEscola':

            return (
                escola?.nome ||
                'NOME DA ESCOLA'
            );


        // =====================================================
        // PROJETO
        // =====================================================

        case 'tituloProjeto':

            return (
                projeto?.titulo ||
                'TÍTULO DO PROJETO'
            );


        // =====================================================
        // CATEGORIA
        // =====================================================

        case 'categoria':

            return (
                projeto?.categoria?.nome ||
                'CATEGORIA'
            );


        // =====================================================
        // TURMA
        // =====================================================

        case 'turma':

            return (
                projeto?.turma ||
                'TURMA'
            );


        // =====================================================
        // ORIENTADOR
        // =====================================================

        case 'orientador':

            return (
                projeto?.orientador ||
                'NOME DO ORIENTADOR'
            );


        // =====================================================
        // COORIENTADOR
        // =====================================================

        case 'coorientador':

            return (
                projeto?.coorientador ||
                'NOME DO COORIENTADOR'
            );


        // =====================================================
        // ESTANDE
        // =====================================================

        case 'numeroEstande':

            if (
                projeto?.numeroEstande !== undefined &&
                projeto?.numeroEstande !== null &&
                projeto?.numeroEstande !== ''
            ) {

                return String(
                    projeto.numeroEstande
                );
            }

            return '-';


        // =====================================================
        // CAMPO NÃO RECONHECIDO
        // =====================================================

        default:

            return '';
    }
}
// ===========================================
// ROTAS - MODELOS DE CERTIFICADO
// ===========================================

// -------------------------------------------
// LISTAR MODELOS DA ESCOLA / FEIRA
// -------------------------------------------

router.get(
  '/certificados/modelos',
  verificarAdminEscola,
  async (req, res) => {
    try {
      const escolaId =
        req.session.adminEscola.escolaId;
      const feiraId =
        req.query.feiraId;
      let feiraAtual = null;
      if (
        feiraId &&
        mongoose.Types.ObjectId.isValid(feiraId)
      ) {
        feiraAtual =
          await Feira.findOne({
            _id: feiraId,
            escolaId
          }).lean();
      } else {
        feiraAtual =
          await Feira.findOne({
            status: 'ativa',
            escolaId
          }).lean();
      }
      if (!feiraAtual) {
        req.flash(
          'error_msg',
          'Nenhuma feira encontrada para gerenciar certificados.'
        );
        return res.redirect(
          '/admin/dashboard?tab=certificados'
        );
      }
      const modelos =
        await ModeloCertificado.find({
          escolaId,
          feira: feiraAtual._id
        })
          .sort({
            createdAt: -1
          })
          .lean();
      const escola =
        await Escola.findById(
          escolaId
        ).lean();
      return res.render(
        'admin/certificados/modelos',
        {
          titulo:
            'Modelos de Certificado',
          layout: false,
          escola,
          feiraAtual,
          modelos,
          success_msg:
            req.flash('success_msg'),
          error_msg:
            req.flash('error_msg')
        }
      );
    } catch (err) {
      console.error(
        'Erro ao carregar modelos de certificado:',
        err
      );
      req.flash(
        'error_msg',
        'Erro ao carregar modelos de certificado. ' +
        err.message
      );
      return res.redirect(
        '/admin/dashboard?tab=certificados'
      );
    }
  }
);

// -------------------------------------------
// CRIAR MODELO
// -------------------------------------------
router.post(
  '/certificados/modelos',
  verificarAdminEscola,
  async (req, res) => {
    try {
      const escolaId =
        req.session.adminEscola.escolaId;
      const {
        nome,
        tipo,
        orientacao,
        feiraId
      } = req.body;
      if (!nome || !nome.trim()) {
        req.flash(
          'error_msg',
          'Informe o nome do modelo.'
        );
        return res.redirect(
          '/admin/certificados/modelos'
        );
      }
      if (
        !tipo ||
        ![
          'estudante',
          'orientador',
          'coorientador',
          'avaliador',
          'geral'
        ].includes(tipo)
      ) {
        req.flash(
          'error_msg',
          'Tipo de certificado inválido.'
        );
        return res.redirect(
          '/admin/certificados/modelos'
        );
      }
      let feiraAtual = null;
      if (
        feiraId &&
        mongoose.Types.ObjectId.isValid(feiraId)
      ) {
        feiraAtual =
          await Feira.findOne({
            _id: feiraId,
            escolaId
          });
      } else {
        feiraAtual =
          await Feira.findOne({
            status: 'ativa',
            escolaId
          });
      }
      if (!feiraAtual) {
        req.flash(
          'error_msg',
          'Nenhuma feira válida encontrada.'
        );
        return res.redirect(
          '/admin/dashboard?tab=certificados'
        );
      }
      const novoModelo =
        new ModeloCertificado({
          nome:
            nome.trim(),
          tipo,
          escolaId,
          feira:
            feiraAtual._id,
          orientacao:
            orientacao === 'retrato'
              ? 'retrato'
              : 'paisagem',
          tamanhoPagina:
            'A4',
          fundoUrl:
            '',
          elementos:
            [],
          ativo:
            true
        });
      await novoModelo.save();
      req.flash(
        'success_msg',
        'Modelo de certificado criado com sucesso!'
      );
      return res.redirect(
        `/admin/certificados/modelos?feiraId=${feiraAtual._id}`
      );
    } catch (err) {
      console.error(
        'Erro ao criar modelo de certificado:',
        err
      );
      req.flash(
        'error_msg',
        'Erro ao criar modelo de certificado. ' +
        err.message
      );
      return res.redirect(
        '/admin/certificados/modelos'
      );
    }
  }
);

// -------------------------------------------
// EDITAR MODELO - TELA
// -------------------------------------------

router.get(
  '/certificados/modelos/:id/editar',
  verificarAdminEscola,
  async (req, res) => {

    try {
      const escolaId = req.session.adminEscola.escolaId;
      const { id } = req.params;

      if (
        !id ||
        !mongoose.Types.ObjectId.isValid(id)
      ) {
        req.flash(
          'error_msg',
          'ID do modelo inválido.'
        );

        return res.redirect(
          '/admin/certificados/modelos'
        );
      }

      const modelo = await ModeloCertificado.findOne({
        _id: id,
        escolaId
      }).lean();

      if (!modelo) {
        req.flash(
          'error_msg',
          'Modelo não encontrado ou não pertence à sua escola.'
        );

        return res.redirect(
          '/admin/certificados/modelos'
        );
      }

      const feira = await Feira.findOne({
        _id: modelo.feira,
        escolaId
      }).lean();

      const escola = await Escola.findById(
        escolaId
      ).lean();

      return res.render(
        'admin/certificados/editar-modelo',
        {
          titulo: 'Editar Modelo de Certificado',
          layout: false,
          modelo,
          feiraAtual: feira,
          escola,
          success_msg: req.flash('success_msg'),
          error_msg: req.flash('error_msg')
        }
      );

    } catch (err) {
      console.error(
        'Erro ao abrir editor de certificado:',
        err
      );

      req.flash(
        'error_msg',
        'Erro ao abrir o editor do certificado. ' +
        err.message
      );

      return res.redirect(
        '/admin/certificados/modelos'
      );
    }
  }
);

// ============================================================
// CERTIFICADOS - PRÉ-VISUALIZAR MODELO COM DADOS REAIS
// ============================================================

router.get(
    '/certificados/modelos/:id/visualizar',
    verificarAdminEscola,
    async (req, res) => {

        try {

            const escolaId =
                req.session.adminEscola.escolaId;

            const { id } =
                req.params;

            const {
                projetoId,
                participante,
                avaliadorId
            } = req.query;


            // =================================================
            // VALIDAR MODELO
            // =================================================

            if (
                !id ||
                !mongoose.Types.ObjectId.isValid(id)
            ) {

                req.flash(
                    'error_msg',
                    'Modelo de certificado inválido.'
                );

                return res.redirect(
                    '/admin/certificados/modelos'
                );
            }


            // =================================================
            // MODELO
            // =================================================

            const modelo =
                await ModeloCertificado.findOne({
                    _id: id,
                    escolaId
                }).lean();


            if (!modelo) {

                req.flash(
                    'error_msg',
                    'Modelo de certificado não encontrado.'
                );

                return res.redirect(
                    '/admin/certificados/modelos'
                );
            }


            // =================================================
            // FEIRA
            // =================================================

            const feira =
                await Feira.findOne({
                    _id:
                        modelo.feira,

                    escolaId
                }).lean();


            if (!feira) {

                req.flash(
                    'error_msg',
                    'Feira do certificado não encontrada.'
                );

                return res.redirect(
                    '/admin/certificados/modelos'
                );
            }


            // =================================================
            // ESCOLA
            // =================================================

            const escola =
                await Escola.findById(
                    escolaId
                ).lean();


            // =================================================
            // PROJETOS DA FEIRA
            // =================================================

            const projetos =
                await Projeto.find({
                    feira:
                        feira._id,

                    escolaId
                })
                    .populate('categoria')
                    .sort({
                        numeroEstande: 1,
                        titulo: 1
                    })
                    .lean();


            // =================================================
            // PROJETO PARA TESTE
            // =================================================

            let projetoSelecionado =
                null;


            if (
                projetoId &&
                mongoose.Types.ObjectId.isValid(
                    projetoId
                )
            ) {

                projetoSelecionado =
                    projetos.find(
                        projeto =>
                            String(
                                projeto._id
                            ) ===
                            String(
                                projetoId
                            )
                    ) || null;
            }


            // Se não escolheu um projeto,
            // usamos o primeiro disponível.

            if (
                !projetoSelecionado &&
                projetos.length > 0
            ) {

                projetoSelecionado =
                    projetos[0];
            }


            // =================================================
            // PARTICIPANTES DO PROJETO
            // =================================================

            let participantes =
                [];


            if (
                projetoSelecionado &&
                Array.isArray(
                    projetoSelecionado.alunos
                )
            ) {

                participantes =
                    projetoSelecionado.alunos
                        .map(aluno => {

                            if (
                                typeof aluno === 'string'
                            ) {

                                return aluno.trim();
                            }


                            if (
                                aluno &&
                                typeof aluno === 'object'
                            ) {

                                return String(
                                    aluno.nome ||
                                    aluno.name ||
                                    ''
                                ).trim();
                            }


                            return '';
                        })
                        .filter(Boolean);
            }


            // =================================================
            // PARTICIPANTE SELECIONADO
            // =================================================

            let participanteSelecionado =
                participante
                    ? String(
                        participante
                    ).trim()
                    : '';


            if (
                !participanteSelecionado &&
                participantes.length > 0
            ) {

                participanteSelecionado =
                    participantes[0];
            }


            // =================================================
            // AVALIADORES
            // =================================================

            const avaliadores =
                await Avaliador.find({
                    feira:
                        feira._id,

                    escolaId
                })
                    .sort({
                        nome: 1
                    })
                    .lean();


            let avaliadorSelecionado =
                null;


            if (
                avaliadorId &&
                mongoose.Types.ObjectId.isValid(
                    avaliadorId
                )
            ) {

                avaliadorSelecionado =
                    avaliadores.find(
                        avaliador =>
                            String(
                                avaliador._id
                            ) ===
                            String(
                                avaliadorId
                            )
                    ) || null;
            }


            if (
                modelo.tipo === 'avaliador' &&
                !avaliadorSelecionado &&
                avaliadores.length > 0
            ) {

                avaliadorSelecionado =
                    avaliadores[0];
            }


            // =================================================
            // PARTICIPANTE CONFORME TIPO DO MODELO
            // =================================================

            if (
                modelo.tipo === 'orientador' &&
                projetoSelecionado
            ) {

                participanteSelecionado =
                    projetoSelecionado.orientador ||
                    'NOME DO ORIENTADOR';
            }


            if (
                modelo.tipo === 'coorientador' &&
                projetoSelecionado
            ) {

                participanteSelecionado =
                    projetoSelecionado.coorientador ||
                    'NOME DO COORIENTADOR';
            }


            if (
                modelo.tipo === 'avaliador' &&
                avaliadorSelecionado
            ) {

                participanteSelecionado =
                    avaliadorSelecionado.nome;
            }


            // =================================================
            // SUBSTITUIR CAMPOS AUTOMÁTICOS
            // =================================================

            const elementosResolvidos =
                Array.isArray(
                    modelo.elementos
                )
                    ? modelo.elementos.map(
                        elemento => {

                            const elementoNovo =
                                {
                                    ...elemento
                                };


                            if (
                                elemento.tipo === 'campo'
                            ) {

                                elementoNovo.texto =
                                    resolverCampoCertificado(
                                        elemento.campo,
                                        {
                                            participante:
                                                participanteSelecionado,

                                            projeto:
                                                projetoSelecionado,

                                            feira,

                                            escola,

                                            avaliador:
                                                avaliadorSelecionado
                                        }
                                    );
                            }


                            return elementoNovo;
                        }
                    )
                    : [];


            // =================================================
            // RENDERIZAR
            // =================================================

            return res.render(
                'admin/certificados/visualizar-modelo',
                {

                    titulo:
                        'Pré-visualização do Certificado',

                    layout:
                        false,

                    modelo: {
                        ...modelo,
                        elementos:
                            elementosResolvidos
                    },

                    feira,

                    escola,

                    projetos,

                    participantes,

                    avaliadores,

                    projetoSelecionado,

                    participanteSelecionado,

                    avaliadorSelecionado
                }
            );


        } catch (err) {

            console.error(
                'Erro ao visualizar certificado:',
                err
            );


            req.flash(
                'error_msg',
                'Erro ao gerar pré-visualização do certificado. ' +
                err.message
            );


            return res.redirect(
                '/admin/certificados/modelos'
            );
        }
    }
);

// -------------------------------------------
// EDITAR MODELO - SALVAR
// -------------------------------------------
router.post(
  '/certificados/modelos/:id/editar',
  verificarAdminEscola,
  async (req, res) => {

    try {
      const escolaId = req.session.adminEscola.escolaId;
      const { id } = req.params;

      const {
        nome,
        tipo,
        orientacao,
        ativo
      } = req.body;

      if (
        !id ||
        !mongoose.Types.ObjectId.isValid(id)
      ) {
        req.flash(
          'error_msg',
          'ID do modelo inválido.'
        );

        return res.redirect(
          '/admin/certificados/modelos'
        );
      }

      const modelo = await ModeloCertificado.findOne({
        _id: id,
        escolaId
      });

      if (!modelo) {
        req.flash(
          'error_msg',
          'Modelo não encontrado ou não pertence à sua escola.'
        );

        return res.redirect(
          '/admin/certificados/modelos'
        );
      }

      modelo.nome =
        nome && nome.trim()
          ? nome.trim()
          : modelo.nome;

      if (
        [
          'estudante',
          'orientador',
          'coorientador',
          'avaliador',
          'geral'
        ].includes(tipo)
      ) {
        modelo.tipo = tipo;
      }

      modelo.orientacao =
        orientacao === 'retrato'
          ? 'retrato'
          : 'paisagem';

      modelo.ativo =
        ativo === 'on' ||
        ativo === 'true' ||
        ativo === true;

      await modelo.save();

      req.flash(
        'success_msg',
        'Modelo atualizado com sucesso!'
      );

      return res.redirect(
        `/admin/certificados/modelos/${modelo._id}/editar`
      );

    } catch (err) {
      console.error(
        'Erro ao atualizar modelo de certificado:',
        err
      );

      req.flash(
        'error_msg',
        'Erro ao atualizar modelo. ' +
        err.message
      );

      return res.redirect(
        `/admin/certificados/modelos/${req.params.id}/editar`
      );
    }
  }
);

// ============================================================
// CERTIFICADOS - UPLOAD DO FUNDO DO MODELO
// ============================================================

router.post(
    '/certificados/modelos/:id/fundo',
    verificarAdminEscola,
    uploadImagem.single('fundoCertificado'),
    validarTokenCsrf,
    async (req, res) => {

        const { id } = req.params;

        try {

            const escolaId =
                req.session.adminEscola.escolaId;


            // =================================================
            // VALIDAR ID
            // =================================================

            if (
                !id ||
                !mongoose.Types.ObjectId.isValid(id)
            ) {

                req.flash(
                    'error_msg',
                    'ID do modelo inválido.'
                );

                return res.redirect(
                    '/admin/certificados/modelos'
                );
            }


            // =================================================
            // BUSCAR MODELO
            // =================================================

            const modelo =
                await ModeloCertificado.findOne({
                    _id: id,
                    escolaId
                });


            if (!modelo) {

                req.flash(
                    'error_msg',
                    'Modelo de certificado não encontrado.'
                );

                return res.redirect(
                    '/admin/certificados/modelos'
                );
            }


            // =================================================
            // VERIFICAR SE RECEBEU IMAGEM
            // =================================================

            if (!req.file) {

                req.flash(
                    'error_msg',
                    'Selecione uma imagem para o fundo do certificado.'
                );

                return res.redirect(
                    `/admin/certificados/modelos/${id}/editar`
                );
            }


            // =================================================
            // PEGAR URL GERADA PELO UPLOAD
            // =================================================
            //
            // Como estamos utilizando Multer + CloudinaryStorage,
            // normalmente:
            //
            // req.file.path     = URL da imagem
            // req.file.filename = public_id do Cloudinary
            //
            // =================================================

            const novaUrl = req.file.secure_url || req.file.path || '';

            const novoPublicId =
                req.file.public_id || req.file.filename || '';

            const novoResourceType =
                req.file.resource_type || 'image';


            if (!novaUrl) {

                req.flash(
                    'error_msg',
                    'Não foi possível obter a URL da imagem enviada.'
                );

                return res.redirect(
                    `/admin/certificados/modelos/${id}/editar`
                );
            }


            // =================================================
            // GUARDAR FUNDO ANTIGO
            // =================================================

            const fundoPublicIdAntigo =
                modelo.fundoPublicId;

            const fundoResourceTypeAntigo =
                modelo.fundoResourceType || 'raw';

            // =================================================
            // SALVAR NOVO FUNDO
            // =================================================

            modelo.fundoUrl =
                novaUrl;

            modelo.fundoPublicId =
                novoPublicId;

            modelo.fundoResourceType =
                novoResourceType;


            // =================================================
            // AJUSTE DA IMAGEM
            // =================================================

            const ajustesPermitidos = [
                'cobrir',
                'conter',
                'esticar'
            ];


            if (
                req.body.ajusteFundo &&
                ajustesPermitidos.includes(
                    req.body.ajusteFundo
                )
            ) {

                modelo.ajusteFundo =
                    req.body.ajusteFundo;
            }


            await modelo.save();


            // =================================================
            // EXCLUIR FUNDO ANTIGO DO CLOUDINARY
            // =================================================
            //
            // Só tentamos excluir depois que o novo modelo
            // foi salvo com sucesso.
            //
            // Se falhar, NÃO impedimos o funcionamento.
            // =================================================

            if (
                fundoPublicIdAntigo &&
                fundoPublicIdAntigo !==
                    novoPublicId
            ) {

                try {

                    await cloudinary.uploader.destroy(
                fundoPublicIdAntigo,
                    {
                        resource_type: fundoResourceTypeAntigo
                    }
            );

                } catch (cloudinaryError) {

                    console.error(
                        'Erro ao excluir fundo antigo do Cloudinary:',
                        cloudinaryError
                    );
                }
            }


            // =================================================
            // SUCESSO
            // =================================================

            req.flash(
                'success_msg',
                'Fundo do certificado atualizado com sucesso!'
            );


            return res.redirect(
                `/admin/certificados/modelos/${id}/editar`
            );


        } catch (err) {

            console.error(
                'Erro ao salvar fundo do certificado:',
                err
            );


            req.flash(
                'error_msg',
                'Erro ao salvar o fundo do certificado. ' +
                err.message
            );


            return res.redirect(
                `/admin/certificados/modelos/${id}/editar`
            );
        }
    }
);
// ============================================================
// CERTIFICADOS - ADICIONAR TEXTO INTELIGENTE
// ============================================================

router.post(
    '/certificados/modelos/:id/elementos/texto-inteligente',
    verificarAdminEscola,
    async (req, res) => {

        try {

            const escolaId =
                req.session.adminEscola.escolaId;

            const { id } =
                req.params;


            // =================================================
            // VALIDAR MODELO
            // =================================================

            if (
                !mongoose.Types.ObjectId.isValid(id)
            ) {

                return res.status(400).json({
                    sucesso: false,
                    mensagem:
                        'ID do modelo inválido.'
                });
            }


            // =================================================
            // BUSCAR MODELO
            // =================================================

            const modelo =
                await ModeloCertificado.findOne({
                    _id: id,
                    escolaId
                });


            if (!modelo) {

                return res.status(404).json({
                    sucesso: false,
                    mensagem:
                        'Modelo de certificado não encontrado.'
                });
            }


            // =================================================
            // CRIAR TEXTO INTELIGENTE
            // =================================================

            modelo.elementos.push({

                tipo:
                    'textoInteligente',

                // Texto simples continua vazio.
                texto:
                    '',

                // Campo simples também continua vazio.
                campo:
                    '',

                // Conteúdo interno do bloco.
                conteudo: [
                    {
                        tipo:
                            'texto',

                        texto:
                            'Certificamos que '
                    },

                    {
                        tipo:
                            'campo',

                        campo:
                            'nomeParticipante',

                        negrito:
                            true
                    },

                    {
                        tipo:
                            'texto',

                        texto:
                            ' participou da '
                    },

                    {
                        tipo:
                            'campo',

                        campo:
                            'nomeFeira',

                        negrito:
                            true
                    },

                    {
                        tipo:
                            'texto',

                        texto:
                            ', apresentando o projeto '
                    },

                    {
                        tipo:
                            'campo',

                        campo:
                            'tituloProjeto',

                        italico:
                            true
                    },

                    {
                        tipo:
                            'texto',

                        texto:
                            '.'
                    }
                ],


                // =================================================
                // POSIÇÃO INICIAL
                // =================================================

                x:
                    100,

                y:
                    220,


                // =================================================
                // TAMANHO INICIAL
                // =================================================

                largura:
                    640,

                altura:
                    150,


                // =================================================
                // FORMATAÇÃO
                // =================================================

                fonte:
                    'Arial',

                tamanhoFonte:
                    20,

                negrito:
                    false,

                italico:
                    false,

                alinhamento:
                    'center',

                cor:
                    '#000000',

                ordem:
                    modelo.elementos.length
            });


            // =================================================
            // SALVAR
            // =================================================

            await modelo.save();


            const novoElemento =
                modelo.elementos[
                    modelo.elementos.length - 1
                ];


            // =================================================
            // RETORNAR
            // =================================================

            return res.json({

                sucesso:
                    true,

                elemento:
                    novoElemento
            });


        } catch (err) {

            console.error(
                'Erro ao adicionar texto inteligente ao certificado:',
                err
            );


            return res.status(500).json({

                sucesso:
                    false,

                mensagem:
                    'Erro ao adicionar texto inteligente ao certificado.'
            });
        }
    }
);
// ============================================================
// CERTIFICADOS - ADICIONAR ELEMENTO DE TEXTO
// ============================================================

router.post(
    '/certificados/modelos/:id/elementos/texto',
    verificarAdminEscola,
    async (req, res) => {

        try {

            const escolaId =
                req.session.adminEscola.escolaId;

            const { id } =
                req.params;


            // ------------------------------------------------
            // VALIDAR MODELO
            // ------------------------------------------------

            if (
                !mongoose.Types.ObjectId.isValid(id)
            ) {

                return res.status(400).json({
                    sucesso: false,
                    mensagem:
                        'ID do modelo inválido.'
                });
            }


            const modelo =
                await ModeloCertificado.findOne({
                    _id: id,
                    escolaId
                });


            if (!modelo) {

                return res.status(404).json({
                    sucesso: false,
                    mensagem:
                        'Modelo de certificado não encontrado.'
                });
            }


            // ------------------------------------------------
            // CRIAR ELEMENTO
            // ------------------------------------------------

            modelo.elementos.push({

                tipo:
                    'texto',

                texto:
                    'Digite seu texto',

                x:
                    250,

                y:
                    250,

                largura:
                    340,

                altura:
                    50,

                fonte:
                    'Arial',

                tamanhoFonte:
                    24,

                negrito:
                    false,

                italico:
                    false,

                alinhamento:
                    'center',

                cor:
                    '#000000',

                ordem:
                    modelo.elementos.length
            });


            await modelo.save();


            const novoElemento =
                modelo.elementos[
                    modelo.elementos.length - 1
                ];


            return res.json({

                sucesso:
                    true,

                elemento:
                    novoElemento
            });


        } catch (err) {

            console.error(
                'Erro ao adicionar texto ao certificado:',
                err
            );


            return res.status(500).json({

                sucesso:
                    false,

                mensagem:
                    'Erro ao adicionar texto ao certificado.'
            });
        }
    }
);

// ============================================================
// CERTIFICADOS - ADICIONAR CAMPO AUTOMÁTICO
// ============================================================

router.post(
    '/certificados/modelos/:id/elementos/campo',
    verificarAdminEscola,
    async (req, res) => {

        try {

            const escolaId =
                req.session.adminEscola.escolaId;

            const { id } =
                req.params;

            const { campo } =
                req.body;


            // =================================================
            // VALIDAR MODELO
            // =================================================

            if (
                !mongoose.Types.ObjectId.isValid(id)
            ) {

                return res.status(400).json({
                    sucesso: false,
                    mensagem:
                        'ID do modelo inválido.'
                });
            }


            // =================================================
            // CAMPOS AUTOMÁTICOS PERMITIDOS
            // =================================================

            const camposPermitidos = {

                nomeParticipante:
                    'NOME DO PARTICIPANTE',

                nomeFeira:
                    'NOME DA FEIRA',

                nomeEscola:
                    'NOME DA ESCOLA',

                tituloProjeto:
                    'TÍTULO DO PROJETO',

                categoria:
                    'CATEGORIA',

                turma:
                    'TURMA',

                orientador:
                    'NOME DO ORIENTADOR',

                coorientador:
                    'NOME DO COORIENTADOR',

                numeroEstande:
                    'Nº DO ESTANDE'
            };


            if (
                !campo ||
                !camposPermitidos[campo]
            ) {

                return res.status(400).json({
                    sucesso: false,
                    mensagem:
                        'Campo automático inválido.'
                });
            }


            // =================================================
            // BUSCAR MODELO
            // =================================================

            const modelo =
                await ModeloCertificado.findOne({
                    _id: id,
                    escolaId
                });


            if (!modelo) {

                return res.status(404).json({
                    sucesso: false,
                    mensagem:
                        'Modelo de certificado não encontrado.'
                });
            }


            // =================================================
            // CRIAR ELEMENTO
            // =================================================

            modelo.elementos.push({

                tipo:
                    'campo',

                campo,

                // Texto exibido apenas no editor.
                // Na geração será substituído pelo dado real.
                texto:
                    camposPermitidos[campo],

                x:
                    250,

                y:
                    300,

                largura:
                    340,

                altura:
                    55,

                fonte:
                    'Arial',

                tamanhoFonte:
                    campo === 'nomeParticipante'
                        ? 32
                        : 24,

                negrito:
                    campo === 'nomeParticipante',

                italico:
                    false,

                alinhamento:
                    'center',

                cor:
                    '#000000',

                ordem:
                    modelo.elementos.length
            });


            await modelo.save();


            const novoElemento =
                modelo.elementos[
                    modelo.elementos.length - 1
                ];


            return res.json({
                sucesso: true,
                elemento: novoElemento
            });


        } catch (err) {

            console.error(
                'Erro ao adicionar campo automático:',
                err
            );


            return res.status(500).json({
                sucesso: false,
                mensagem:
                    'Erro ao adicionar campo automático ao certificado.'
            });
        }
    }
);

// ============================================================
// CERTIFICADOS - ATUALIZAR ELEMENTO
// ============================================================

router.post(
    '/certificados/modelos/:id/elementos/:elementoId',
    verificarAdminEscola,
    async (req, res) => {

        try {

            const escolaId =
                req.session.adminEscola.escolaId;

            const {
                id,
                elementoId
            } = req.params;


            if (
                !mongoose.Types.ObjectId.isValid(id) ||
                !mongoose.Types.ObjectId.isValid(elementoId)
            ) {

                return res.status(400).json({
                    sucesso: false,
                    mensagem:
                        'Identificador inválido.'
                });
            }


            const modelo =
                await ModeloCertificado.findOne({
                    _id: id,
                    escolaId
                });


            if (!modelo) {

                return res.status(404).json({
                    sucesso: false,
                    mensagem:
                        'Modelo não encontrado.'
                });
            }


            const elemento =
                modelo.elementos.id(
                    elementoId
                );


            if (!elemento) {

                return res.status(404).json({
                    sucesso: false,
                    mensagem:
                        'Elemento não encontrado.'
                });
            }


            // ------------------------------------------------
            // TEXTO
            // ------------------------------------------------

            if (
                req.body.texto !== undefined
            ) {

                elemento.texto =
                    String(
                        req.body.texto
                    );
            }


            // ------------------------------------------------
            // POSIÇÃO
            // ------------------------------------------------

            if (
                req.body.x !== undefined
            ) {

                const x =
                    Number(req.body.x);

                if (!Number.isNaN(x)) {
                    elemento.x = x;
                }
            }


            if (
                req.body.y !== undefined
            ) {

                const y =
                    Number(req.body.y);

                if (!Number.isNaN(y)) {
                    elemento.y = y;
                }
            }


            // ------------------------------------------------
            // TAMANHO DA CAIXA
            // ------------------------------------------------

            if (
                req.body.largura !== undefined
            ) {

                const largura =
                    Number(
                        req.body.largura
                    );

                if (
                    !Number.isNaN(largura) &&
                    largura > 0
                ) {

                    elemento.largura =
                        largura;
                }
            }


            if (
                req.body.altura !== undefined
            ) {

                const altura =
                    Number(
                        req.body.altura
                    );

                if (
                    !Number.isNaN(altura) &&
                    altura > 0
                ) {

                    elemento.altura =
                        altura;
                }
            }


            // ------------------------------------------------
            // FORMATAÇÃO
            // ------------------------------------------------

            if (
                req.body.fonte !== undefined
            ) {

                elemento.fonte =
                    String(
                        req.body.fonte
                    );
            }


            if (
                req.body.tamanhoFonte !== undefined
            ) {

                const tamanho =
                    Number(
                        req.body.tamanhoFonte
                    );

                if (
                    !Number.isNaN(tamanho) &&
                    tamanho >= 8 &&
                    tamanho <= 120
                ) {

                    elemento.tamanhoFonte =
                        tamanho;
                }
            }


            if (
                req.body.cor !== undefined
            ) {

                elemento.cor =
                    String(
                        req.body.cor
                    );
            }


            if (
                req.body.negrito !== undefined
            ) {

                elemento.negrito =
                    req.body.negrito === true ||
                    req.body.negrito === 'true' ||
                    req.body.negrito === '1';
            }


            if (
                req.body.italico !== undefined
            ) {

                elemento.italico =
                    req.body.italico === true ||
                    req.body.italico === 'true' ||
                    req.body.italico === '1';
            }


            if (
                ['left', 'center', 'right']
                    .includes(
                        req.body.alinhamento
                    )
            ) {

                elemento.alinhamento =
                    req.body.alinhamento;
            }


            await modelo.save();


            return res.json({

                sucesso:
                    true,

                elemento
            });


        } catch (err) {

            console.error(
                'Erro ao atualizar elemento do certificado:',
                err
            );


            return res.status(500).json({

                sucesso:
                    false,

                mensagem:
                    'Erro ao atualizar o elemento.'
            });
        }
    }
);

// ============================================================
// CERTIFICADOS - EXCLUIR ELEMENTO
// ============================================================

router.post(
    '/certificados/modelos/:id/elementos/:elementoId/excluir',
    verificarAdminEscola,
    async (req, res) => {

        try {

            const escolaId =
                req.session.adminEscola.escolaId;

            const {
                id,
                elementoId
            } = req.params;


            if (
                !mongoose.Types.ObjectId.isValid(id) ||
                !mongoose.Types.ObjectId.isValid(elementoId)
            ) {

                return res.status(400).json({
                    sucesso: false,
                    mensagem:
                        'Identificador inválido.'
                });
            }


            const modelo =
                await ModeloCertificado.findOne({
                    _id: id,
                    escolaId
                });


            if (!modelo) {

                return res.status(404).json({
                    sucesso: false,
                    mensagem:
                        'Modelo não encontrado.'
                });
            }


            const elemento =
                modelo.elementos.id(
                    elementoId
                );


            if (!elemento) {

                return res.status(404).json({
                    sucesso: false,
                    mensagem:
                        'Elemento não encontrado.'
                });
            }


            elemento.deleteOne();


            await modelo.save();


            return res.json({
                sucesso: true
            });


        } catch (err) {

            console.error(
                'Erro ao excluir elemento do certificado:',
                err
            );


            return res.status(500).json({

                sucesso:
                    false,

                mensagem:
                    'Erro ao excluir o elemento.'
            });
        }
    }
);


// -------------------------------------------
// EXCLUIR MODELO
// -------------------------------------------
router.post(
  '/certificados/modelos/:id/excluir',
  verificarAdminEscola,
  async (req, res) => {
    try {
      const escolaId =
        req.session.adminEscola.escolaId;
      const { id } =
        req.params;
      if (
        !id ||
        !mongoose.Types.ObjectId.isValid(id)
      ) {
        req.flash(
          'error_msg',
          'ID do modelo inválido.'
        );
        return res.redirect(
          '/admin/certificados/modelos'
        );
      }
      const modelo =
        await ModeloCertificado.findOne({
          _id: id,
          escolaId
        });
      if (!modelo) {
        req.flash(
          'error_msg',
          'Modelo não encontrado ou não pertence à sua escola.'
        );
        return res.redirect(
          '/admin/certificados/modelos'
        );
      }
      await ModeloCertificado.deleteOne({
        _id: id,
        escolaId
      });
      req.flash(
        'success_msg',
        'Modelo excluído com sucesso!'
      );
      return res.redirect(
        `/admin/certificados/modelos?feiraId=${modelo.feira}`
      );
    } catch (err) {
      console.error(
        'Erro ao excluir modelo de certificado:',
        err
      );
      req.flash(
        'error_msg',
        'Erro ao excluir modelo de certificado. ' +
        err.message
      );
      return res.redirect(
        '/admin/certificados/modelos'
      );
    }
  }
);

// ===========================================
// ROTAS DE RELATÓRIOS (PDF) - COM PUPPETEER
// ==========================================
async function generatePdfReport(req, res, templateName, data, filename) {
    let browser = null;
    try {
        const escolaId = req.session.adminEscola.escolaId;
        const escola = await Escola.findById(escolaId).lean();
        const feiraAtual = await Feira.findOne({ escolaId: escolaId, status: 'ativa' }).lean();

        const html = await ejs.renderFile(path.join(__dirname, `../views/admin/${templateName}.ejs`), {
            layout: false,
            escola,
            feiraAtual,
            ...data,
            formatarData: (dateString) => {
                if (!dateString) return 'N/A';
                const date = new Date(dateString);
                const year = date.getFullYear();
                const month = String(date.getMonth() + 1).padStart(2, '0');
                const day = String(date.getDate()).padStart(2, '0'); // padStart(2, '0') para garantir 2 dígitos
                return `${day}/${month}/${year}`;
            }
        });

        // Configuração Puppeteer para Render com @sparticuz/chromium
        browser = await puppeteer.launch({
    args: [...chromium.args, '--hide-scrollbars', '--disable-web-security'],
    executablePath: await chromium.executablePath(),
    headless: true,
});

        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: 'networkidle0' });

        const pdf = await page.pdf({
            format: 'A4',
            printBackground: true,
            displayHeaderFooter: true,
            headerTemplate: `<div style="font-size: 8px; margin-left: 1cm; margin-right: 1cm; color: #777; text-align: right;">${filename.replace(/_/g, ' ').toUpperCase()}</div>`,
            footerTemplate: `<div style="font-size: 8px; margin-left: 1cm; margin-right: 1cm; color: #777; text-align: center;">Página <span class="pageNumber"></span> de <span class="totalPages"></span></div>`,
            margin: {
                top: '2cm',
                right: '1cm',
                bottom: '2cm',
                left: '1cm'
            }
        });

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
        res.send(pdf);

    } catch (err) {
        console.error(`Erro ao gerar PDF de ${filename}:`, err);
        if (!res.headersSent) {
            req.flash('error_msg', `Erro ao gerar PDF de ${filename}. Detalhes: ` + err.message);
            res.redirect('/admin/dashboard?tab=relatorios');
        }
    } finally {
        if (browser) {
            await browser.close();
        }
    }
}

// ============================================================
// GERAR PDF EM MEMÓRIA
// Usado para geração em lote / ZIP
// ============================================================

async function generatePdfBuffer(
    templateName,
    data,
    filename
) {

    let browser = null;

    try {

        // =====================================================
        // RENDERIZAR EJS
        // =====================================================

        const html = await ejs.renderFile(
            path.join(
                __dirname,
                `../views/admin/${templateName}.ejs`
            ),
            {
                layout: false,
                ...data
            }
        );


        // =====================================================
        // ABRIR CHROMIUM
        // =====================================================

        browser = await puppeteer.launch({
    args: [
        ...chromium.args,
        '--hide-scrollbars',
        '--disable-web-security'
    ],
    executablePath: await chromium.executablePath(),
    headless: true,
});

        const page =
            await browser.newPage();


        // =====================================================
        // CARREGAR HTML
        // =====================================================

        await page.setContent(
            html,
            {
                waitUntil:
                    'networkidle0'
            }
        );


        // =====================================================
        // GERAR PDF
        // =====================================================

        const pdf = await page.pdf({

            format:
                'A4',

            printBackground:
                true,

            displayHeaderFooter:
                true,

            headerTemplate:
                `<div style="
                    font-size:8px;
                    width:100%;
                    padding:0 1cm;
                    color:#777;
                    text-align:right;
                ">
                    ${String(filename)
                        .replace(/_/g, ' ')
                        .toUpperCase()}
                </div>`,

            footerTemplate:
                `<div style="
                    font-size:8px;
                    width:100%;
                    padding:0 1cm;
                    color:#777;
                    text-align:center;
                ">
                    Página
                    <span class="pageNumber"></span>
                    de
                    <span class="totalPages"></span>
                </div>`,

            margin: {
                top:
                    '2cm',

                right:
                    '1cm',

                bottom:
                    '2cm',

                left:
                    '1cm'
            }
        });


        return Buffer.from(pdf);


    } finally {

        if (browser) {

            await browser.close();
        }
    }
}

// ============================================================
// LIMPAR NOME PARA ARQUIVOS
// ============================================================

function limparNomeArquivo(texto) {

    return String(texto || 'arquivo')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
}

// ===========================================
// ROTAS DO DASHBOARD (PROTEGIDAS)
// ===========================================

// Retorna uma revisão da feira baseada nas alterações que impactam os resultados.
async function obterRevisaoDashboard(escolaId, feiraId) {
  const filtros = { escolaId, feira: feiraId };
  const [avaliacao, criterio, categoria, projeto, avaliador] = await Promise.all([
    Avaliacao.findOne(filtros).sort({ updatedAt: -1, _id: -1 }).select('updatedAt createdAt').lean(),
    Criterio.findOne(filtros).sort({ updatedAt: -1, _id: -1 }).select('updatedAt dataCadastro').lean(),
    Categoria.findOne(filtros).sort({ updatedAt: -1, _id: -1 }).select('updatedAt dataCadastro').lean(),
    Projeto.findOne(filtros).sort({ updatedAt: -1, _id: -1 }).select('updatedAt dataCadastro').lean(),
    Avaliador.findOne(filtros).sort({ updatedAt: -1, _id: -1 }).select('updatedAt dataCadastro').lean()
  ]);

  const datas = [
    avaliacao?.updatedAt || avaliacao?.createdAt,
    criterio?.updatedAt || criterio?.dataCadastro,
    categoria?.updatedAt || categoria?.dataCadastro,
    projeto?.updatedAt || projeto?.dataCadastro,
    avaliador?.updatedAt || avaliador?.dataCadastro
  ].filter(Boolean).map(data => new Date(data).getTime()).filter(Number.isFinite);

  return datas.length ? String(Math.max(...datas)) : '0';
}

// Endpoint leve usado pelo painel para detectar alterações em avaliações,
// critérios e organização dos projetos sem recarregar a página continuamente.
router.get('/dashboard/atualizacoes', verificarAdminEscola, async (req, res) => {
  try {
    const escolaId = req.session.adminEscola.escolaId;
    const feiraId = req.query.feiraId;

    if (!feiraId || !mongoose.Types.ObjectId.isValid(feiraId)) {
      return res.status(400).json({ success: false, message: 'Feira inválida.' });
    }

    const feira = await Feira.findOne({ _id: feiraId, escolaId }).select('_id').lean();
    if (!feira) {
      return res.status(404).json({ success: false, message: 'Feira não encontrada.' });
    }

    const revision = await obterRevisaoDashboard(escolaId, feira._id);
    return res.json({ success: true, revision });
  } catch (err) {
    console.error('Erro ao consultar atualizações do dashboard:', err);
    return res.status(500).json({ success: false, message: 'Não foi possível consultar as atualizações.' });
  }
});

// Rota principal do Dashboard Admin
router.get('/dashboard', verificarAdminEscola, async (req, res) => {
  if (res.headersSent) {
    console.warn('Headers já enviados na rota do dashboard, abortando renderização.');
    return;
  }

  try {
    const escolaId = req.session.adminEscola.escolaId;
    const feiraIdSelecionada = req.query.feiraId;
    let feiraAtual;

    if (feiraIdSelecionada && mongoose.Types.ObjectId.isValid(feiraIdSelecionada)) {
      feiraAtual = await Feira.findOne({ _id: feiraIdSelecionada, escolaId });
    } else {
      feiraAtual = await Feira.findOne({ status: 'ativa', escolaId });
    }

    const feiras = await Feira.find({ escolaId }).sort({ inicioFeira: -1 });
    const escolaDoAdmin = await Escola.findById(escolaId);

    const escola = escolaDoAdmin || {
      nome: "Nome da Escola",
      endereco: "Endereço da Escola",
      telefone: "(XX) XXXX-XXXX",
      email: "email@escola.com",
      descricao: "Descrição da escola.",
      diretor: "Nome do Diretor",
      responsavel: "Nome do Responsável",
      _id: null
    };

    if (!feiraAtual) {
      return res.render('admin/dashboard', {
        titulo: 'Dashboard Admin',
        layout: false,
        usuarioLogado: req.session.adminEscola,
        activeTab: req.query.tab || 'dashboard-geral',
        feiras,
        feiraAtual: null,
        progressoFeira: null,
        projetos: [],
        categorias: [],
        criterios: [],
        avaliadores: [],
        avaliacoes: [],
        avaliacoesHistorico: [],
        projetosPorCategoria: {},
        avaliacoesPorAvaliadorCount: {},
        mediaAvaliacaoPorCriterio: {},
        statusProjetosCount: {},
        escola,
        totalProjetos: 0,
        totalAvaliadores: 0,
        projetosAvaliadosCompletosCount: 0,
        projetosPendentesAvaliacaoCount: 0,
        mediaGeralAvaliacoes: 0,
        relatorioFinalPorProjeto: {},
        formatarDatasParaInput: formatarDataParaInput,
        preCadastros: [],
        camposExtras: [],
        mensagens: []
      });
    }

        // Captura a revisão antes de carregar os dados para detectar qualquer alteração ocorrida durante a renderização.
        const dashboardRevision = await obterRevisaoDashboard(escolaId, feiraAtual._id);

        // --- INÍCIO: PREPARAÇÃO DE DADOS PARA O DASHBOARD GERAL (TODAS AS ABAS) ---
        // Todas as buscas agora incluem o filtro 'escolaId: escolaId'
        const projetosFetched = feiraAtual ? await Projeto.find({ feira: feiraAtual._id, escolaId: escolaId }).populate('categoria').populate('criterios').lean() : []; // USANDO escolaId AQUI
        const categoriasFetched = feiraAtual ? await Categoria.find({ feira: feiraAtual._id, escolaId: escolaId }).lean() : []; // USANDO escolaId AQUI
        const criteriosOficiais = feiraAtual ? await Criterio.find({ feira: feiraAtual._id, escolaId: escolaId }).lean() : []; // USANDO escolaId AQUI
        const avaliadoresFetched = feiraAtual ? await Avaliador.find({ feira: feiraAtual._id, escolaId: escolaId }).populate('projetosAtribuidos').lean() : []; // USANDO escolaId AQUI
        const avaliacoesFetched = feiraAtual ? await Avaliacao.find({ feira: feiraAtual._id, escolaId: escolaId, status: { $ne: 'anulada' } }).lean() : [];
        const avaliacoesHistorico = feiraAtual ? await Avaliacao.find({ feira: feiraAtual._id, escolaId: escolaId }).populate('avaliador').populate('projeto').sort({ createdAt: -1 }).lean(): [];

        let projetosPorCategoria = {};
        if (feiraAtual && projetosFetched) {
            projetosFetched.forEach(p => {
                const categoriaNome = p.categoria ? p.categoria.nome : 'Sem Categoria';
                if (!projetosPorCategoria[categoriaNome]) {
                    projetosPorCategoria[categoriaNome] = [];
                }
                projetosPorCategoria[categoriaNome].push(p);
            });
        }

        let avaliacoesPorAvaliadorCount = {};
        if (feiraAtual && avaliadoresFetched) {
            avaliadoresFetched.forEach(av => {
                const avaliacoesFeitas = avaliacoesFetched.filter(a => String(a.avaliador) === String(av._id)).length;
                avaliacoesPorAvaliadorCount[av.nome] = avaliacoesFeitas;
            });
        }

        let mediaAvaliacaoPorCriterio = {};
        if (feiraAtual && avaliacoesFetched.length > 0) {
            const criteriosMap = {};
            avaliacoesFetched.forEach(avaliacao => {
                const notasArray = avaliacao.notas || avaliacao.itens;
                if (notasArray && Array.isArray(notasArray)) {
                    notasArray.forEach(item => {
                        if (item.criterio && item.nota !== undefined && item.nota !== null) {
                            const criterioId = String(item.criterio);
                            if (!criteriosMap[criterioId]) {
                                criteriosMap[criterioId] = { sum: 0, count: 0 };
                            }
                            criteriosMap[criterioId].sum += parseFloat(item.nota);
                            criteriosMap[criterioId].count++;
                        }
                    });
                }
            });

            for (const id in criteriosMap) {
                const criterio = criteriosOficiais.find(c => String(c._id) === id);
                if (criterio) {
                    mediaAvaliacaoPorCriterio[criterio.nome] = criteriosMap[id].sum / criteriosMap[id].count;
                }
            }
        }

        let statusProjetosCount = {
            'Não Avaliado': 0,
            'Em avaliação': 0,
            'Avaliado': 0
        };
        // Métricas para o Dashboard Geral
        let totalProjetos = 0;
        let totalAvaliadores = 0;
        let projetosAvaliadosCompletosCount = 0;
        let projetosPendentesAvaliacaoCount = 0;
        let mediaGeralAvaliacoes = 'N/A';

        if (feiraAtual) {
            totalProjetos = await Projeto.countDocuments({ feira: feiraAtual._id, escolaId: escolaId }); // USANDO escolaId AQUI
            totalAvaliadores = await Avaliador.countDocuments({ feira: feiraAtual._id, escolaId: escolaId }); // USANDO escolaId AQUI

            let totalNotasGerais = 0;
            let countNotasGerais = 0;

            for (const projeto of projetosFetched) {
                const avaliacoesDoProjeto = avaliacoesFetched.filter(a => a.projeto && String(a.projeto) === String(projeto._id));
                const numAvaliadoresAtribuidos = avaliadoresFetched.filter(av => av.projetosAtribuidos && av.projetosAtribuidos.some(pa => String(pa) === String(projeto._id))).length;

                let criteriosAvaliadosSet = new Set();
                if (avaliacoesDoProjeto && Array.isArray(avaliacoesDoProjeto)) {
                    avaliacoesDoProjeto.forEach(avaliacao => {
                        const notasArray = avaliacao.notas || avaliacao.itens;
                        if (notasArray && Array.isArray(notasArray)) {
                            notasArray.forEach(item => {
                                const nota = Number(item.nota);
                                if (item.criterio && item.nota !== undefined && item.nota !== null &&
                                    item.nota !== '' && Number.isFinite(nota) && nota >= 5 && nota <= 10) {
                                    criteriosAvaliadosSet.add(String(item.criterio));
                                    totalNotasGerais += nota;
                                    countNotasGerais++;
                                }
                            });
                        }
                    });
                }
                const criteriosDoProjeto = projeto.criterios ? projeto.criterios.length : 0;

                projeto.avaliacoesFeitas = avaliacoesDoProjeto.length;
                projeto.totalAvaliadores = numAvaliadoresAtribuidos;
                projeto.criteriosAvaliadosCount = criteriosAvaliadosSet.size;
                projeto.totalCriterios = criteriosDoProjeto;

                if (projeto.avaliacoesFeitas === 0) {
                    projeto.statusAvaliacao = 'Não Avaliado';
                    statusProjetosCount['Não Avaliado']++;
                } else if (projeto.avaliacoesFeitas < numAvaliadoresAtribuidos || criteriosAvaliadosSet.size < criteriosDoProjeto) {
                    projeto.statusAvaliacao = 'Em avaliação';
                    statusProjetosCount['Em avaliação']++;
                    projetosPendentesAvaliacaoCount++;
                } else {
                    projeto.statusAvaliacao = 'Avaliado';
                    statusProjetosCount['Avaliado']++;
                    projetosAvaliadosCompletosCount++;
                }

                let totalNotaPonderada = 0;
                let totalPeso = 0;

                if (projeto.criterios && Array.isArray(projeto.criterios)) {
                    for (const criterioProjeto of projeto.criterios) {
                        const avaliacoesDoCriterio = avaliacoesDoProjeto.flatMap(avaliacao => {
                            const notasArray = avaliacao.notas || avaliacao.itens;
                            return (notasArray && Array.isArray(notasArray)) ? notasArray.filter(item => {
                                const nota = Number(item.nota);
                                return String(item.criterio) === String(criterioProjeto._id) &&
                                    item.nota !== undefined && item.nota !== null && item.nota !== '' &&
                                    Number.isFinite(nota) && nota >= 5 && nota <= 10;
                            }) : [];
                        });

                        if (avaliacoesDoCriterio.length > 0) {
                            const sumNotasCriterio = avaliacoesDoCriterio.reduce((acc, curr) => acc + Number(curr.nota), 0);
                            const mediaCriterio = sumNotasCriterio / avaliacoesDoCriterio.length;
                            const pesoCriterio = Number(criterioProjeto.peso);
                            if (Number.isFinite(pesoCriterio) && pesoCriterio > 0) {
                                totalNotaPonderada += mediaCriterio * pesoCriterio;
                                totalPeso += pesoCriterio;
                            }
                        }
                    }
                }
                projeto.notaFinal = totalPeso > 0 ? parseFloat(totalNotaPonderada / totalPeso).toFixed(2) : '0';
            }

            if (countNotasGerais > 0) {
                mediaGeralAvaliacoes = parseFloat(totalNotasGerais / countNotasGerais).toFixed(2);
            }
        }

       // ============================================================
// PREPARAR RELATÓRIO FINAL POR PROJETO - DASHBOARD GERAL
// ============================================================
//
// Regra:
// - usar somente projeto.criterios;
// - ignorar critérios antigos/indevidos das avaliações;
// - calcular média de cada critério entre os avaliadores;
// - manter a nota final já calculada no projeto;
// - desempatar somente por critérios pertencentes aos projetos.
// ============================================================

const relatorioFinalPorProjeto = {};

for (const projeto of projetosFetched) {

    const categoriaNome =
        projeto.categoria
            ? projeto.categoria.nome
            : 'Sem Categoria';

    if (!relatorioFinalPorProjeto[categoriaNome]) {
        relatorioFinalPorProjeto[categoriaNome] = [];
    }


    // --------------------------------------------------------
    // CRITÉRIOS DO PRÓPRIO PROJETO
    // --------------------------------------------------------

    const criteriosDoProjeto =
        Array.isArray(projeto.criterios)
            ? projeto.criterios
            : [];


    const idsCriteriosProjeto =
        new Set(
            criteriosDoProjeto.map(criterio =>
                String(criterio._id || criterio)
            )
        );


    // --------------------------------------------------------
    // AVALIAÇÕES DESTE PROJETO
    // --------------------------------------------------------

    const avaliacoesDoProjeto =
        avaliacoesFetched.filter(avaliacao =>
            avaliacao.projeto &&
            String(avaliacao.projeto) === String(projeto._id)
        );


    // --------------------------------------------------------
    // MÉDIA DE CADA CRITÉRIO DO PROJETO
    // --------------------------------------------------------

    const mediasCriteriosProjeto = {};


    for (const criterio of criteriosDoProjeto) {

        const criterioId =
            String(criterio._id || criterio);


        const notas = [];


        for (const avaliacao of avaliacoesDoProjeto) {

            const itens =
                Array.isArray(avaliacao.itens)
                    ? avaliacao.itens
                    : [];


            for (const item of itens) {

                if (
                    !item.criterio ||
                    String(item.criterio) !== criterioId
                ) {
                    continue;
                }


                const nota = Number(item.nota);


                if (
                    item.nota !== undefined &&
                    item.nota !== null &&
                    item.nota !== '' &&
                    !Number.isNaN(nota) &&
                    nota >= 5 &&
                    nota <= 10
                ) {
                    notas.push(nota);
                }
            }
        }


        if (notas.length > 0) {

            const soma =
                notas.reduce(
                    (acc, nota) =>
                        acc + nota,
                    0
                );


            const media =
                soma / notas.length;


            mediasCriteriosProjeto[
                criterioId
            ] = media.toFixed(2);

        } else {

            mediasCriteriosProjeto[
                criterioId
            ] = 'N/A';
        }
    }


    // --------------------------------------------------------
    // INSERIR PROJETO NA CATEGORIA
    // --------------------------------------------------------

    relatorioFinalPorProjeto[
    categoriaNome
].push({

    _id:
        projeto._id,

    titulo:
        projeto.titulo,

    numeroEstande:
        projeto.numeroEstande ?? null,

    categoria:
        projeto.categoria,

    criterios:
        criteriosDoProjeto,

    criteriosIds:
        Array.from(
            idsCriteriosProjeto
        ),

    numAvaliacoes:
        projeto.avaliacoesFeitas,

    totalAvaliadores:
        projeto.totalAvaliadores,

    statusAvaliacao:
        projeto.statusAvaliacao,

    mediasCriterios:
        mediasCriteriosProjeto,

    mediaGeral:
        projeto.notaFinal,

    notaFinal:
        projeto.notaFinal
});
}


// ============================================================
// ORDENAR PROJETOS DENTRO DE CADA CATEGORIA
// ============================================================
//
// 1. Maior nota final.
// 2. Em empate, critérios definidos por ordemDesempate.
// 3. Um critério somente desempata se pertencer aos DOIS
//    projetos comparados.
// ============================================================

for (const categoria in relatorioFinalPorProjeto) {

    relatorioFinalPorProjeto[
        categoria
    ].sort((a, b) => {

        // ----------------------------------------------------
        // 1. NOTA FINAL
        // ----------------------------------------------------

        const notaA =
            parseFloat(a.mediaGeral);

        const notaB =
            parseFloat(b.mediaGeral);


        if (
            isNaN(notaA) &&
            isNaN(notaB)
        ) {
            return 0;
        }


        if (isNaN(notaA)) {
            return 1;
        }


        if (isNaN(notaB)) {
            return -1;
        }


        if (notaB !== notaA) {
            return notaB - notaA;
        }


        // ----------------------------------------------------
        // 2. CRITÉRIOS DE DESEMPATE
        // ----------------------------------------------------

        const idsA =
            new Set(
                Array.isArray(a.criterios)
                    ? a.criterios.map(
                        criterio =>
                            String(
                                criterio._id ||
                                criterio
                            )
                    )
                    : []
            );


        const idsB =
            new Set(
                Array.isArray(b.criterios)
                    ? b.criterios.map(
                        criterio =>
                            String(
                                criterio._id ||
                                criterio
                            )
                    )
                    : []
            );


        const criteriosDesempate =
            criteriosOficiais
                .filter(
                    criterio =>
                        Number(
                            criterio.ordemDesempate
                        ) > 0
                )
                .sort(
                    (x, y) =>
                        Number(
                            x.ordemDesempate
                        ) -
                        Number(
                            y.ordemDesempate
                        )
                );


        for (
            const criterio
            of criteriosDesempate
        ) {

            const criterioId =
                String(criterio._id);


            // Só compara se o critério pertence
            // aos dois projetos.
            if (
                !idsA.has(criterioId) ||
                !idsB.has(criterioId)
            ) {
                continue;
            }


            const notaCriterioA =
                parseFloat(
                    a.mediasCriterios[
                        criterioId
                    ]
                );


            const notaCriterioB =
                parseFloat(
                    b.mediasCriterios[
                        criterioId
                    ]
                );


            if (
                !isNaN(notaCriterioA) &&
                !isNaN(notaCriterioB) &&
                notaCriterioA !==
                    notaCriterioB
            ) {

                return (
                    notaCriterioB -
                    notaCriterioA
                );
            }
        }


        return 0;
    });
}
        // --- FIM: PREPARAÇÃO DE DADOS PARA O DASHBOARD GERAL ---

        const activeTab = req.query.tab || 'dashboard-geral';
        const preCadastros = await PreCadastroAvaliador.find({
  feiraId: feiraAtual._id,
  status: 'pendente'
}).lean();

// Linha do tempo: o progresso é calculado com os dados reais da feira selecionada.
const etapasProgressoFeira = [
  {
    titulo: 'Dados da feira',
    descricao: 'Nome e período de realização',
    concluida: Boolean(feiraAtual.nome && feiraAtual.inicioFeira && feiraAtual.fimFeira)
  },
  {
    titulo: 'Categorias',
    descricao: `${categoriasFetched.length} categoria(s) cadastrada(s)`,
    concluida: categoriasFetched.length > 0
  },
  {
    titulo: 'Critérios de avaliação',
    descricao: `${criteriosOficiais.length} critério(s) configurado(s)`,
    concluida: criteriosOficiais.length > 0
  },
  {
    titulo: 'Projetos',
    descricao: `${projetosFetched.length} projeto(s) inscrito(s)`,
    concluida: projetosFetched.length > 0
  },
  {
    titulo: 'Avaliadores',
    descricao: `${avaliadoresFetched.length} avaliador(es) cadastrado(s)`,
    concluida: avaliadoresFetched.length > 0
  },
  {
    titulo: 'Avaliações e resultados',
    descricao: projetosFetched.length
      ? `${projetosAvaliadosCompletosCount} de ${projetosFetched.length} projeto(s) com avaliação concluída`
      : 'Aguardando o cadastro de projetos',
    concluida: projetosFetched.length > 0 &&
      projetosAvaliadosCompletosCount === projetosFetched.length
  }
];
const etapasConcluidas = etapasProgressoFeira.filter(etapa => etapa.concluida).length;
const progressoFeira = {
  etapas: etapasProgressoFeira,
  concluidas: etapasConcluidas,
  total: etapasProgressoFeira.length,
  percentual: Math.round((etapasConcluidas / etapasProgressoFeira.length) * 100)
};

const mensagens = await Mensagem.find({ autorId: req.session.adminEscola.id })
  .sort({ dataEnvio: -1 })
  .lean();

        // Renderiza o dashboard principal e passa TODOS os dados necessários para as abas
        res.render('admin/dashboard', {
  titulo: 'Dashboard Admin',
  layout: false,
  usuarioLogado: req.session.adminEscola,
  activeTab: activeTab,
  feiras,

  feiraAtual: feiraAtual ? feiraAtual.toObject() : null,
  dashboardRevision,
  progressoFeira,
  projetos: projetosFetched,
  categorias: categoriasFetched,
  criterios: criteriosOficiais,
  avaliadores: avaliadoresFetched,
  avaliacoes: avaliacoesFetched,
  avaliacoesHistorico,
  projetosPorCategoria,
  avaliacoesPorAvaliadorCount,
  mediaAvaliacaoPorCriterio,
  statusProjetosCount,
  escola,
  totalProjetos,
  totalAvaliadores,
  projetosAvaliadosCompletosCount,
  projetosPendentesAvaliacaoCount,
  mediaGeralAvaliacoes,
  relatorioFinalPorProjeto,
  formatarDatasParaInput: formatarDataParaInput,
  preCadastros,
  camposExtras: [],
  mensagens
});


    } catch (error) {
        console.error('Erro ao carregar dashboard do admin:', error);
        // Verifica se os headers já foram enviados antes de tentar renderizar uma página de erro
        if (!res.headersSent) {
            req.flash('error_msg', 'Erro ao carregar o dashboard. Detalhes: ' + error.message); // Melhorar mensagem de erro
            res.redirect('/admin/login');
        }
    }
});

// ===========================================
// ROTAS CRUD - PROJETOS
// ===========================================

// Criar Projeto (POST)
router.post('/projetos', verificarAdminEscola, uploadPdf.single('relatorioPdf'), validarTokenCsrf, async (req, res) => {
  try {
    const {
      titulo,
      descricao,
      turma,
      alunos,
      categoria,
      criterios,
      orientador,
      coorientador,
      numeroEstande
        } = req.body;
    const adminEscolaId = req.session.adminEscola.escolaId;

    const feira = await Feira.findOne({ status: 'ativa', escolaId: adminEscolaId });
    if (!feira) {
      req.flash('error_msg', 'Nenhuma feira ativa encontrada para esta escola.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }

    // Categoria e critérios precisam pertencer à mesma escola e feira do projeto.
    let categoriaValidada = null;
    if (categoria) {
      if (!mongoose.Types.ObjectId.isValid(categoria)) {
        req.flash('error_msg', 'Categoria inválida.');
        return res.redirect('/admin/dashboard?tab=projetos');
      }
      const categoriaEncontrada = await Categoria.findOne({
        _id: categoria, escolaId: adminEscolaId, feira: feira._id
      }).select('_id').lean();
      if (!categoriaEncontrada) {
        req.flash('error_msg', 'A categoria selecionada não pertence à feira atual.');
        return res.redirect('/admin/dashboard?tab=projetos');
      }
      categoriaValidada = categoriaEncontrada._id;
    }
    const criteriosRecebidos = Array.isArray(criterios) ? criterios : (criterios ? [criterios] : []);
    const criteriosIds = [...new Set(criteriosRecebidos.filter(Boolean).map(id => String(id).trim()))];
    if (criteriosIds.some(id => !mongoose.Types.ObjectId.isValid(id))) {
      req.flash('error_msg', 'Um ou mais critérios selecionados são inválidos.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }
    const criteriosEncontrados = criteriosIds.length
      ? await Criterio.find({ _id: { $in: criteriosIds }, escolaId: adminEscolaId, feira: feira._id }).select('_id').lean()
      : [];
    if (criteriosEncontrados.length !== criteriosIds.length) {
      req.flash('error_msg', 'Um ou mais critérios não pertencem à feira atual.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }
    const criteriosValidados = criteriosEncontrados.map(item => item._id);

    const relatorioUrl = req.file ? req.file.path : null;

    const novoProjeto = new Projeto({
      titulo,
      descricao,
      turma,
      numeroEstande:
        numeroEstande !== undefined &&
        numeroEstande !== null &&
        String(numeroEstande).trim() !== ''
          ? Number(numeroEstande)
          : null,
      alunos: typeof alunos === 'string'
    ? alunos.split('\n').map(a => a.trim()).filter(Boolean)
    : [],
      criterios: criteriosValidados,
          categoria: categoriaValidada,
          escolaId: adminEscolaId,
          feira: feira._id,
          orientador,
          coorientador,
          relatorioPdf: relatorioUrl
            });

    await novoProjeto.save();
    req.flash('success_msg', 'Projeto criado com sucesso!');
  } catch (err) {
    console.error('Erro ao criar projeto:', err);
    req.flash('error_msg', 'Erro ao criar projeto: ' + err.message);
  }

  res.redirect('/admin/dashboard?tab=projetos');
});

// Editar Projeto (PUT)
router.post('/projetos/:id/editar', verificarAdminEscola, uploadPdf.single('relatorioPdf'), validarTokenCsrf, async (req, res) => {
  const { id } = req.params;
  const {   titulo,   descricao,   categoria,   turma,   alunos,   criterios,   orientador,   coorientador,   numeroEstande } = req.body;
  const adminEscolaId = req.session.adminEscola.escolaId;

  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    req.flash('error_msg', 'ID do projeto inválido para edição.');
    return res.redirect('/admin/dashboard?tab=projetos');
  }

  try {
    const updateData = {
  titulo,
  descricao,
  categoria,
  turma,

  numeroEstande:
    numeroEstande !== undefined &&
    numeroEstande !== null &&
    String(numeroEstande).trim() !== ''
      ? Number(numeroEstande)
      : null,

  orientador,
  coorientador,

  alunos: typeof alunos === 'string'
    ? alunos.split('\n').map(a => a.trim()).filter(Boolean)
    : Array.isArray(alunos)
      ? alunos
      : [],

  criterios: Array.isArray(criterios)
    ? criterios.filter(Boolean)
    : (criterios ? [criterios].filter(Boolean) : [])
};

    // Recuperar o projeto anterior para preservar e, se necessário,
    // excluir seu PDF somente depois da atualização bem-sucedida.
    const projetoAnterior = await Projeto.findOne({
      _id: id,
      escolaId: adminEscolaId
    });

    if (!projetoAnterior) {
      req.flash('error_msg', 'Projeto não encontrado ou você não tem permissão para editá-lo.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }

    // Preserva a feira original do projeto e rejeita referências externas.
    let categoriaValidada = null;
    if (categoria) {
      if (!mongoose.Types.ObjectId.isValid(categoria)) {
        req.flash('error_msg', 'Categoria inválida.');
        return res.redirect('/admin/dashboard?tab=projetos');
      }
      const categoriaEncontrada = await Categoria.findOne({
        _id: categoria, escolaId: adminEscolaId, feira: projetoAnterior.feira
      }).select('_id').lean();
      if (!categoriaEncontrada) {
        req.flash('error_msg', 'A categoria selecionada não pertence à feira deste projeto.');
        return res.redirect('/admin/dashboard?tab=projetos');
      }
      categoriaValidada = categoriaEncontrada._id;
    }
    const criteriosRecebidos = Array.isArray(criterios) ? criterios : (criterios ? [criterios] : []);
    const criteriosIds = [...new Set(criteriosRecebidos.filter(Boolean).map(id => String(id).trim()))];
    if (criteriosIds.some(id => !mongoose.Types.ObjectId.isValid(id))) {
      req.flash('error_msg', 'Um ou mais critérios selecionados são inválidos.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }
    const criteriosEncontrados = criteriosIds.length
      ? await Criterio.find({ _id: { $in: criteriosIds }, escolaId: adminEscolaId, feira: projetoAnterior.feira }).select('_id').lean()
      : [];
    if (criteriosEncontrados.length !== criteriosIds.length) {
      req.flash('error_msg', 'Um ou mais critérios não pertencem à feira deste projeto.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }
    updateData.categoria = categoriaValidada;
    updateData.criterios = criteriosEncontrados.map(item => item._id);

    const pdfAntigo = projetoAnterior.relatorioPdf;

    if (req.file) {
      updateData.relatorioPdf = req.file.secure_url || req.file.path || req.file.url;
    }

    const updatedProjeto = await Projeto.findOneAndUpdate(
      { _id: id, escolaId: adminEscolaId },
      updateData,
      { new: true }
    );

    if (!updatedProjeto) {
      req.flash('error_msg', 'Projeto não encontrado ou você não tem permissão para editá-lo.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }

    // Excluir o PDF anterior somente após confirmar a atualização.
    if (req.file && pdfAntigo && pdfAntigo !== updatedProjeto.relatorioPdf) {
      const publicIdAntigo = getCloudinaryPublicId(pdfAntigo);

      if (publicIdAntigo) {
        try {
          await cloudinary.uploader.destroy(publicIdAntigo, {
            resource_type: 'raw'
          });
        } catch (cloudinaryError) {
          console.error('Erro ao excluir PDF antigo do Cloudinary:', cloudinaryError);
        }
      }
    }

    req.flash('success_msg', 'Projeto atualizado com sucesso!');
  } catch (err) {
    console.error('Erro ao atualizar projeto:', err);
    req.flash('error_msg', 'Erro ao atualizar projeto. Detalhes: ' + err.message);
  }

  res.redirect('/admin/dashboard?tab=projetos');
});

// Excluir Projeto (DELETE)
router.delete('/projetos/:id', verificarAdminEscola, async (req, res) => {
  const { id } = req.params;
  const adminEscolaId = req.session.adminEscola.escolaId;

  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    req.flash('error_msg', 'ID do projeto inválido para exclusão.');
    return res.redirect('/admin/dashboard?tab=projetos');
  }

  try {
    const projetoParaExcluir = await Projeto.findOne({ _id: id, escolaId: adminEscolaId });
    if (!projetoParaExcluir) {
      req.flash('error_msg', 'Projeto não encontrado ou você não tem permissão para excluí-lo.');
      return res.redirect('/admin/dashboard?tab=projetos');
    }

    // Remover relatório PDF do Cloudinary, se existir
    if (projetoParaExcluir.relatorioPdf) {
      const publicId = getCloudinaryPublicId(projetoParaExcluir.relatorioPdf);
      if (publicId) {
        await cloudinary.uploader.destroy(publicId, { resource_type: 'raw' });
      }
    }

    await Avaliacao.deleteMany({ projeto: id, escolaId: adminEscolaId });
    await Projeto.deleteOne({ _id: id, escolaId: adminEscolaId });

    req.flash('success_msg', 'Projeto e suas avaliações excluídos com sucesso!');
  } catch (err) {
    console.error('Erro ao excluir projeto:', err);
    req.flash('error_msg', 'Erro ao excluir projeto. Detalhes: ' + err.message);
  }

  res.redirect('/admin/dashboard?tab=projetos');
});

// ===========================================
// ROTAS CRUD - AVALIADORES
// ===========================================

// Adicionar Avaliador (POST)

// Aprovar pré-cadastro de avaliador
router.post('/avaliadores', verificarAdminEscola, async (req, res) => {
  const { nome, email, projetosAtribuidos } = req.body;
  const escolaId = req.session.adminEscola.escolaId;

  try {
    const feira = await Feira.findOne({ status: 'ativa', escolaId });
    if (!feira) {
      req.flash('error_msg', 'Nenhuma feira ativa encontrada para a escola.');
      return res.redirect('/admin/dashboard?tab=avaliadores');
    }

    const emailExistente = await Avaliador.findOne({ email, escolaId, feira: feira._id });
    if (emailExistente) {
      req.flash('error_msg', 'Já existe um avaliador com este e-mail cadastrado para sua escola.');
      return res.redirect('/admin/dashboard?tab=avaliadores');
    }

    const pin = await generateUniquePin(6);

    const projetos = Array.isArray(projetosAtribuidos)
      ? projetosAtribuidos.filter(Boolean)
      : projetosAtribuidos
        ? [projetosAtribuidos]
        : [];

    const accessToken = generateAccessToken();
    const novoAvaliador = new Avaliador({
      nome,
      email,
      pinHash: hashPin(pin),
      accessTokenHash: hashAccessToken(accessToken),
      escolaId,
      feira: feira._id,
      projetosAtribuidos: projetos
    });

    const baseUrl = process.env.APP_URL || 'http://localhost:3000';
    const url = `${baseUrl}/avaliador/acesso-direto/${accessToken}`;
    const qrCodeBase64 = await QRCode.toDataURL(url);
    novoAvaliador.qrcode = qrCodeBase64;

    await novoAvaliador.save();

    const fromAddress = process.env.EMAIL_FROM || process.env.EMAIL_SENDER_ADDRESS;

    await sendEmail({
      to: email,
      subject: 'Bem-vindo ao AvaliaFeiras',
      from: fromAddress,
      html: `
        <p>Olá ${nome},</p>
        <p>Você foi cadastrado como avaliador no sistema AvaliaFeiras.</p>
        <p><strong>PIN de acesso:</strong> ${pin}</p>
        <p><strong>Link direto:</strong> <a href="${url}">${url}</a></p>
        <p>Acesse o sistema e utilize seu PIN ou escaneie o QR Code abaixo para avaliar os projetos atribuídos.</p>
        <p style="text-align: center;">
          <img src="${qrCodeBase64}" alt="QR Code de acesso" style="height: 200px; width: 200px;"/>
        </p>
      `
    });

    req.flash('success_msg', 'Avaliador cadastrado e e-mail enviado com sucesso.');
  } catch (err) {
    console.error('Erro ao cadastrar avaliador:', err);
    req.flash('error_msg', 'Erro ao cadastrar avaliador. Detalhes: ' + err.message);
  }

  res.redirect('/admin/dashboard?tab=avaliadores');
});

router.put('/avaliadores/:id', verificarAdminEscola, async (req, res) => {

  const { id } = req.params;
  const ativo = req.body.ativo === 'on';
  const { nome, email, projetosAtribuidos } = req.body;
  const escolaId = req.session.adminEscola.escolaId;


  // ============================================================
  // VALIDAR ID
  // ============================================================

  if (
    !id ||
    !mongoose.Types.ObjectId.isValid(id)
  ) {

    req.flash(
      'error_msg',
      'ID do avaliador inválido para edição.'
    );

    return res.redirect(
      '/admin/dashboard?tab=avaliadores'
    );
  }


  try {

    // ==========================================================
    // BUSCAR AVALIADOR ATUAL
    // ==========================================================

    const avaliadorAtual =
      await Avaliador.findOne({
        _id: id,
        escolaId
      });

    if (!avaliadorAtual) {

      req.flash(
        'error_msg',
        'Avaliador não encontrado ou não pertence à sua escola.'
      );

      return res.redirect(
        '/admin/dashboard?tab=avaliadores'
      );
    }


    // ==========================================================
    // NORMALIZAR NOVA LISTA DE PROJETOS
    // ==========================================================

    const projetosRecebidos =
      Array.isArray(projetosAtribuidos)
        ? projetosAtribuidos
        : projetosAtribuidos
          ? [projetosAtribuidos]
          : [];

    // Normalizar, validar e remover IDs repetidos antes de consultar o banco.
    const projetos = [...new Set(projetosRecebidos
      .filter(Boolean)
      .map(projetoId => String(projetoId).trim()))];

    if (projetos.some(projetoId => !mongoose.Types.ObjectId.isValid(projetoId))) {
      req.flash('error_msg', 'Um ou mais projetos selecionados são inválidos.');
      return res.redirect('/admin/dashboard?tab=avaliadores');
    }

    // Um avaliador só pode receber projetos da mesma escola e da mesma feira.
    const projetosPermitidos = await Projeto.find({
      _id: { $in: projetos },
      escolaId,
      feira: avaliadorAtual.feira
    }).select('_id').lean();

    if (projetosPermitidos.length !== projetos.length) {
      req.flash(
        'error_msg',
        'Um ou mais projetos selecionados não pertencem à feira deste avaliador.'
      );
      return res.redirect('/admin/dashboard?tab=avaliadores');
    }


    // ==========================================================
    // IDENTIFICAR PROJETOS QUE ESTÃO SENDO RETIRADOS
    // ==========================================================

    const projetosAtuais =
      Array.isArray(avaliadorAtual.projetosAtribuidos)
        ? avaliadorAtual.projetosAtribuidos.map(
            projetoId => String(projetoId)
          )
        : [];


    const novosProjetos =
      projetos.map(
        projetoId => String(projetoId)
      );


    const projetosRemovidos =
      projetosAtuais.filter(
        projetoId =>
          !novosProjetos.includes(projetoId)
      );


    // ==========================================================
    // VERIFICAR SE ALGUM PROJETO REMOVIDO POSSUI
    // AVALIAÇÃO VÁLIDA
    // ==========================================================
    //
    // Importante:
    //
    // avaliações antigas podem não possuir "status".
    // Por isso usamos $ne: 'anulada'.
    //
    // Assim:
    //
    // - avaliação antiga = válida
    // - status "valida" = válida
    // - status "anulada" = pode remover o projeto
    // ==========================================================

    if (projetosRemovidos.length > 0) {

      const avaliacoesExistentes =
        await Avaliacao.find({
          avaliador: id,

          projeto: {
            $in: projetosRemovidos
          },

          escolaId,

          status: {
            $ne: 'anulada'
          }
        })
        .populate('projeto')
        .lean();


      // ========================================================
      // EXISTE AVALIAÇÃO VÁLIDA:
      // NÃO PERMITIR RETIRAR O PROJETO
      // ========================================================

      if (
        avaliacoesExistentes &&
        avaliacoesExistentes.length > 0
      ) {

        const nomesProjetos =
          avaliacoesExistentes
            .map(avaliacao => {

              if (
                avaliacao.projeto &&
                avaliacao.projeto.titulo
              ) {

                return avaliacao.projeto.titulo;
              }

              return 'Projeto já avaliado';
            })
            .join(', ');


        req.flash(
          'error_msg',
          `Não foi possível retirar o avaliador "${avaliadorAtual.nome}" do(s) projeto(s): ${nomesProjetos}. ` +
          'Existe uma avaliação válida registrada. ' +
          'Se essa avaliação não deve participar dos resultados, anule-a primeiro em Relatórios > Gerenciar Avaliações.'
        );


        return res.redirect(
          '/admin/dashboard?tab=avaliadores'
        );
      }
    }


    // ==========================================================
    // NENHUMA AVALIAÇÃO VÁLIDA IMPEDE A ALTERAÇÃO
    // ==========================================================

    const avaliadorAtualizado =
      await Avaliador.findOneAndUpdate(
        {
          _id: id,
          escolaId
        },
        {
          nome,
          email,
          projetosAtribuidos: projetos,
          ativo
        },
        {
          new: true
        }
      );


    if (!avaliadorAtualizado) {

      req.flash(
        'error_msg',
        'Avaliador não encontrado ou não pertence à sua escola.'
      );

    } else {

      req.flash(
        'success_msg',
        'Avaliador atualizado com sucesso.'
      );
    }
    return res.redirect(
      '/admin/dashboard?tab=avaliadores'
    );
  } catch (err) {

    console.error(
      'Erro ao atualizar avaliador:',
      err
    );
    req.flash(
      'error_msg',
      'Erro ao atualizar avaliador. Detalhes: ' +
      err.message
    );
    return res.redirect(
      '/admin/dashboard?tab=avaliadores'
    );
  }
});

router.post('/avaliadores/:id/excluir', verificarAdminEscola, async (req, res) => {
  const { id } = req.params;
  const escolaId = req.session.adminEscola.escolaId;
  // ============================================================
  // VALIDAR ID
  // ============================================================
  if (
    !id ||
    !mongoose.Types.ObjectId.isValid(id)
  ) {
    req.flash(
      'error_msg',
      'ID do avaliador inválido para exclusão.'
    );
    return res.redirect(
      '/admin/dashboard?tab=avaliadores'
    );
  }
  try {
    // ==========================================================
    // LOCALIZAR O AVALIADOR
    // ==========================================================
    const avaliador =
      await Avaliador.findOne({
        _id: id,
        escolaId
      });
    if (!avaliador) {
      req.flash(
        'error_msg',
        'Avaliador não encontrado ou não pertence à sua escola.'
      );
      return res.redirect(
        '/admin/dashboard?tab=avaliadores'
      );
    }
    // ==========================================================
    // PROTEGER HISTÓRICO DE AVALIAÇÕES
    // ==========================================================
    // Se existe qualquer avaliação vinculada a este avaliador,
    // NÃO permitimos sua exclusão.
    // Isso preserva:
    // - nome do avaliador;
    // - autoria da avaliação;
    // - histórico;
    // - auditoria;
    // - avaliações anuladas.
    // ==========================================================
    const possuiAvaliacao =
      await Avaliacao.exists({
        avaliador: id,
        escolaId
      });
    if (possuiAvaliacao) {
      req.flash(
        'error_msg',
        `O avaliador "${avaliador.nome}" não pode ser excluído porque possui avaliações registradas. ` +
        'Você pode desativá-lo ou remover seus projetos atribuídos sem apagar o histórico.'
      );
      return res.redirect(
        '/admin/dashboard?tab=avaliadores'
      );
    }
    // ==========================================================
    // SEM AVALIAÇÕES: EXCLUSÃO PERMITIDA
    // ==========================================================
    await Avaliador.deleteOne({
      _id: id,
      escolaId
    });
    req.flash(
      'success_msg',
      'Avaliador excluído com sucesso.'
    );
    return res.redirect(
      '/admin/dashboard?tab=avaliadores'
    );
  } catch (err) {
    console.error(
      'Erro ao excluir avaliador:',
      err
    );
    req.flash(
      'error_msg',
      'Erro ao excluir avaliador. Detalhes: ' +
      err.message
    );
    return res.redirect(
      '/admin/dashboard?tab=avaliadores'
    );
  }
});
// ============================================================
// ANULAR / RESTAURAR AVALIAÇÃO
// ============================================================
// IMPORTANTE:
// - A avaliação NÃO é excluída do banco.
// - Apenas recebe status "anulada".
// - Mantemos notas, comentários e todo o histórico.
// - Apenas administradores da própria escola podem alterar.
// ============================================================
// ------------------------------------------------------------
// ANULAR AVALIAÇÃO
// ------------------------------------------------------------
router.post(
  '/avaliacoes/:id/anular',
  verificarAdminEscola,
  async (req, res) => {
    const { id } = req.params;
    const { motivoAnulacao } = req.body;
    const escolaId =
      req.session.adminEscola.escolaId;
    const adminId =
      req.session.adminEscola.id;
    // --------------------------------------------------------
    // VALIDAR ID DA AVALIAÇÃO
    // --------------------------------------------------------
    if (
      !id ||
      !mongoose.Types.ObjectId.isValid(id)
    ) {
      req.flash(
        'error_msg',
        'ID da avaliação inválido.'
      );
      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );
    }
    // --------------------------------------------------------
    // MOTIVO É OBRIGATÓRIO
    // --------------------------------------------------------
    if (
      !motivoAnulacao ||
      !String(motivoAnulacao).trim()
    ) {
      req.flash(
        'error_msg',
        'Informe o motivo da anulação da avaliação.'
      );

      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );
    }

    try {

      // ------------------------------------------------------
      // BUSCAR AVALIAÇÃO
      //
      // O escolaId garante que um administrador nunca possa
      // alterar uma avaliação pertencente a outra escola.
      // ------------------------------------------------------
      const avaliacao =
        await Avaliacao.findOne({
          _id: id,
          escolaId
        });

      if (!avaliacao) {

        req.flash(
          'error_msg',
          'Avaliação não encontrada ou não pertence à sua escola.'
        );

        return res.redirect(
          '/admin/avaliacoes/gerenciar'
        );
      }


      // Confirma que os três vínculos pertencem à mesma escola e feira.
      const [feiraValida, projetoValido, avaliadorValido] = await Promise.all([
        Feira.exists({ _id: avaliacao.feira, escolaId }),
        Projeto.exists({ _id: avaliacao.projeto, escolaId, feira: avaliacao.feira }),
        Avaliador.exists({ _id: avaliacao.avaliador, escolaId, feira: avaliacao.feira })
      ]);

      if (!feiraValida || !projetoValido || !avaliadorValido) {
        req.flash('error_msg', 'A avaliação possui vínculos inconsistentes. Nenhuma alteração foi realizada.');
        return res.redirect('/admin/avaliacoes/gerenciar');
      }

      // Atualização condicional: duas requisições simultâneas não anulam
      // nem sobrescrevem a auditoria uma da outra.
      const avaliacaoAtualizada = await Avaliacao.findOneAndUpdate(
        {
          _id: id,
          escolaId,
          feira: avaliacao.feira,
          projeto: avaliacao.projeto,
          avaliador: avaliacao.avaliador,
          status: { $ne: 'anulada' }
        },
        {
          $set: {
            status: 'anulada',
            anuladaEm: new Date(),
            motivoAnulacao: String(motivoAnulacao).trim(),
            anuladaPor: { tipo: 'Admin', usuarioId: adminId }
          }
        },
        { new: true, runValidators: true }
      );

      if (!avaliacaoAtualizada) {
        req.flash('error_msg', 'A avaliação já foi alterada por outra operação. Atualize a página e tente novamente.');
        return res.redirect('/admin/avaliacoes/gerenciar');
      }


      console.log(
        `Avaliação ${avaliacao._id} anulada pelo Admin ${adminId}.`
      );


      req.flash(
        'success_msg',
        'Avaliação anulada com sucesso. O registro foi mantido no histórico.'
      );

      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );


    } catch (err) {

      console.error(
        'Erro ao anular avaliação:',
        err
      );

      req.flash(
        'error_msg',
        'Erro ao anular avaliação. Detalhes: ' +
        err.message
      );

      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );
    }
  }
);


// ------------------------------------------------------------
// RESTAURAR AVALIAÇÃO ANULADA
// ------------------------------------------------------------
router.post(
  '/avaliacoes/:id/restaurar',
  verificarAdminEscola,
  async (req, res) => {

    const { id } =
      req.params;

    const escolaId =
      req.session.adminEscola.escolaId;


    // --------------------------------------------------------
    // VALIDAR ID
    // --------------------------------------------------------
    if (
      !id ||
      !mongoose.Types.ObjectId.isValid(id)
    ) {

      req.flash(
        'error_msg',
        'ID da avaliação inválido.'
      );

      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );
    }


    try {

      // ------------------------------------------------------
      // BUSCAR AVALIAÇÃO DA PRÓPRIA ESCOLA
      // ------------------------------------------------------
      const avaliacao =
        await Avaliacao.findOne({
          _id: id,
          escolaId
        });


      if (!avaliacao) {

        req.flash(
          'error_msg',
          'Avaliação não encontrada ou não pertence à sua escola.'
        );

        return res.redirect(
          '/admin/avaliacoes/gerenciar'
        );
      }


      // ------------------------------------------------------
      // VERIFICAR SE REALMENTE ESTÁ ANULADA
      // ------------------------------------------------------
      if (avaliacao.status !== 'anulada') {

        req.flash(
          'error_msg',
          'Esta avaliação não está anulada.'
        );

        return res.redirect(
          '/admin/avaliacoes/gerenciar'
        );
      }


      // Antes de restaurar, confirma que feira, projeto e avaliador
      // continuam vinculados à escola e à mesma feira da avaliação.
      const [feiraValida, projetoValido, avaliadorValido] = await Promise.all([
        Feira.exists({ _id: avaliacao.feira, escolaId }),
        Projeto.exists({ _id: avaliacao.projeto, escolaId, feira: avaliacao.feira }),
        Avaliador.exists({ _id: avaliacao.avaliador, escolaId, feira: avaliacao.feira })
      ]);

      if (!feiraValida || !projetoValido || !avaliadorValido) {
        req.flash('error_msg', 'A avaliação possui vínculos inconsistentes. Não é possível restaurá-la.');
        return res.redirect('/admin/avaliacoes/gerenciar');
      }

      // A restauração também é condicional para evitar concorrência.
      const avaliacaoRestaurada = await Avaliacao.findOneAndUpdate(
        {
          _id: id,
          escolaId,
          feira: avaliacao.feira,
          projeto: avaliacao.projeto,
          avaliador: avaliacao.avaliador,
          status: 'anulada'
        },
        {
          $set: { status: 'valida' },
          $unset: { anuladaEm: 1, motivoAnulacao: 1, anuladaPor: 1 }
        },
        { new: true, runValidators: true }
      );

      if (!avaliacaoRestaurada) {
        req.flash('error_msg', 'A avaliação já foi alterada por outra operação. Atualize a página e tente novamente.');
        return res.redirect('/admin/avaliacoes/gerenciar');
      }


      console.log(
        `Avaliação ${avaliacao._id} restaurada.`
      );


      req.flash(
        'success_msg',
        'Avaliação restaurada com sucesso e voltou a ser considerada válida.'
      );

      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );


    } catch (err) {

      console.error(
        'Erro ao restaurar avaliação:',
        err
      );

      req.flash(
        'error_msg',
        'Erro ao restaurar avaliação. Detalhes: ' +
        err.message
      );

      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );
    }
  }
);

// ============================================================
// GERENCIAR AVALIAÇÕES - TELA PRINCIPAL
// ============================================================
//
// Esta rota:
// - lista avaliações da feira atual;
// - inclui válidas e anuladas;
// - permite filtrar por avaliador;
// - permite filtrar por projeto;
// - permite filtrar por status;
// - mantém o histórico completo.
// ============================================================

router.get(
  '/avaliacoes/gerenciar',
  verificarAdminEscola,
  async (req, res) => {

    try {

      const escolaId =
        req.session.adminEscola.escolaId;

      // --------------------------------------------------------
      // FILTROS RECEBIDOS PELA URL
      // --------------------------------------------------------

      const {
        avaliadorId,
        projetoId,
        status
      } = req.query;


      // --------------------------------------------------------
      // BUSCAR FEIRA ATIVA DA ESCOLA
      // --------------------------------------------------------

      const feiraAtual =
        await Feira.findOne({
          status: 'ativa',
          escolaId
        }).lean();


      if (!feiraAtual) {

        req.flash(
          'error_msg',
          'Nenhuma feira ativa encontrada para gerenciar avaliações.'
        );

        return res.redirect(
          '/admin/avaliacoes/gerenciar'
        );
      }


      // --------------------------------------------------------
      // MONTAR FILTRO DAS AVALIAÇÕES
      // --------------------------------------------------------

      const filtroAvaliacoes = {
        feira: feiraAtual._id,
        escolaId
      };


      // --------------------------------------------------------
      // FILTRAR POR AVALIADOR
      // --------------------------------------------------------

      if (
        avaliadorId &&
        mongoose.Types.ObjectId.isValid(avaliadorId)
      ) {

        filtroAvaliacoes.avaliador =
          avaliadorId;
      }


      // --------------------------------------------------------
      // FILTRAR POR PROJETO
      // --------------------------------------------------------

      if (
        projetoId &&
        mongoose.Types.ObjectId.isValid(projetoId)
      ) {

        filtroAvaliacoes.projeto =
          projetoId;
      }


      // --------------------------------------------------------
      // FILTRAR POR STATUS
      // --------------------------------------------------------
      //
      // "valida":
      // também inclui avaliações antigas sem campo status.
      //
      // "anulada":
      // somente avaliações explicitamente anuladas.
      // --------------------------------------------------------

      if (status === 'anulada') {

        filtroAvaliacoes.status =
          'anulada';

      } else if (status === 'valida') {

        filtroAvaliacoes.status = {
          $ne: 'anulada'
        };
      }


      // --------------------------------------------------------
      // BUSCAR AVALIAÇÕES
      // --------------------------------------------------------

      const avaliacoes =
        await Avaliacao.find(
          filtroAvaliacoes
        )
          .populate('avaliador')
          .populate('projeto')
          .sort({
            createdAt: -1
          })
          .lean();


      // --------------------------------------------------------
      // BUSCAR AVALIADORES PARA O FILTRO
      // --------------------------------------------------------

      const avaliadores =
        await Avaliador.find({
          feira: feiraAtual._id,
          escolaId
        })
          .sort({
            nome: 1
          })
          .lean();


      // --------------------------------------------------------
      // BUSCAR PROJETOS PARA O FILTRO
      // --------------------------------------------------------

      const projetos =
        await Projeto.find({
          feira: feiraAtual._id,
          escolaId
        })
          .sort({
            numeroEstande: 1,
            titulo: 1
          })
          .lean();


      // --------------------------------------------------------
      // CONTADORES
      // --------------------------------------------------------

      const totalAvaliacoes =
        await Avaliacao.countDocuments({
          feira: feiraAtual._id,
          escolaId
        });


      const totalAnuladas =
        await Avaliacao.countDocuments({
          feira: feiraAtual._id,
          escolaId,
          status: 'anulada'
        });


      const totalValidas =
        totalAvaliacoes -
        totalAnuladas;


      // --------------------------------------------------------
      // RENDER
      // --------------------------------------------------------

      return res.render(
        'admin/avaliacoes/gerenciar',
        {

          titulo:
            'Gerenciar Avaliações',

          layout:
            false,

          feiraAtual,

          avaliacoes,

          avaliadores,

          projetos,

          filtros: {
            avaliadorId:
              avaliadorId || '',

            projetoId:
              projetoId || '',

            status:
              status || ''
          },

          totais: {
            total:
              totalAvaliacoes,

            validas:
              totalValidas,

            anuladas:
              totalAnuladas
          },

          usuarioLogado:
            req.session.adminEscola,

          success_msg:
            req.flash(
              'success_msg'
            ),

          error_msg:
            req.flash(
              'error_msg'
            )
        }
      );


    } catch (err) {

      console.error(
        'Erro ao carregar gerenciamento de avaliações:',
        err
      );


      req.flash(
        'error_msg',
        'Erro ao carregar o gerenciamento de avaliações. Detalhes: ' +
        err.message
      );


      return res.redirect(
        '/admin/avaliacoes/gerenciar'
      );
    }
  }
);

router.get('/formulario-pre-cadastro/configurar', verificarAdminEscola, async (req, res) => {
  const escolaId = req.session.adminEscola.escolaId;
  let configuracao = await ConfiguracaoFormularioPreCadastro.findOne({ escolaId });

  if (!configuracao) configuracao = { camposExtras: [] };

  const camposExtrasFiltrados = configuracao.camposExtras.filter(campo => {
    const label = campo.label?.trim().toLowerCase();
    return label !== 'nome' && label !== 'email';
  });

  res.render('admin/partials/configurar-formulario-pre-cadastro', {
    layout: false,
    camposExtras: camposExtrasFiltrados,
    success_msg: req.flash('success_msg')
  });
});

router.post('/formulario-pre-cadastro/configurar', verificarAdminEscola, async (req, res) => {
  const escolaId = req.session.adminEscola.escolaId;
  let camposExtras = req.body.camposExtras || [];

  if (!Array.isArray(camposExtras)) {
    camposExtras = Object.values(camposExtras);
  }

  const camposFormatados = camposExtras
    .map(campo => ({
      label: campo.label?.trim() || '',
      tipo: campo.tipo || 'texto',
      obrigatorio: campo.obrigatorio === 'true' || campo.obrigatorio === true || campo.obrigatorio === 'on',
      opcoes: campo.opcoes?.trim() || ''
    }))
    .filter(campo => {
      const label = campo.label.toLowerCase();
      return label !== 'nome' && label !== 'email';
    });

  await ConfiguracaoFormularioPreCadastro.findOneAndUpdate(
    { escolaId },
    { camposExtras: camposFormatados },
    { upsert: true, new: true }
  );

  req.flash('success_msg', 'Configuração salva com sucesso!');
  res.redirect('/admin/dashboard?tab=avaliadores');
});

router.get('/pre-cadastros', verificarAdminEscola, async (req, res) => {
  try {
    const escolaId = req.session.adminEscola.escolaId;

    const feiras = await Feira.find({ escolaId });
    const feiraIds = feiras.map(f => f._id);

    const preCadastros = await PreCadastroAvaliador.find({ feiraId: { $in: feiraIds } });

    res.render('admin/pre-cadastros/lista', {
      layout: false,
      titulo: 'Pré-Cadastros de Avaliadores',
      preCadastros
    });
  } catch (err) {
    console.error(err);
    req.flash('error_msg', 'Erro ao carregar pré-cadastros.');
    res.redirect('/admin/dashboard');
  }
});

router.get('/pre-cadastros/:id', verificarAdminEscola, async (req, res) => {
  try {
    const escolaId = req.session.adminEscola.escolaId;

    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      req.flash('error_msg', 'Pré-cadastro não encontrado.');
      return res.redirect('/admin/pre-cadastros');
    }

    const feirasDaEscola = await Feira.find({ escolaId }).select('_id').lean();
    const feiraIds = feirasDaEscola.map(feira => feira._id);

    const pre = await PreCadastroAvaliador.findOne({
      _id: req.params.id,
      feiraId: { $in: feiraIds }
    }).lean();
    if (!pre) {
      req.flash('error_msg', 'Pré-cadastro não encontrado.');
      return res.redirect('/admin/pre-cadastros');
    }

    const feira = await Feira.findOne({ _id: pre.feiraId, escolaId }).lean();
    if (!feira) {
      req.flash('error_msg', 'Feira não encontrada ou não pertence à sua escola.');
      return res.redirect('/admin/pre-cadastros');
    }

    const projetos = await Projeto.find({
      feira: feira._id,
      escolaId
    }).lean();

    res.render('admin/pre-cadastros/editar', {
      layout: false,
      titulo: 'Aprovar Pré-Cadastro',
      pre,
      projetos,
      feira
    });
  } catch (err) {
    console.error('Erro ao carregar pré-cadastro:', err);
    req.flash('error_msg', 'Erro ao carregar pré-cadastro.');
    res.redirect('/admin/pre-cadastros');
  }
});

router.post('/pre-cadastros/:id/aprovar', verificarAdminEscola, async (req, res) => {
  try {
    console.log('BODY RECEBIDO:', req.body);

    const { id } = req.params;
    const { nome, email, telefone } = req.body;
    const escolaId = req.session.adminEscola.escolaId;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      req.flash('error_msg', 'Pré-cadastro não encontrado.');
      return res.redirect('/admin/pre-cadastros');
    }

    const feirasDaEscola = await Feira.find({ escolaId }).select('_id').lean();
    const feiraIds = feirasDaEscola.map(feira => feira._id);

    const pre = await PreCadastroAvaliador.findOne({
      _id: id,
      feiraId: { $in: feiraIds }
    });
    if (!pre) {
      req.flash('error_msg', 'Pré-cadastro não encontrado.');
      return res.redirect('/admin/pre-cadastros');
    }

    const feira = await Feira.findOne({ _id: pre.feiraId, escolaId });
    if (!feira) {
      req.flash('error_msg', 'Feira não encontrada ou não pertence à sua escola.');
      return res.redirect('/admin/pre-cadastros');
    }

    const jaExiste = await Avaliador.findOne({ email, escolaId });
    if (jaExiste) {
      req.flash('error_msg', 'Já existe um avaliador com esse e-mail.');
      return res.redirect('/admin/pre-cadastros');
    }

    const pin = await generateUniquePin(6);
    const accessToken = generateAccessToken();
    const baseUrl = process.env.APP_URL || 'http://localhost:3000';
    const url = `${baseUrl}/avaliador/acesso-direto/${accessToken}`;
    const qrcode = await QRCode.toDataURL(url);

    const novo = new Avaliador({
      nome: nome.trim(),
      email: email.trim(),
      telefone: telefone?.trim() || '',
      escolaId,
      feira: feira._id,
      pinHash: hashPin(pin),
      accessTokenHash: hashAccessToken(accessToken),
      projetosAtribuidos: [],
      qrcode,
      ativo: true,
      criadoVia: 'pre-cadastro',
      extras: pre.extras || {}
    });

    await novo.save();

    const fromAddress = process.env.EMAIL_FROM || process.env.EMAIL_SENDER_ADDRESS;
    let emailEnviado = false;
    try {
      await sendEmail({
        to: novo.email,
        subject: 'Acesso ao AvaliaFeiras',
        from: fromAddress,
        html: `
          <p>Olá ${novo.nome},</p>
          <p>Seu pré-cadastro foi aprovado e você já pode acessar o AvaliaFeiras.</p>
          <p><strong>PIN de acesso:</strong> ${pin}</p>
          <p><a href="${url}">Acessar diretamente o AvaliaFeiras</a></p>
          <p>Você também pode utilizar o PIN na tela de login.</p>
          <p>Atenciosamente,</p><p>Equipe AvaliaFeiras</p>
        `
      });
      emailEnviado = true;
    } catch (emailErr) {
      console.error('Avaliador aprovado, mas o e-mail não foi enviado:', emailErr);
    }

    await PreCadastroAvaliador.findOneAndDelete({
      _id: pre._id,
      feiraId: feira._id
    });

    if (emailEnviado) {
      req.flash('success_msg', 'Avaliador aprovado e dados de acesso enviados por e-mail.');
    } else {
      req.flash('error_msg', 'Avaliador aprovado, mas o e-mail não foi enviado. Utilize a opção de reenviar acesso.');
    }
    res.redirect('/admin/dashboard?tab=avaliadores');
  } catch (err) {
    console.error('Erro ao aprovar pré-cadastro:', err);
    req.flash('error_msg', 'Erro ao aprovar pré-cadastro. Detalhes: ' + err.message);
    res.redirect('/admin/pre-cadastros');
  }
});

router.post('/avaliadores/:id/reenviar-email', verificarAdminEscola, async (req, res) => {
  const { id } = req.params;
  const { mensagemPersonalizada } = req.body;
  const escolaId = req.session.adminEscola.escolaId;

  try {
    const avaliador = await Avaliador.findOne({ _id: id, escolaId }).select('+pinHash +accessTokenHash');
    if (!avaliador) {
      req.flash('error_msg', 'Avaliador não encontrado.');
      return res.redirect('/admin/dashboard?tab=avaliadores');
    }

    // Guardar os hashes anteriores para restaurar o acesso se o e-mail falhar.
    const credenciaisAnteriores = {
      pinHash: avaliador.pinHash,
      accessTokenHash: avaliador.accessTokenHash,
      qrcode: avaliador.qrcode
    };
    const pin = await generateUniquePin(6);
    const accessToken = generateAccessToken();
    const baseUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
    const url = `${baseUrl}/avaliador/acesso-direto/${accessToken}`;
    const qrCode = await QRCode.toDataURL(url);

    avaliador.pinHash = hashPin(pin);
    avaliador.accessTokenHash = hashAccessToken(accessToken);
    avaliador.qrcode = qrCode;
    await avaliador.save();

    const fromAddress = process.env.EMAIL_FROM || process.env.EMAIL_SENDER_ADDRESS;
    try {
      await sendEmail({
      to: avaliador.email,
      subject: 'Acesso ao AvaliaFeiras',
      from: fromAddress,
      html: `
        <p>Olá ${avaliador.nome},</p>
        <p>${mensagemPersonalizada || 'Aqui estão seus novos dados de acesso ao AvaliaFeiras:'}</p>
        <p><strong>Novo PIN:</strong> ${pin}</p>
        <p><a href="${url}">Acessar diretamente o AvaliaFeiras</a></p>
        <p>O PIN e o link anteriores foram revogados.</p>
        <p>Atenciosamente,</p><p>Equipe AvaliaFeiras</p>
      `
      });
    } catch (emailErr) {
      avaliador.pinHash = credenciaisAnteriores.pinHash;
      avaliador.accessTokenHash = credenciaisAnteriores.accessTokenHash;
      avaliador.qrcode = credenciaisAnteriores.qrcode;
      await avaliador.save();
      throw emailErr;
    }

    req.flash('success_msg', `Novo acesso enviado para ${avaliador.nome} com sucesso.`);
  } catch (err) {
    console.error('Erro ao reenviar acesso:', err);
    req.flash('error_msg', 'Erro ao reenviar acesso. Verifique a configuração de e-mail e tente novamente.');
  }

  res.redirect('/admin/dashboard?tab=avaliadores');
});

router.post('/avaliadores/reenviar-multiplos', verificarAdminEscola, async (req, res) => {
  const { idsSelecionados, mensagemPersonalizada } = req.body;
  const escolaId = req.session.adminEscola.escolaId;

  if (!idsSelecionados) {
    req.flash('error_msg', 'Nenhum avaliador selecionado.');
    return res.redirect('/admin/dashboard?tab=avaliadores');
  }

  try {
    const idsArray = idsSelecionados.split(',').map(id => id.trim()).filter(Boolean);
    const avaliadores = await Avaliador.find({ _id: { $in: idsArray }, escolaId }).select('+pinHash +accessTokenHash');

    if (!avaliadores.length) {
      req.flash('error_msg', 'Nenhum avaliador encontrado para os IDs selecionados.');
      return res.redirect('/admin/dashboard?tab=avaliadores');
    }

    const baseUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
    const fromAddress = process.env.EMAIL_FROM || process.env.EMAIL_SENDER_ADDRESS;
    let enviados = 0;

    for (const avaliador of avaliadores) {
      const credenciaisAnteriores = {
        pinHash: avaliador.pinHash,
        accessTokenHash: avaliador.accessTokenHash,
        qrcode: avaliador.qrcode
      };
      const pin = await generateUniquePin(6);
      const accessToken = generateAccessToken();
      const url = `${baseUrl}/avaliador/acesso-direto/${accessToken}`;
      const qrCode = await QRCode.toDataURL(url);

      avaliador.pinHash = hashPin(pin);
      avaliador.accessTokenHash = hashAccessToken(accessToken);
      avaliador.qrcode = qrCode;
      await avaliador.save();

      try {
        await sendEmail({
        to: avaliador.email,
        subject: 'Novo acesso ao AvaliaFeiras',
        from: fromAddress,
        html: `
          <p>Olá ${avaliador.nome},</p>
          <p>${mensagemPersonalizada || 'Aqui estão seus novos dados de acesso ao AvaliaFeiras:'}</p>
          <p><strong>Novo PIN:</strong> ${pin}</p>
          <p><a href="${url}">Acessar diretamente o AvaliaFeiras</a></p>
          <p>O PIN e o link anteriores foram revogados.</p>
          <p>Atenciosamente,</p><p>Equipe AvaliaFeiras</p>
        `
        });
      } catch (emailErr) {
        avaliador.pinHash = credenciaisAnteriores.pinHash;
        avaliador.accessTokenHash = credenciaisAnteriores.accessTokenHash;
        avaliador.qrcode = credenciaisAnteriores.qrcode;
        await avaliador.save();
        throw emailErr;
      }
      enviados++;
    }

    req.flash('success_msg', `${enviados} novo(s) acesso(s) enviado(s) com sucesso.`);
  } catch (err) {
    console.error('Erro ao reenviar acessos múltiplos:', err);
    req.flash('error_msg', 'Erro ao reenviar alguns acessos. Verifique os e-mails e tente novamente.');
  }

  res.redirect('/admin/dashboard?tab=avaliadores');
});


// ===========================================
// ROTAS CRUD - FEIRAS
// ===========================================

// Criar nova feira sem excluir dados antigos
router.post('/feiras', verificarAdminEscola, async (req, res) => {
  const { nome, inicioFeira, fimFeira, status = 'ativa' } = req.body;
  const escolaId = req.session.adminEscola.escolaId;

  try {
    // Validação básica de datas
    const inicio = new Date(inicioFeira);
    const fim = new Date(fimFeira);

    if (isNaN(inicio) || isNaN(fim)) {
      req.flash('error_msg', 'Datas inválidas. Verifique os campos de início e fim da feira.');
      return res.redirect('/admin/dashboard?tab=feiras');
    }

    // Arquivar outras feiras da mesma escola antes de criar nova
    if (status === 'ativa') {
      await Feira.updateMany({ escolaId, status: 'ativa' }, { $set: { status: 'arquivada' } });
    }

    // Criar nova feira
    const novaFeira = new Feira({
      nome: nome.trim(),
      inicioFeira: inicio,
      fimFeira: fim,
      status,
      escolaId
    });

    await novaFeira.save();

    req.flash('success_msg', 'Nova feira criada com sucesso!');
    res.redirect('/admin/dashboard?tab=feiras');
  } catch (err) {
    console.error('Erro ao criar nova feira:', err);
    req.flash('error_msg', 'Erro ao criar nova feira. Detalhes: ' + err.message);
    res.redirect('/admin/dashboard?tab=feiras');
  }
});

// Duplicar uma feira para iniciar uma nova edição, preservando apenas a configuração.
router.post('/feiras/duplicar', verificarAdminEscola, async (req, res) => {
  const { feiraId } = req.body;
  const escolaId = req.session.adminEscola.escolaId;
  let novaFeira = null;

  try {
    if (!mongoose.Types.ObjectId.isValid(feiraId)) {
      req.flash('error_msg', 'Identificador da feira inválido.');
      return res.redirect('/admin/dashboard?tab=feiras');
    }

    const feiraOriginal = await Feira.findOne({ _id: feiraId, escolaId }).lean();
    if (!feiraOriginal) {
      req.flash('error_msg', 'Feira original não encontrada.');
      return res.redirect('/admin/dashboard?tab=feiras');
    }

    // A nova edição começa arquivada durante a cópia, para não alterar a feira ativa
    // caso ocorra algum erro no processo.
    novaFeira = new Feira({
      nome: `${feiraOriginal.nome} - Nova edição`,
      escolaId,
      status: 'arquivada',
      inicioFeira: null,
      fimFeira: null
    });
    await novaFeira.save();

    const categoriasOriginais = await Categoria.find({
      escolaId,
      feira: feiraOriginal._id
    }).lean();

    const mapaCategorias = new Map();
    for (const categoria of categoriasOriginais) {
      const novaCategoria = await Categoria.create({
        nome: categoria.nome,
        escolaId,
        feira: novaFeira._id
      });
      mapaCategorias.set(String(categoria._id), novaCategoria._id);
    }

    const criteriosOriginais = await Criterio.find({
      escolaId,
      feira: feiraOriginal._id
    }).lean();

    for (const criterio of criteriosOriginais) {
      const categoriaId = criterio.categoriaId
        ? mapaCategorias.get(String(criterio.categoriaId)) || null
        : null;

      await Criterio.create({
        nome: criterio.nome,
        peso: criterio.peso,
        observacao: criterio.observacao,
        categoriaId,
        escolaId,
        feira: novaFeira._id,
        ordemDesempate: criterio.ordemDesempate || 0
      });
    }

    // Só após copiar tudo a nova edição passa a ser ativa.
    // Ativamos a nova primeiro e arquivamos as demais em seguida; assim,
    // uma falha na atualização não deixa a escola sem feira ativa.
    novaFeira.status = 'ativa';
    await novaFeira.save();
    await Feira.updateMany(
      { _id: { $ne: novaFeira._id }, escolaId, status: 'ativa' },
      { $set: { status: 'arquivada' } }
    );

    req.flash('success_msg', 'Nova edição criada com categorias e critérios. Revise o nome e as datas antes de começar.');
    return res.redirect(`/admin/dashboard?tab=feiras&editarFeiraId=${novaFeira._id}`);
  } catch (err) {
    console.error('Erro ao duplicar feira:', err);

    // Limpa somente os registros da nova edição incompleta.
    if (novaFeira) {
      await Promise.all([
        Criterio.deleteMany({ escolaId, feira: novaFeira._id }),
        Categoria.deleteMany({ escolaId, feira: novaFeira._id }),
        Feira.deleteOne({ _id: novaFeira._id, escolaId })
      ]).catch(cleanupErr => console.error('Erro ao limpar duplicação incompleta:', cleanupErr));
    }

    req.flash('error_msg', 'Não foi possível duplicar a feira. Nenhuma edição incompleta foi mantida.');
    return res.redirect('/admin/dashboard?tab=feiras');
  }
});

// Editar Feira (PUT)
router.post('/feiras/editar', verificarAdminEscola, async (req, res) => {
  const { feiraId, nome, inicioFeira, fimFeira, status } = req.body;
  const escolaId = req.session.adminEscola.escolaId;

  try {
    await Feira.updateOne(
      { _id: feiraId, escolaId },
      {
        nome,
        inicioFeira: new Date(inicioFeira),
        fimFeira: new Date(fimFeira),
        status
      }
    );
    req.flash('success_msg', 'Feira atualizada com sucesso!');
    res.redirect('/admin/dashboard?tab=feiras');
  } catch (err) {
    console.error('Erro ao editar feira:', err);
    req.flash('error_msg', 'Erro ao editar feira. Tente novamente.');
    res.redirect('/admin/dashboard?tab=feiras');
  }
});

// Excluir Feira (POST)
router.post('/feiras/excluir', verificarAdminEscola, async (req, res) => {
  const { feiraId } = req.body;
  const escolaId = req.session.adminEscola.escolaId;
  try {
    if (!feiraId || !mongoose.Types.ObjectId.isValid(feiraId)) {
      req.flash('error_msg', 'ID da feira inválido para exclusão.');
      return res.redirect('/admin/dashboard?tab=feiras');
    }
    const feira = await Feira.findOne({ _id: feiraId, escolaId }).select('_id').lean();
    if (!feira) {
      req.flash('error_msg', 'Feira não encontrada ou não pertence à sua escola.');
      return res.redirect('/admin/dashboard?tab=feiras');
    }
    const [projetos, avaliadores, categorias, criterios, avaliacoes, preCadastros] = await Promise.all([
      Projeto.countDocuments({ feira: feira._id }),
      Avaliador.countDocuments({ feira: feira._id }),
      Categoria.countDocuments({ feira: feira._id }),
      Criterio.countDocuments({ feira: feira._id }),
      Avaliacao.countDocuments({ feira: feira._id }),
      PreCadastroAvaliador.countDocuments({ feiraId: feira._id })
    ]);
    if (projetos + avaliadores + categorias + criterios + avaliacoes + preCadastros > 0) {
      req.flash('error_msg', 'Esta feira possui dados vinculados. Arquive-a para preservar o histórico; a exclusão só é permitida quando estiver vazia.');
      return res.redirect('/admin/dashboard?tab=feiras');
    }
    await Feira.deleteOne({ _id: feira._id, escolaId });
    req.flash('success_msg', 'Feira vazia excluída com sucesso.');
    return res.redirect('/admin/dashboard?tab=feiras');
  } catch (err) {
    console.error('Erro ao excluir feira:', err);
    req.flash('error_msg', 'Erro ao excluir feira.');
    return res.redirect('/admin/dashboard?tab=feiras');
  }
});

// Mudar Status da Feira (POST - usando POST para simplicidade, idealmente PUT)
router.post('/feiras/status/:id', verificarAdminEscola, async (req, res) => {
    const { id } = req.params;
    const { status } = req.body; // Assume que o status (ativa/arquivada) vem do formulário
    const adminEscolaId = req.session.adminEscola.escolaId;

    // Validação de ID antes de tentar a operação no banco
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        req.flash('error_msg', 'ID da feira inválido para mudança de status.');
        return res.redirect('/admin/dashboard?tab=feiras');
    }

    try {
        // Encontra a feira e garante que ela pertence à escola do admin
        const feira = await Feira.findOne({ _id: id, escolaId: adminEscolaId }); // USANDO escolaId AQUI
        if (!feira) {
            req.flash('error_msg', 'Feira não encontrada ou não pertence a esta escola.');
            return res.redirect('/admin/dashboard?tab=feiras');
        }

        // Se o status for 'ativa', desativa outras feiras ativas da mesma escola
        if (status === 'ativa') {
            // Garante que o ID usado no $ne é um ObjectId válido
            await Feira.updateMany(
                { _id: { $ne: new mongoose.Types.ObjectId(id) }, status: 'ativa', escolaId: adminEscolaId }, // USANDO escolaId AQUI
                { status: 'arquivada' }
            );
        } else if (status === 'arquivada') {
            // Se estiver arquivando, garante que não há mais nenhuma feira ativa automaticamente
            // (Embora o updateMany acima já cuide de "outras ativas")
        }


        feira.status = status;
        // Se a feira está sendo arquivada, registra a data de arquivamento
        if (status === 'arquivada' && !feira.arquivadaEm) {
            feira.arquivadaEm = Date.now();
        } else if (status === 'ativa' && feira.arquivadaEm) {
            // Se está sendo reativada, remove a data de arquivamento
            feira.arquivadaEm = undefined;
        }

        await feira.save();

        req.flash('success_msg', `Status da feira "${feira.nome}" alterado para "${status}" com sucesso!`);
        res.redirect('/admin/dashboard?tab=feiras');
    } catch (err) {
        console.error('Erro ao mudar status da feira:', err);
        req.flash('error_msg', 'Erro ao mudar status da feira. Detalhes: ' + err.message);
        res.redirect('/admin/dashboard?tab=feiras');
    }
});


// Rota para Iniciar Nova Feira (POST) - Arquiva a atual e limpa dados
router.post('/configuracoes/nova', verificarAdminEscola, async (req, res) => {
    const adminEscolaId = req.session.adminEscola.escolaId;

    try {
        const feiraAtual = await Feira.findOne({ status: 'ativa', escolaId: adminEscolaId }); // USANDO escolaId AQUI

        if (feiraAtual) {
            // 1. Arquiva a feira atual
            feiraAtual.status = 'arquivada';
            feiraAtual.arquivadaEm = Date.now();
            await feiraAtual.save();

            // 2. Apaga projetos, avaliadores, categorias, critérios e avaliações associados à feira arquivada
            // Filtrando por feira E escola para garantir isolamento
            //await Projeto.deleteMany({ feira: feiraAtual._id, escolaId: adminEscolaId }); // USANDO escolaId AQUI
            //await Avaliador.deleteMany({ feira: feiraAtual._id, escolaId: adminEscolaId }); // USANDO escolaId AQUI
            //await Avaliacao.deleteMany({ feira: feiraAtual._id, escolaId: adminEscolaId }); // USANDO escolaId AQUI
            //await Categoria.deleteMany({ feira: feiraAtual._id, escolaId: adminEscolaId }); // USANDO escolaId AQUI
            //  await Criterio.deleteMany({ feira: feiraAtual._id, escolaId: adminEscolaId }); // USANDO escolaId AQUI
        }
        
        // 3. Cria uma nova feira (com nome padrão e status 'ativa')
        const novaFeira = new Feira({
            nome: `Feira de Ciências ${new Date().getFullYear()}`, // Nome padrão
            status: 'ativa',
            escolaId: adminEscolaId // Vincula à escola do admin logado (USANDO escolaId AQUI)
        });
        await novaFeira.save();

        req.flash('success_msg', 'Nova feira iniciada com sucesso! A feira anterior foi arquivada.');
        res.redirect('/admin/dashboard?tab=feiras'); // Redireciona para a aba de feiras
    } catch (err) {
        console.error('Erro ao iniciar nova feira:', err);
        req.flash('error_msg', 'Erro ao iniciar nova feira. Detalhes: ' + err.message);
        res.redirect('/admin/dashboard?tab=configuracoes');
    }
});


// Excluir Feira (DELETE)
router.delete('/feiras/:id', verificarAdminEscola, async (req, res) => {
    const { id } = req.params;
    const adminEscolaId = req.session.adminEscola.escolaId;

    // Validação de ID antes de tentar a operação no banco
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        req.flash('error_msg', 'ID da feira inválido para exclusão.');
        return res.redirect('/admin/dashboard?tab=feiras');
    }

    try {
        const feiraParaExcluir = await Feira.findOne({
            _id: id,
            escolaId: adminEscolaId
        }).select('_id').lean();
        if (!feiraParaExcluir) {
            req.flash('error_msg', 'Feira não encontrada ou você não tem permissão para excluí-la.');
            return res.redirect('/admin/dashboard?tab=feiras');
        }

        const [projetos, avaliadores, categorias, criterios, avaliacoes, preCadastros] = await Promise.all([
            Projeto.countDocuments({ feira: feiraParaExcluir._id }),
            Avaliador.countDocuments({ feira: feiraParaExcluir._id }),
            Categoria.countDocuments({ feira: feiraParaExcluir._id }),
            Criterio.countDocuments({ feira: feiraParaExcluir._id }),
            Avaliacao.countDocuments({ feira: feiraParaExcluir._id }),
            PreCadastroAvaliador.countDocuments({ feiraId: feiraParaExcluir._id })
        ]);
        if (projetos + avaliadores + categorias + criterios + avaliacoes + preCadastros > 0) {
            req.flash('error_msg', 'Esta feira possui dados vinculados. Arquive-a para preservar o histórico; a exclusão só é permitida quando estiver vazia.');
            return res.redirect('/admin/dashboard?tab=feiras');
        }

        await Feira.deleteOne({ _id: feiraParaExcluir._id, escolaId: adminEscolaId });
        req.flash('success_msg', 'Feira vazia excluída com sucesso.');
    } catch (err) {
        console.error('Erro ao excluir feira:', err);
        req.flash('error_msg', 'Erro ao excluir feira. Detalhes: ' + err.message);
    }

    res.redirect('/admin/dashboard?tab=feiras');
});



// ===========================================
// ROTAS CRUD - CATEGORIAS
// ===========================================

// Adicionar Categoria (POST)
router.post('/categorias', verificarAdminEscola, async (req, res) => {
    const { nome } = req.body;
    const adminEscolaId = req.session.adminEscola.escolaId;

    try {
        const feira = await Feira.findOne({ status: 'ativa', escolaId: adminEscolaId }); // USANDO escolaId AQUI

        if (!feira) {
            req.flash('error_msg', 'Nenhuma feira ativa encontrada para esta escola. Não é possível criar uma categoria.');
            return res.redirect('/admin/dashboard?tab=categorias');
        }

        const novaCategoria = new Categoria({
            nome,
            escolaId: adminEscolaId, // USANDO escolaId AQUI
            feira: feira._id
        });

        await novaCategoria.save();
        req.flash('success_msg', 'Categoria criada com sucesso!');
    } catch (err) {
        console.error('Erro ao criar categoria:', err);
        req.flash('error_msg', 'Erro ao criar categoria. Detalhes: ' + err.message);
    }

    res.redirect('/admin/dashboard?tab=categorias');
});


// Editar Categoria (PUT)
router.put('/categorias/:id', verificarAdminEscola, async (req, res) => {
    const { id } = req.params;
    const { nome } = req.body;
    const adminEscolaId = req.session.adminEscola.escolaId;

    // Validação de ID antes de tentar a operação no banco
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        req.flash('error_msg', 'ID da categoria inválido para edição.');
        return res.redirect('/admin/dashboard?tab=categorias');
    }

    try {
        const categoriaAtual = await Categoria.findOne({
            _id: id, escolaId: adminEscolaId
        }).select('feira').lean();
        if (!categoriaAtual || !await Feira.exists({
            _id: categoriaAtual.feira, escolaId: adminEscolaId
        })) {
            req.flash('error_msg', 'Categoria não encontrada ou vinculada a uma feira inválida.');
            return res.redirect('/admin/dashboard?tab=categorias');
        }
        const updatedCategoria = await Categoria.findOneAndUpdate(
            { _id: id, escolaId: adminEscolaId, feira: categoriaAtual.feira },
            { nome },
            { new: true }
        );

        if (!updatedCategoria) {
            req.flash('error_msg', 'Categoria não encontrada ou você não tem permissão para editá-la.');
            return res.redirect('/admin/dashboard?tab=categorias');
        }

        req.flash('success_msg', 'Categoria atualizada com sucesso!');
    }
    catch (err) {
        console.error('Erro ao atualizar categoria:', err);
        req.flash('error_msg', 'Erro ao atualizar categoria. Detalhes: ' + err.message);
    }

    res.redirect('/admin/dashboard?tab=categorias');
});

// Excluir Categoria (DELETE)
router.delete('/categorias/:id/excluir', verificarAdminEscola, async (req, res) => {
    const adminEscolaId = req.session.adminEscola.escolaId;

    // Validação de ID antes de tentar a operação no banco
    if (!req.params.id || !mongoose.Types.ObjectId.isValid(req.params.id)) {
        req.flash('error_msg', 'ID da categoria inválido para exclusão.');
        return res.redirect('/admin/dashboard?tab=categorias');
    }

    try {
        // Encontra a categoria e garante que pertence à escola do admin antes de excluir
        const categoriaParaExcluir = await Categoria.findOne({
            _id: req.params.id, escolaId: adminEscolaId
        }).select('feira').lean();
        if (!categoriaParaExcluir || !await Feira.exists({
            _id: categoriaParaExcluir.feira, escolaId: adminEscolaId
        })) {
            req.flash('error_msg', 'Categoria não encontrada ou vinculada a uma feira inválida.');
            return res.redirect('/admin/dashboard?tab=categorias');
        }
        await Categoria.deleteOne({
            _id: req.params.id, escolaId: adminEscolaId, feira: categoriaParaExcluir.feira
        });
        req.flash('success_msg', 'Categoria excluída com sucesso!');
    } catch (err) {
        console.error('Erro ao excluir categoria:', err);
        req.flash('error_msg', 'Erro ao excluir categoria. Detalhes: ' + err.message);
    }

    res.redirect('/admin/dashboard?tab=categorias');
});


// ===========================================
// ROTAS CRUD - CRITÉRIOS
// ===========================================

// Salvar a sequência visual de prioridades de desempate.
router.post('/criterios/ordem-desempate', verificarAdminEscola, async (req, res) => {
    const escolaId = req.session.adminEscola.escolaId;
    const feiraId = req.query.feiraId || req.body.feiraId;

    try {
        const feira = feiraId && mongoose.Types.ObjectId.isValid(feiraId)
            ? await Feira.findOne({ _id: feiraId, escolaId }).select('_id').lean()
            : await Feira.findOne({ status: 'ativa', escolaId }).select('_id').lean();

        if (!feira) {
            const mensagem = 'Feira não encontrada para configurar o desempate.';
            if (req.xhr || req.accepts('json') === 'json') {
                return res.status(404).json({ success: false, message: mensagem });
            }
            req.flash('error_msg', mensagem);
            return res.redirect('/admin/dashboard?tab=criterios');
        }

        const criteriosDaFeira = await Criterio.find({
            escolaId,
            feira: feira._id
        }).select('_id').lean();

        const idsPrioritarios = req.body.criteriosPrioridade === undefined
            ? []
            : (Array.isArray(req.body.criteriosPrioridade)
                ? req.body.criteriosPrioridade
                : [req.body.criteriosPrioridade]);

        const idsPermitidos = new Set(criteriosDaFeira.map(criterio => String(criterio._id)));
        const idsUnicos = new Set(idsPrioritarios.map(String));

        if (
            idsPrioritarios.some(id => !mongoose.Types.ObjectId.isValid(id)) ||
            idsUnicos.size !== idsPrioritarios.length ||
            idsPrioritarios.some(id => !idsPermitidos.has(String(id)))
        ) {
            const mensagem = 'A sequência de desempate contém critérios inválidos ou repetidos. Nenhuma alteração foi aplicada.';
            if (req.xhr || req.accepts('json') === 'json') {
                return res.status(400).json({ success: false, message: mensagem });
            }
            req.flash('error_msg', mensagem);
            return res.redirect(`/admin/dashboard?feiraId=${feira._id}&tab=criterios`);
        }

        const prioridadePorId = new Map(
            idsPrioritarios.map((id, index) => [String(id), index + 1])
        );

        const operacoes = criteriosDaFeira.map(criterio => ({
            updateOne: {
                filter: {
                    _id: criterio._id,
                    escolaId,
                    feira: feira._id
                },
                update: {
                    $set: {
                        ordemDesempate: prioridadePorId.get(String(criterio._id)) || 0,
                        updatedAt: new Date()
                    }
                }
            }
        }));

        if (operacoes.length) {
            await Criterio.bulkWrite(operacoes, { ordered: true });
        }

        const mensagem = 'Ordem de desempate salva. Os rankings e relatórios utilizarão esta sequência.';
        if (req.xhr || req.accepts('json') === 'json') {
            return res.json({ success: true, message: mensagem });
        }
        req.flash('success_msg', mensagem);
        return res.redirect(`/admin/dashboard?feiraId=${feira._id}&tab=criterios`);
    } catch (err) {
        console.error('Erro ao salvar ordem de desempate:', err);
        const mensagem = 'Não foi possível salvar a ordem de desempate.';
        if (req.xhr || req.accepts('json') === 'json') {
            return res.status(500).json({ success: false, message: mensagem });
        }
        req.flash('error_msg', mensagem + ' ' + err.message);
        return res.redirect('/admin/dashboard?tab=criterios');
    }
});

// Adicionar Critério (POST)
router.post('/criterios', verificarAdminEscola, async (req, res) => {
    const { nome, peso, observacao } = req.body;
    const adminEscolaId = req.session.adminEscola.escolaId;

    try {
        const feira = await Feira.findOne({ status: 'ativa', escolaId: adminEscolaId });

        if (!feira) {
            req.flash('error_msg', 'Nenhuma feira ativa encontrada para esta escola. Não é possível criar um critério.');
            return res.redirect('/admin/dashboard?tab=criterios');
        }

        const novo = new Criterio({
            nome,
            peso,
            observacao,
            ordemDesempate: 0,
            escolaId: adminEscolaId,
            feira: feira._id
        });

        await novo.save();
        req.flash('success_msg', 'Critério criado com sucesso!');
    } catch (err) {
        console.error('Erro ao criar critério:', err);
        req.flash('error_msg', 'Erro ao criar critério. Detalhes: ' + err.message);
    }

    res.redirect('/admin/dashboard?tab=criterios');
});


// Editar Critério (PUT)
router.put('/criterios/:id', verificarAdminEscola, async (req, res) => {
    const { nome, peso, observacao } = req.body;
    const adminEscolaId = req.session.adminEscola.escolaId;

    if (!req.params.id || !mongoose.Types.ObjectId.isValid(req.params.id)) {
        req.flash('error_msg', 'ID do critério inválido para edição.');
        return res.redirect('/admin/dashboard?tab=criterios');
    }

    try {
        const criterioAtual = await Criterio.findOne({
            _id: req.params.id, escolaId: adminEscolaId
        }).select('feira').lean();
        if (!criterioAtual || !await Feira.exists({
            _id: criterioAtual.feira, escolaId: adminEscolaId
        })) {
            req.flash('error_msg', 'Critério não encontrado ou vinculado a uma feira inválida.');
            return res.redirect('/admin/dashboard?tab=criterios');
        }
        const updatedCriterio = await Criterio.findOneAndUpdate(
            { _id: req.params.id, escolaId: adminEscolaId, feira: criterioAtual.feira },
            { nome, peso, observacao }
        );

        if (!updatedCriterio) {
            req.flash('error_msg', 'Critério não encontrado ou você não tem permissão para editá-lo.');
            return res.redirect('/admin/dashboard?tab=criterios');
        }

        req.flash('success_msg', 'Critério atualizado com sucesso!');
    } catch (err) {
        console.error('Erro ao editar critério:', err);
        req.flash('error_msg', 'Erro ao editar critério. Detalhes: ' + err.message);
    }

    res.redirect('/admin/dashboard?tab=criterios');
});


// Excluir Critério (DELETE)
router.delete('/criterios/:id/excluir', verificarAdminEscola, async (req, res) => {
    const adminEscolaId = req.session.adminEscola.escolaId;

    // Validação de ID antes de tentar a operação no banco
    if (!req.params.id || !mongoose.Types.ObjectId.isValid(req.params.id)) {
        req.flash('error_msg', 'ID do critério inválido para exclusão.');
        return res.redirect('/admin/dashboard?tab=criterios');
    }

    try {
        // Encontra o critério e garante que pertence à escola do admin antes de excluir
        const criterioParaExcluir = await Criterio.findOne({
            _id: req.params.id, escolaId: adminEscolaId
        }).select('feira').lean();
        if (!criterioParaExcluir || !await Feira.exists({
            _id: criterioParaExcluir.feira, escolaId: adminEscolaId
        })) {
            req.flash('error_msg', 'Critério não encontrado ou vinculado a uma feira inválida.');
            return res.redirect('/admin/dashboard?tab=criterios');
        }
        await Criterio.deleteOne({
            _id: req.params.id, escolaId: adminEscolaId, feira: criterioParaExcluir.feira
        });
        req.flash('success_msg', 'Critério excluído com sucesso!');
    } catch (err) {
        console.error('Erro ao excluir critério:', err);
        req.flash('error_msg', 'Erro ao excluir critério. Detalhes: ' + err.message);
    }

    res.redirect('/admin/dashboard?tab=criterios');
});


// ===========================================
// ROTAS DE RELATÓRIOS (PDF)
// ===========================================

// Rota para Resultados Finais
router.get('/resultados-finais/pdf', verificarAdminEscola, async (req, res) => {
    try {
        const escolaId = req.session.adminEscola.escolaId;
        const feiraAtual = await Feira.findOne({
            status: 'ativa',
            escolaId
        });
        if (!feiraAtual) {
            req.flash(
                'error_msg',
                'Nenhuma feira ativa para esta escola para gerar o relatório de resultados finais.'
            );
            if (!res.headersSent) {
                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }
        }
        // =====================================================
        // BUSCAR PROJETOS COM CRITÉRIOS
        // =====================================================
        const projetos = await Projeto.find({
            feira: feiraAtual._id,
            escolaId
        })
            .populate('categoria')
            .populate('criterios')
            .lean();
        const avaliacoes = await Avaliacao.find({
            feira: feiraAtual._id,
            escolaId,
            status: { $ne: 'anulada' }
        }).lean();
        // =====================================================
        // CALCULAR RESULTADO DE CADA PROJETO
        // =====================================================
        for (const projeto of projetos) {
            const avaliacoesDoProjeto =
                avaliacoes.filter(avaliacao =>
                    avaliacao.projeto &&
                    String(avaliacao.projeto) ===
                    String(projeto._id)
                );


            const criteriosDoProjeto =
                Array.isArray(projeto.criterios)
                    ? projeto.criterios
                    : [];


            const mediasCriterios = {};

            let totalNotaPonderada = 0;
            let totalPeso = 0;

            const criteriosAvaliadosCount =
                new Set();


            // -------------------------------------------------
            // SOMENTE CRITÉRIOS DO PROJETO
            // -------------------------------------------------

            for (const criterio of criteriosDoProjeto) {

                const criterioId =
                    String(criterio._id);


                const notas = [];


                for (const avaliacao of avaliacoesDoProjeto) {

                    const itens =
                        Array.isArray(avaliacao.itens)
                            ? avaliacao.itens
                            : [];


                    for (const item of itens) {

                        if (
                            !item.criterio ||
                            String(item.criterio) !== criterioId
                        ) {
                            continue;
                        }


                        const nota =
                            Number(item.nota);


                        if (
                            item.nota !== undefined &&
                            item.nota !== null &&
                            item.nota !== '' &&
                            !Number.isNaN(nota) &&
                            nota >= 5 &&
                            nota <= 10
                        ) {
                            notas.push(nota);
                        }
                    }
                }


                if (notas.length > 0) {

                    const soma =
                        notas.reduce(
                            (acc, nota) =>
                                acc + nota,
                            0
                        );


                    const media =
                        soma / notas.length;


                    mediasCriterios[
                        criterioId
                    ] = media;


                    const peso = Number(criterio.peso);
                    if (Number.isFinite(peso) && peso > 0) {
                        totalNotaPonderada += media * peso;
                        totalPeso += peso;
                    }


                    criteriosAvaliadosCount.add(
                        criterioId
                    );

                } else {

                    mediasCriterios[
                        criterioId
                    ] = null;
                }
            }


            // -------------------------------------------------
            // NOTA FINAL
            // -------------------------------------------------

            const notaFinal =
                totalPeso > 0
                    ? totalNotaPonderada / totalPeso
                    : null;


            projeto.notaFinal =
                notaFinal !== null
                    ? notaFinal.toFixed(2)
                    : 'N/A';


            projeto.mediasCriterios =
                mediasCriterios;


            projeto.criteriosAvaliadosCount =
                criteriosAvaliadosCount.size;


            projeto.totalCriterios =
                criteriosDoProjeto.length;


            projeto.numAvaliacoes =
                avaliacoesDoProjeto.length;
        }


        // =====================================================
        // ORDENAR RESULTADOS
        // =====================================================
        //
        // 1. Maior nota final
        // 2. Critérios de desempate
        //
        // Critério de desempate só é usado quando pertence
        // aos dois projetos comparados.
        // =====================================================

        const projetosOrdenados =
            projetos.sort((a, b) => {

                // ---------------------------------------------
                // 1. NOTA FINAL
                // ---------------------------------------------

                const notaA =
                    parseFloat(
                        a.notaFinal
                    );

                const notaB =
                    parseFloat(
                        b.notaFinal
                    );


                if (
                    isNaN(notaA) &&
                    isNaN(notaB)
                ) {
                    return 0;
                }


                if (isNaN(notaA)) {
                    return 1;
                }


                if (isNaN(notaB)) {
                    return -1;
                }


                if (notaB !== notaA) {
                    return notaB - notaA;
                }


                // ---------------------------------------------
                // 2. DESEMPATE
                // ---------------------------------------------

                const criteriosA =
                    Array.isArray(a.criterios)
                        ? a.criterios
                        : [];


                const criteriosB =
                    Array.isArray(b.criterios)
                        ? b.criterios
                        : [];


                const idsA =
                    new Set(
                        criteriosA.map(
                            criterio =>
                                String(
                                    criterio._id
                                )
                        )
                    );


                const idsB =
                    new Set(
                        criteriosB.map(
                            criterio =>
                                String(
                                    criterio._id
                                )
                        )
                    );


                const criteriosDesempate =
                    criteriosA
                        .filter(criterio =>
                            Number(
                                criterio.ordemDesempate
                            ) > 0 &&
                            idsB.has(
                                String(
                                    criterio._id
                                )
                            )
                        )
                        .sort(
                            (x, y) =>
                                Number(
                                    x.ordemDesempate
                                ) -
                                Number(
                                    y.ordemDesempate
                                )
                        );


                for (
                    const criterio
                    of criteriosDesempate
                ) {

                    const criterioId =
                        String(
                            criterio._id
                        );


                    if (
                        !idsA.has(criterioId) ||
                        !idsB.has(criterioId)
                    ) {
                        continue;
                    }


                    const mediaA =
                        Number(
                            a.mediasCriterios?.[
                                criterioId
                            ]
                        );


                    const mediaB =
                        Number(
                            b.mediasCriterios?.[
                                criterioId
                            ]
                        );


                    const temMediaA =
                        Number.isFinite(
                            mediaA
                        );


                    const temMediaB =
                        Number.isFinite(
                            mediaB
                        );


                    if (
                        temMediaA &&
                        temMediaB &&
                        mediaA !== mediaB
                    ) {

                        return (
                            mediaB -
                            mediaA
                        );
                    }


                    if (
                        temMediaA &&
                        !temMediaB
                    ) {
                        return -1;
                    }


                    if (
                        !temMediaA &&
                        temMediaB
                    ) {
                        return 1;
                    }
                }


                // Persistindo o empate nos critérios, usa o estande
                // como último desempate; sem estande, usa o título.
                const estandeA = a.numeroEstande !== undefined && a.numeroEstande !== null && a.numeroEstande !== ''
                    ? Number(a.numeroEstande) : null;
                const estandeB = b.numeroEstande !== undefined && b.numeroEstande !== null && b.numeroEstande !== ''
                    ? Number(b.numeroEstande) : null;

                if (estandeA !== null && estandeB !== null && estandeA !== estandeB) {
                    return estandeA - estandeB;
                }
                if (estandeA !== null && estandeB === null) return -1;
                if (estandeA === null && estandeB !== null) return 1;

                return String(a.titulo || '').localeCompare(String(b.titulo || ''), 'pt-BR', {
                    numeric: true,
                    sensitivity: 'base'
                });
            });


        // =====================================================
        // ESCOLA
        // =====================================================

        const escola =
            await Escola.findById(
                escolaId
            ).lean() || {

                nome:
                    'Nome da Escola',

                diretor:
                    'Diretor da Escola'
            };


        // =====================================================
        // GERAR PDF
        // =====================================================

        await generatePdfReport(
            req,
            res,
            'pdf-resultados',
            {
                titulo:
                    'Resultados Finais',

                nomeFeira:
                    feiraAtual.nome,

                projetos:
                    projetosOrdenados,

                escola
            },
            `resultados-finais_${feiraAtual.nome}`
        );


    } catch (error) {

        console.error(
            'Erro ao gerar PDF de resultados finais:',
            error
        );


        if (!res.headersSent) {

            req.flash(
                'error_msg',
                'Erro ao gerar PDF de resultados finais. Detalhes: ' +
                error.message
            );


            return res.redirect(
                '/admin/dashboard?tab=relatorios'
            );
        }
    }
});


// Rota para PDF de Avaliações Completas
router.get('/avaliacoes/pdf', verificarAdminEscola, async (req, res) => {
    try {
        const escolaId = req.session.adminEscola.escolaId;
        const identificarAvaliadores =
            req.query.identificar === 'true';
        const feiraAtual = await Feira.findOne({
            status: 'ativa',
            escolaId
        });

        if (!feiraAtual) {
            req.flash(
                'error_msg',
                'Nenhuma feira ativa para esta escola para gerar o relatório de avaliações.'
            );

            if (!res.headersSent) {
                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }
        }

        const avaliacoes = await Avaliacao.find({
    feira: feiraAtual._id,
    escolaId,
    status: { $ne: 'anulada' }
})
            .populate('avaliador')
            .populate({
                path: 'projeto',
                populate: [
                    {
                        path: 'categoria'
                    },
                    {
                        path: 'criterios'
                    }
                ]
            })
            .lean();
        // =====================================================
        // PREPARAR AVALIAÇÕES PARA O RELATÓRIO
        // =====================================================

        const avaliacoesParaRelatorio = [];
        for (const avaliacao of avaliacoes) {
            const projeto =
                avaliacao.projeto;
            // Se o projeto foi removido, mantemos uma proteção
            // para não quebrar a geração do relatório.
            if (!projeto) {
                avaliacoesParaRelatorio.push({
                    ...avaliacao,
                    projeto: {
                        titulo:
                            'Projeto removido',
                        categoria:
                            null,
                        criterios:
                            []
                    },
                    avaliador:
                        avaliacao.avaliador || {
                            nome:
                                'Avaliador Removido',
                            email:
                                '-'
                        },
                    notasComNomesDeCriterio:
                        [],
                    statusAvaliacao:
                        'Projeto removido',
                    criteriosRespondidos:
                        0,
                    totalCriterios:
                        0
                });
                continue;
            }
            // =================================================
            // CRITÉRIOS DO PRÓPRIO PROJETO
            // =================================================
            const criteriosProjeto =
                Array.isArray(projeto.criterios)
                    ? projeto.criterios
                    : [];
            const criteriosMap = {};
            criteriosProjeto.forEach(criterio => {
                const criterioId =
                    String(
                        criterio._id ||
                        criterio
                    );
                criteriosMap[
                    criterioId
                ] = {
                    nome:
                        criterio.nome ||
                        'Critério',

                    ordemDesempate:
                        Number(
                            criterio.ordemDesempate
                        ) > 0
                            ? Number(
                                criterio.ordemDesempate
                            )
                            : 999,

                    peso:
                        Number(
                            criterio.peso
                        ) || 1
                };
            });


            // =================================================
            // FILTRAR SOMENTE ITENS VÁLIDOS E PERTENCENTES
            // AO PROJETO
            // =================================================

            const itens =
                Array.isArray(avaliacao.itens)
                    ? avaliacao.itens
                    : [];


            const notasComNomesDeCriterio =
                itens
                    .filter(item => {

                        if (!item.criterio) {
                            return false;
                        }


                        const criterioId =
                            String(
                                item.criterio
                            );


                        // Critério precisa pertencer ao projeto
                        if (
                            !criteriosMap[
                                criterioId
                            ]
                        ) {
                            return false;
                        }


                        const nota =
                            Number(
                                item.nota
                            );


                        return (
                            item.nota !== undefined &&
                            item.nota !== null &&
                            item.nota !== '' &&
                            !Number.isNaN(nota) &&
                            nota >= 5 &&
                            nota <= 10
                        );
                    })
                    .map(item => {

                        const criterioId =
                            String(
                                item.criterio
                            );


                        const cInfo =
                            criteriosMap[
                                criterioId
                            ];


                        return {

                            criterioId,

                            criterioNome:
                                cInfo.nome,

                            valor:
                                Number(
                                    item.nota
                                ),

                            observacao:
                                item.comentario ||
                                '',

                            ordemDesempate:
                                cInfo.ordemDesempate,

                            peso:
                                cInfo.peso
                        };
                    })
                    .sort(
                        (a, b) => {

                            if (
                                a.ordemDesempate !==
                                b.ordemDesempate
                            ) {
                                return (
                                    a.ordemDesempate -
                                    b.ordemDesempate
                                );
                            }


                            return (
                                a.criterioNome ||
                                ''
                            ).localeCompare(
                                b.criterioNome ||
                                ''
                            );
                        }
                    );


            // =================================================
            // STATUS DA AVALIAÇÃO
            // =================================================

            const criteriosRespondidos =
                new Set(
                    notasComNomesDeCriterio.map(
                        item =>
                            String(
                                item.criterioId
                            )
                    )
                );


            const totalCriterios =
                criteriosProjeto.length;


            let statusAvaliacao =
                'Pendente';


            if (
                totalCriterios > 0 &&
                criteriosRespondidos.size ===
                    totalCriterios
            ) {

                statusAvaliacao =
                    '✅ Avaliado';

            } else if (
                criteriosRespondidos.size > 0
            ) {

                statusAvaliacao =
                    '🟠 Em avaliação';
            }


            // =================================================
            // ADICIONAR AO RELATÓRIO
            // =================================================

            avaliacoesParaRelatorio.push({

                ...avaliacao,

                projeto,

                avaliador:
                    avaliacao.avaliador || {
                        nome:
                            'Avaliador Removido',

                        email:
                            '-'
                    },

                notasComNomesDeCriterio,

                statusAvaliacao,

                criteriosRespondidos:
                    criteriosRespondidos.size,

                totalCriterios
            });
        }


        // =====================================================
        // ESCOLA
        // =====================================================

        const escola =
            await Escola.findById(
                escolaId
            ).lean() || {
                nome:
                    'Nome da Escola'
            };


        // =====================================================
        // GERAR PDF
        // =====================================================

        await generatePdfReport(
    req,
    res,
    'pdf-avaliacoes',
    {
        titulo:
            'Avaliações Completas',

        nomeFeira:
            feiraAtual.nome,

        avaliacoes:
            avaliacoesParaRelatorio,

        identificarAvaliadores,

        escola
    },
    `avaliacoes_${feiraAtual.nome}`
);

    } catch (error) {

        console.error(
            'Erro ao gerar PDF de avaliações:',
            error
        );


        if (!res.headersSent) {

            req.flash(
                'error_msg',
                'Erro ao gerar PDF de avaliações. Detalhes: ' +
                error.message
            );


            return res.redirect(
                '/admin/dashboard?tab=relatorios'
            );
        }
    }
});
// Rota para PDF de Projetos Sem Avaliação
router.get('/projetos-sem-avaliacao/pdf', verificarAdminEscola, async (req, res) => {
    try {
        const escolaId = req.session.adminEscola.escolaId;
        const feiraAtual = await Feira.findOne({
            status: 'ativa',
            escolaId
        });
        if (!feiraAtual) {
            req.flash(
                'error_msg',
                'Nenhuma feira ativa para esta escola para gerar o relatório de projetos sem avaliação.'
            );
            if (!res.headersSent) {
                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }
        }
        // =====================================================
        // BUSCAR PROJETOS COM SEUS CRITÉRIOS
        // =====================================================
        const projetos = await Projeto.find({
            feira: feiraAtual._id,
            escolaId
        })
            .populate('criterios')
            .lean();
        const avaliacoes = await Avaliacao.find({
            feira: feiraAtual._id,
            escolaId,
            status: { $ne: 'anulada' }
        }).lean();
        const avaliadores = await Avaliador.find({
            feira: feiraAtual._id,
            escolaId
        }).lean();
        // =====================================================
        // MONTAR RELATÓRIO
        // =====================================================

        const projetosSemAvaliacao = [];


        for (const projeto of projetos) {

            // -------------------------------------------------
            // CRITÉRIOS DESTE PROJETO
            // -------------------------------------------------

            const criteriosProjeto =
                Array.isArray(projeto.criterios)
                    ? projeto.criterios
                    : [];


            const idsCriteriosProjeto =
                new Set(
                    criteriosProjeto.map(
                        criterio =>
                            String(
                                criterio._id ||
                                criterio
                            )
                    )
                );


            // -------------------------------------------------
            // AVALIADORES ATRIBUÍDOS
            // -------------------------------------------------

            const avaliadoresDoProjeto =
                avaliadores.filter(avaliador => {

                    if (
                        !Array.isArray(
                            avaliador.projetosAtribuidos
                        )
                    ) {
                        return false;
                    }


                    return avaliador.projetosAtribuidos.some(
                        projetoId =>
                            String(projetoId) ===
                            String(projeto._id)
                    );
                });


            const numAvaliadoresAtribuidos =
                avaliadoresDoProjeto.length;


            // -------------------------------------------------
            // CONTAR AVALIAÇÕES COMPLETAS
            // -------------------------------------------------

            let avaliacoesCompletas = 0;

            const avaliadoresConcluidos = [];

            const avaliadoresPendentes = [];


            for (
                const avaliador
                of avaliadoresDoProjeto
            ) {

                const avaliacao =
                    avaliacoes.find(a =>
                        String(a.projeto) ===
                            String(projeto._id) &&
                        String(a.avaliador) ===
                            String(avaliador._id)
                    );


                const criteriosRespondidos =
                    new Set();


                if (
                    avaliacao &&
                    Array.isArray(avaliacao.itens)
                ) {

                    for (
                        const item
                        of avaliacao.itens
                    ) {

                        if (!item.criterio) {
                            continue;
                        }


                        const criterioId =
                            String(
                                item.criterio
                            );


                        // Ignora critérios antigos ou
                        // que não pertencem ao projeto.
                        if (
                            !idsCriteriosProjeto.has(
                                criterioId
                            )
                        ) {
                            continue;
                        }


                        const nota =
                            Number(item.nota);


                        if (
                            item.nota !== undefined &&
                            item.nota !== null &&
                            item.nota !== '' &&
                            !Number.isNaN(nota) &&
                            nota >= 5 &&
                            nota <= 10
                        ) {

                            criteriosRespondidos.add(
                                criterioId
                            );
                        }
                    }
                }


                const avaliacaoCompleta =
                    idsCriteriosProjeto.size > 0 &&
                    criteriosRespondidos.size ===
                        idsCriteriosProjeto.size;


                if (avaliacaoCompleta) {

                    avaliacoesCompletas++;

                    avaliadoresConcluidos.push(
                        avaliador.nome
                    );

                } else {

                    avaliadoresPendentes.push(
                        avaliador.nome
                    );
                }
            }


            // =================================================
            // PROJETO AINDA NÃO ESTÁ TOTALMENTE AVALIADO
            // =================================================

            const projetoIncompleto =
                numAvaliadoresAtribuidos === 0 ||
                avaliacoesCompletas <
                    numAvaliadoresAtribuidos;


            if (projetoIncompleto) {

                projetosSemAvaliacao.push({

                    titulo:
                        projeto.titulo,

                    turma:
                        projeto.turma,

                    totalCriterios:
                        idsCriteriosProjeto.size,

                    totalAvaliadores:
                        numAvaliadoresAtribuidos,

                    avaliacoesRecebidas:
                        avaliacoesCompletas,

                    avaliacoesCompletas,

                    avaliacoesPendentes:
                        Math.max(
                            numAvaliadoresAtribuidos -
                            avaliacoesCompletas,
                            0
                        ),

                    avaliadoresDesignados:
                        avaliadoresDoProjeto.length > 0
                            ? avaliadoresDoProjeto
                                .map(a => a.nome)
                                .join(', ')
                            : 'Nenhum avaliador atribuído',

                    avaliadoresConcluidos:
                        avaliadoresConcluidos.length > 0
                            ? avaliadoresConcluidos.join(', ')
                            : 'Nenhum',

                    avaliadoresPendentes:
                        avaliadoresPendentes.length > 0
                            ? avaliadoresPendentes.join(', ')
                            : (
                                numAvaliadoresAtribuidos === 0
                                    ? 'Nenhum avaliador atribuído'
                                    : 'Nenhum'
                            )
                });
            }
        }


        // =====================================================
        // ESCOLA
        // =====================================================

        const escola =
            await Escola.findById(
                escolaId
            ).lean() || {
                nome: 'Nome da Escola'
            };


        // =====================================================
        // GERAR PDF
        // =====================================================

        await generatePdfReport(
            req,
            res,
            'pdf-projetos-sem-avaliacao',
            {
                titulo:
                    'Projetos Sem Avaliação',

                nomeFeira:
                    feiraAtual.nome,

                projetosNaoAvaliados:
                    projetosSemAvaliacao,

                escola
            },
            `projetos-sem-avaliacao_${feiraAtual.nome}`
        );


    } catch (error) {

        console.error(
            'Erro ao gerar PDF de projetos sem avaliação:',
            error
        );


        if (!res.headersSent) {

            req.flash(
                'error_msg',
                'Erro ao gerar PDF de projetos sem avaliação. Detalhes: ' +
                error.message
            );
            return res.redirect(
                '/admin/dashboard?tab=relatorios'
            );
        }
    }
});
// Rota para PDF de Ranking por Categoria
router.get('/ranking-categorias/pdf', verificarAdminEscola, async (req, res) => {
    try {
        const escolaId = req.session.adminEscola.escolaId;
        const feiraAtual = await Feira.findOne({
            status: 'ativa',
            escolaId
        });
        if (!feiraAtual) {
            req.flash(
                'error_msg',
                'Nenhuma feira ativa para esta escola para gerar o ranking por categoria.'
            );
            if (!res.headersSent) {
                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }
        }
        // =====================================================
        // BUSCAR PROJETOS COM SEUS CRITÉRIOS
        // =====================================================
        const projetos = await Projeto.find({
            feira: feiraAtual._id,
            escolaId
        })
            .populate('categoria')
            .populate('criterios')
            .lean();
        const avaliacoes = await Avaliacao.find({
            feira: feiraAtual._id,
            escolaId,
            status: { $ne: 'anulada' }
        }).lean();
        // Categorias na ordem definida pelo admin
        const categorias = await Categoria.find({
            feira: feiraAtual._id,
            escolaId
        })
            .sort({ ordem: 1 })
            .lean();
        // =====================================================
        // CALCULAR RESULTADO DE CADA PROJETO
        // =====================================================

        for (const projeto of projetos) {

            const avaliacoesDoProjeto =
                avaliacoes.filter(avaliacao =>
                    avaliacao.projeto &&
                    String(avaliacao.projeto) ===
                    String(projeto._id)
                );


            const criteriosDoProjeto =
                Array.isArray(projeto.criterios)
                    ? projeto.criterios
                    : [];


            const mediasCriterios = {};

            let totalNotaPonderada = 0;
            let totalPeso = 0;


            // -------------------------------------------------
            // SOMENTE OS CRITÉRIOS DO PROJETO
            // -------------------------------------------------

            for (const criterio of criteriosDoProjeto) {

                const criterioId =
                    String(criterio._id);


                const notas = [];


                for (const avaliacao of avaliacoesDoProjeto) {

                    const itens =
                        Array.isArray(avaliacao.itens)
                            ? avaliacao.itens
                            : [];


                    for (const item of itens) {

                        if (
                            !item.criterio ||
                            String(item.criterio) !== criterioId
                        ) {
                            continue;
                        }


                        const nota = Number(item.nota);


                        if (
                            item.nota !== undefined &&
                            item.nota !== null &&
                            item.nota !== '' &&
                            !Number.isNaN(nota) &&
                            nota >= 5 &&
                            nota <= 10
                        ) {
                            notas.push(nota);
                        }
                    }
                }


                if (notas.length > 0) {

                    const soma =
                        notas.reduce(
                            (acc, nota) =>
                                acc + nota,
                            0
                        );


                    const media =
                        soma / notas.length;


                    mediasCriterios[
                        criterioId
                    ] = media;


                    const peso = Number(criterio.peso);
                    if (Number.isFinite(peso) && peso > 0) {
                        totalNotaPonderada += media * peso;
                        totalPeso += peso;
                    }

                } else {

                    mediasCriterios[
                        criterioId
                    ] = null;
                }
            }


            // -------------------------------------------------
            // NOTA FINAL
            // -------------------------------------------------

            const notaFinal =
                totalPeso > 0
                    ? totalNotaPonderada / totalPeso
                    : null;


            projeto.notaFinal =
                notaFinal !== null
                    ? notaFinal.toFixed(2)
                    : 'N/A';


            projeto.mediasCriterios =
                mediasCriterios;


            projeto.numAvaliacoes =
                avaliacoesDoProjeto.length;
        }


        // =====================================================
        // MONTAR RANKING POR CATEGORIA
        // =====================================================

        const rankingPorCategoria = {};


        categorias.forEach(cat => {

            rankingPorCategoria[cat.nome] =
                projetos
                    .filter(projeto =>
                        projeto.categoria &&
                        String(
                            projeto.categoria._id
                        ) ===
                        String(cat._id)
                    )
                    .sort((a, b) => {

                        // =====================================
                        // 1. NOTA FINAL
                        // =====================================

                        const notaA =
                            parseFloat(
                                a.notaFinal
                            );

                        const notaB =
                            parseFloat(
                                b.notaFinal
                            );


                        if (
                            isNaN(notaA) &&
                            isNaN(notaB)
                        ) {
                            return 0;
                        }


                        if (isNaN(notaA)) {
                            return 1;
                        }


                        if (isNaN(notaB)) {
                            return -1;
                        }


                        if (notaB !== notaA) {
                            return notaB - notaA;
                        }


                        // =====================================
                        // 2. DESEMPATE
                        // =====================================
                        //
                        // Só utilizamos critérios:
                        //
                        // - com ordemDesempate > 0;
                        // - pertencentes aos DOIS projetos.
                        // =====================================

                        const criteriosA =
                            Array.isArray(a.criterios)
                                ? a.criterios
                                : [];


                        const criteriosB =
                            Array.isArray(b.criterios)
                                ? b.criterios
                                : [];


                        const idsA =
                            new Set(
                                criteriosA.map(
                                    criterio =>
                                        String(
                                            criterio._id
                                        )
                                )
                            );


                        const idsB =
                            new Set(
                                criteriosB.map(
                                    criterio =>
                                        String(
                                            criterio._id
                                        )
                                )
                            );


                        /*
                         * Pegamos os critérios de desempate
                         * existentes nos próprios projetos.
                         */
                        const criteriosDesempate =
                            criteriosA
                                .filter(criterio =>
                                    Number(
                                        criterio.ordemDesempate
                                    ) > 0 &&
                                    idsB.has(
                                        String(
                                            criterio._id
                                        )
                                    )
                                )
                                .sort(
                                    (x, y) =>
                                        Number(
                                            x.ordemDesempate
                                        ) -
                                        Number(
                                            y.ordemDesempate
                                        )
                                );


                        for (
                            const criterio
                            of criteriosDesempate
                        ) {

                            const criterioId =
                                String(
                                    criterio._id
                                );


                            // Garantia extra
                            if (
                                !idsA.has(
                                    criterioId
                                ) ||
                                !idsB.has(
                                    criterioId
                                )
                            ) {
                                continue;
                            }


                            const mediaA =
                                Number(
                                    a.mediasCriterios?.[
                                        criterioId
                                    ]
                                );


                            const mediaB =
                                Number(
                                    b.mediasCriterios?.[
                                        criterioId
                                    ]
                                );


                            const temMediaA =
                                Number.isFinite(
                                    mediaA
                                );


                            const temMediaB =
                                Number.isFinite(
                                    mediaB
                                );


                            if (
                                temMediaA &&
                                temMediaB &&
                                mediaA !== mediaB
                            ) {

                                return (
                                    mediaB -
                                    mediaA
                                );
                            }


                            if (
                                temMediaA &&
                                !temMediaB
                            ) {
                                return -1;
                            }


                            if (
                                !temMediaA &&
                                temMediaB
                            ) {
                                return 1;
                            }
                        }


                        // Persistindo o empate nos critérios, usa o estande
                        // como último desempate; sem estande, usa o título.
                        const estandeA = a.numeroEstande !== undefined && a.numeroEstande !== null && a.numeroEstande !== ''
                            ? Number(a.numeroEstande) : null;
                        const estandeB = b.numeroEstande !== undefined && b.numeroEstande !== null && b.numeroEstande !== ''
                            ? Number(b.numeroEstande) : null;

                        if (estandeA !== null && estandeB !== null && estandeA !== estandeB) {
                            return estandeA - estandeB;
                        }
                        if (estandeA !== null && estandeB === null) return -1;
                        if (estandeA === null && estandeB !== null) return 1;

                        return String(a.titulo || '').localeCompare(String(b.titulo || ''), 'pt-BR', {
                            numeric: true,
                            sensitivity: 'base'
                        });
                    });
        });


        // =====================================================
        // ESCOLA
        // =====================================================

        const escola =
            await Escola.findById(
                escolaId
            ).lean() || {
                nome: 'Nome da Escola'
            };


        // =====================================================
        // GERAR PDF
        // =====================================================

        await generatePdfReport(
            req,
            res,
            'pdf-ranking-categorias',
            {
                titulo:
                    'Ranking por Categoria',

                nomeFeira:
                    feiraAtual.nome,

                categorias,

                rankingPorCategoria,

                escola
            },
            `ranking-categorias_${feiraAtual.nome}`
        );


    } catch (error) {

        console.error(
            'Erro ao gerar PDF de ranking por categoria:',
            error
        );


        if (!res.headersSent) {

            req.flash(
                'error_msg',
                'Erro ao gerar PDF de ranking por categoria. Detalhes: ' +
                error.message
            );
            return res.redirect(
                '/admin/dashboard?tab=relatorios'
            );
        }
    }
});
// Rota para PDF de Resumo de Avaliadores
router.get('/resumo-avaliadores/pdf', verificarAdminEscola, async (req, res) => {
    try {
        const escolaId = req.session.adminEscola.escolaId;
        const feiraAtual = await Feira.findOne({
            status: 'ativa',
            escolaId
        });
        if (!feiraAtual) {
            req.flash(
                'error_msg',
                'Nenhuma feira ativa para esta escola para gerar o relatório de resumo de avaliadores.'
            );
            if (!res.headersSent) {
                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }
        }
        // =====================================================
        // BUSCAR AVALIADORES COM PROJETOS ATRIBUÍDOS
        // =====================================================
        const avaliadores = await Avaliador.find({
            feira: feiraAtual._id,
            escolaId
        })
            .populate({
                path: 'projetosAtribuidos',
                populate: {
                    path: 'criterios'
                }
            })
            .lean();
        const avaliacoes = await Avaliacao.find({
            feira: feiraAtual._id,
            escolaId,
            status: { $ne: 'anulada' }
        }).lean();
        // =====================================================
        // MONTAR RESUMO
        // =====================================================
        const resumoAvaliadores =
            avaliadores.map(avaliador => {
                const projetosAtribuidos =
                    Array.isArray(
                        avaliador.projetosAtribuidos
                    )
                        ? avaliador.projetosAtribuidos
                        : [];
                const totalAtribuidos =
                    projetosAtribuidos.length;
                let totalAvaliados = 0;
                const projetosAvaliadosDetalhes = [];
                // -------------------------------------------------
                // ANALISAR CADA PROJETO ATRIBUÍDO
                // -------------------------------------------------

                for (
                    const projeto
                    of projetosAtribuidos
                ) {

                    const avaliacao =
                        avaliacoes.find(a =>
                            String(a.avaliador) ===
                                String(avaliador._id) &&
                            String(a.projeto) ===
                                String(projeto._id)
                        );


                    // ---------------------------------------------
                    // CRITÉRIOS DO PRÓPRIO PROJETO
                    // ---------------------------------------------

                    const criteriosProjeto =
                        Array.isArray(
                            projeto.criterios
                        )
                            ? projeto.criterios
                            : [];


                    const idsCriteriosProjeto =
                        new Set(
                            criteriosProjeto.map(
                                criterio =>
                                    String(
                                        criterio._id ||
                                        criterio
                                    )
                            )
                        );


                    // ---------------------------------------------
                    // CRITÉRIOS RESPONDIDOS COM NOTA VÁLIDA
                    // ---------------------------------------------

                    const criteriosRespondidos =
                        new Set();


                    if (
                        avaliacao &&
                        Array.isArray(
                            avaliacao.itens
                        )
                    ) {

                        for (
                            const item
                            of avaliacao.itens
                        ) {

                            if (!item.criterio) {
                                continue;
                            }


                            const criterioId =
                                String(
                                    item.criterio
                                );


                            // Ignora critérios antigos que não
                            // pertencem ao projeto.
                            if (
                                !idsCriteriosProjeto.has(
                                    criterioId
                                )
                            ) {
                                continue;
                            }


                            const nota =
                                Number(item.nota);


                            if (
                                item.nota !== undefined &&
                                item.nota !== null &&
                                item.nota !== '' &&
                                !Number.isNaN(nota) &&
                                nota >= 5 &&
                                nota <= 10
                            ) {

                                criteriosRespondidos.add(
                                    criterioId
                                );
                            }
                        }
                    }


                    // ---------------------------------------------
                    // STATUS
                    // ---------------------------------------------

                    let statusProjeto =
                        'Pendente';


                    const avaliacaoCompleta =
                        idsCriteriosProjeto.size > 0 &&
                        criteriosRespondidos.size ===
                            idsCriteriosProjeto.size;


                    if (avaliacaoCompleta) {

                        totalAvaliados++;

                        statusProjeto =
                            '✅ Avaliado';

                    } else if (
                        criteriosRespondidos.size > 0
                    ) {

                        statusProjeto =
                            '🟠 Em avaliação';
                    }


                    projetosAvaliadosDetalhes.push({
                        titulo:
                            projeto.titulo,

                        status:
                            statusProjeto,

                        totalCriterios:
                            idsCriteriosProjeto.size,

                        criteriosRespondidos:
                            criteriosRespondidos.size
                    });
                }


                // =================================================
                // RETORNO DO AVALIADOR
                // =================================================

                return {
                    nome:
                        avaliador.nome,

                    email:
                        avaliador.email,

                    ativo:
                        avaliador.ativo,

                    totalAtribuidos,

                    totalAvaliados,

                    totalPendentes:
                        totalAtribuidos -
                        totalAvaliados,

                    projetos:
                        projetosAvaliadosDetalhes
                };
            });


        // =====================================================
        // ESCOLA
        // =====================================================

        const escola =
            await Escola.findById(
                escolaId
            ).lean() || {
                nome: 'Nome da Escola'
            };


        // =====================================================
        // GERAR PDF
        // =====================================================

        await generatePdfReport(
            req,
            res,
            'pdf-resumo-avaliadores',
            {
                titulo:
                    'Resumo de Avaliadores',

                nomeFeira:
                    feiraAtual.nome,

                avaliadores:
                    resumoAvaliadores,

                escola
            },
            `resumo-avaliadores_${feiraAtual.nome}`
        );


    } catch (error) {

        console.error(
            'Erro ao gerar PDF de resumo de avaliadores:',
            error
        );
        if (!res.headersSent) {

            req.flash(
                'error_msg',
                'Erro ao gerar PDF de resumo de avaliadores. Detalhes: ' +
                error.message
            );
           return res.redirect(
                '/admin/dashboard?tab=relatorios'
            );
        }
    }
});

// Relatório Resumo avaliadores por projetos
// ============================================================
// ROTA: RESUMO DE PROJETOS / AVALIADORES POR PROJETO
// ============================================================
router.get(
    '/resumo-projetos/pdf',
    verificarAdminEscola,
    async (req, res) => {
        try {
            const escolaId =
                req.session.adminEscola.escolaId;
            // =================================================
            // FEIRA ATIVA
            // =================================================
            const feiraAtual =
                await Feira.findOne({
                    status: 'ativa',
                    escolaId
                });
            if (!feiraAtual) {
                req.flash(
                    'error_msg',
                    'Nenhuma feira ativa para esta escola para gerar o relatório de resumo de projetos.'
                );
                if (!res.headersSent) {
                    return res.redirect(
                        '/admin/dashboard?tab=relatorios'
                    );
                }
                return;
            }
            // =================================================
            // BUSCAR PROJETOS
            // IMPORTANTE:
            // - criterios precisam estar populados;
            // - categoria precisa estar populada;
            // - numeroEstande já pertence ao próprio Projeto.
            // =================================================
            const projetos =
                await Projeto.find({
                    feira:
                        feiraAtual._id,
                    escolaId
                })
                    .populate('criterios')
                    .populate('categoria')
                    .lean();
            // =================================================
            // BUSCAR AVALIADORES
           // =================================================
            const avaliadores =
                await Avaliador.find({
                    feira:
                        feiraAtual._id,
                    escolaId
                }).lean();
            // =================================================
            // BUSCAR AVALIAÇÕES
            // =================================================
            const avaliacoes =
                await Avaliacao.find({
                feira:
                feiraAtual._id,
                escolaId,
                status: {
                    $ne: 'anulada'
                        }
            }).lean();
            // =================================================
            // MONTAR RESUMO POR PROJETO
            // =================================================
            const resumoProjetos =
                projetos.map(projeto => {


                    // =========================================
                    // CRITÉRIOS DESTE PROJETO
                    // =========================================

                    const criteriosProjeto =
                        Array.isArray(
                            projeto.criterios
                        )
                            ? projeto.criterios
                            : [];


                    const idsCriteriosProjeto =
                        new Set(

                            criteriosProjeto.map(
                                criterio =>
                                    String(
                                        criterio._id ||
                                        criterio
                                    )
                            )

                        );


                    // =========================================
                    // AVALIADORES ATRIBUÍDOS AO PROJETO
                    // =========================================

                    const avaliadoresDoProjeto =
                        avaliadores.filter(
                            avaliador => {


                                if (
                                    !Array.isArray(
                                        avaliador.projetosAtribuidos
                                    )
                                ) {

                                    return false;
                                }


                                return (
                                    avaliador
                                        .projetosAtribuidos
                                        .some(
                                            projetoId =>
                                                String(
                                                    projetoId
                                                ) ===
                                                String(
                                                    projeto._id
                                                )
                                        )
                                );

                            }
                        );


                    // =========================================
                    // DETALHES DE CADA AVALIADOR
                    // =========================================

                    const avaliadoresDetalhes =
                        avaliadoresDoProjeto.map(
                            avaliador => {


                                const avaliacao =
                                    avaliacoes.find(
                                        avaliacaoAtual =>
                                            String(
                                                avaliacaoAtual.projeto
                                            ) ===
                                            String(
                                                projeto._id
                                            ) &&
                                            String(
                                                avaliacaoAtual.avaliador
                                            ) ===
                                            String(
                                                avaliador._id
                                            )
                                    );


                                // =============================
                                // CRITÉRIOS RESPONDIDOS
                                // =============================

                                const criteriosRespondidos =
                                    new Set();


                                if (
                                    avaliacao &&
                                    Array.isArray(
                                        avaliacao.itens
                                    )
                                ) {


                                    for (
                                        const item
                                        of avaliacao.itens
                                    ) {


                                        if (!item.criterio) {
                                            continue;
                                        }


                                        const criterioId =
                                            String(
                                                item.criterio
                                            );


                                        // Ignora critérios que não
                                        // pertencem ao projeto.
                                        if (
                                            !idsCriteriosProjeto.has(
                                                criterioId
                                            )
                                        ) {

                                            continue;
                                        }


                                        const nota =
                                            Number(
                                                item.nota
                                            );


                                        if (
                                            item.nota !== undefined &&
                                            item.nota !== null &&
                                            item.nota !== '' &&
                                            !Number.isNaN(
                                                nota
                                            ) &&
                                            nota >= 5 &&
                                            nota <= 10
                                        ) {

                                            criteriosRespondidos.add(
                                                criterioId
                                            );
                                        }
                                    }
                                }


                                // =============================
                                // STATUS DO AVALIADOR
                                // =============================

                                let status =
                                    'Pendente';


                                const avaliacaoCompleta =
                                    idsCriteriosProjeto.size > 0 &&
                                    criteriosRespondidos.size ===
                                        idsCriteriosProjeto.size;


                                if (
                                    avaliacaoCompleta
                                ) {

                                    status =
                                        '✅ Avaliado';

                                } else if (
                                    criteriosRespondidos.size > 0
                                ) {

                                    status =
                                        '🟠 Em avaliação';
                                }


                                return {

                                    nome:
                                        avaliador.nome,

                                    email:
                                        avaliador.email,

                                    status,

                                    criteriosRespondidos:
                                        criteriosRespondidos.size,

                                    totalCriterios:
                                        idsCriteriosProjeto.size
                                };

                            }
                        );


                    // =========================================
                    // STATUS GERAL DO PROJETO
                    // =========================================

                    const totalAvaliadores =
                        avaliadoresDetalhes.length;


                    const totalAvaliados =
                        avaliadoresDetalhes.filter(
                            avaliador =>
                                avaliador.status ===
                                '✅ Avaliado'
                        ).length;


                    const totalEmAvaliacao =
                        avaliadoresDetalhes.filter(
                            avaliador =>
                                avaliador.status ===
                                '🟠 Em avaliação'
                        ).length;


                    const totalPendentes =
                        avaliadoresDetalhes.filter(
                            avaliador =>
                                avaliador.status ===
                                'Pendente'
                        ).length;


                    let statusProjeto =
                        'Não Avaliado';


                    if (
                        totalAvaliadores === 0
                    ) {

                        statusProjeto =
                            'Sem avaliadores';

                    } else if (
                        totalAvaliados ===
                        totalAvaliadores
                    ) {

                        statusProjeto =
                            '✅ Avaliado';

                    } else if (
                        totalAvaliados > 0 ||
                        totalEmAvaliacao > 0
                    ) {

                        statusProjeto =
                            '🟠 Em avaliação';
                    }


                    // =========================================
                    // CATEGORIA
                    // =========================================

                    const categoriaNome =
                        projeto.categoria &&
                        projeto.categoria.nome
                            ? projeto.categoria.nome
                            : 'Sem Categoria';


                    // =========================================
                    // NÚMERO DO ESTANDE
                    // =========================================

                    const numeroEstande =
                        projeto.numeroEstande !== undefined &&
                        projeto.numeroEstande !== null &&
                        projeto.numeroEstande !== ''
                            ? projeto.numeroEstande
                            : null;


                    // =========================================
                    // RETORNO DO PROJETO
                    //
                    // IMPORTANTE:
                    // agora preservamos categoria e estande.
                    // =========================================

                    return {

                        _id:
                            projeto._id,

                        titulo:
                            projeto.titulo,

                        turma:
                            projeto.turma,

                        numeroEstande,

                        categoria:
                            projeto.categoria || null,

                        categoriaNome,

                        totalCriterios:
                            idsCriteriosProjeto.size,

                        totalAvaliadores,

                        totalAvaliados,

                        totalEmAvaliacao,

                        totalPendentes,

                        statusProjeto,

                        avaliadores:
                            avaliadoresDetalhes
                    };

                });


            // =================================================
            // ORDENAR:
            //
            // 1. Categoria
            // 2. Projetos com estande primeiro
            // 3. Número do estande
            // 4. Título como desempate
            // =================================================

            resumoProjetos.sort(
                (a, b) => {


                    // =========================================
                    // CATEGORIA
                    // =========================================

                    const categoriaA =
                        String(
                            a.categoriaNome ||
                            'Sem Categoria'
                        );


                    const categoriaB =
                        String(
                            b.categoriaNome ||
                            'Sem Categoria'
                        );


                    const comparacaoCategoria =
                        categoriaA.localeCompare(
                            categoriaB,
                            'pt-BR',
                            {
                                numeric: true
                            }
                        );


                    if (
                        comparacaoCategoria !== 0
                    ) {

                        return (
                            comparacaoCategoria
                        );
                    }


                    // =========================================
                    // ESTANDE
                    // =========================================

                    const estandeA =
                        a.numeroEstande !== null &&
                        a.numeroEstande !== ''
                            ? Number(
                                a.numeroEstande
                            )
                            : null;


                    const estandeB =
                        b.numeroEstande !== null &&
                        b.numeroEstande !== ''
                            ? Number(
                                b.numeroEstande
                            )
                            : null;


                    // Ambos possuem estande
                    if (
                        estandeA !== null &&
                        estandeB !== null
                    ) {


                        if (
                            estandeA !== estandeB
                        ) {

                            return (
                                estandeA -
                                estandeB
                            );
                        }


                        return String(
                            a.titulo || ''
                        ).localeCompare(
                            String(
                                b.titulo || ''
                            ),
                            'pt-BR',
                            {
                                numeric: true
                            }
                        );
                    }


                    // Somente A possui
                    if (
                        estandeA !== null &&
                        estandeB === null
                    ) {

                        return -1;
                    }


                    // Somente B possui
                    if (
                        estandeA === null &&
                        estandeB !== null
                    ) {

                        return 1;
                    }


                    // Nenhum possui
                    return String(
                        a.titulo || ''
                    ).localeCompare(
                        String(
                            b.titulo || ''
                        ),
                        'pt-BR',
                        {
                            numeric: true
                        }
                    );

                }
            );


            // =================================================
            // ESCOLA
            // =================================================

            const escola =
                await Escola.findById(
                    escolaId
                ).lean() || {

                    nome:
                        'Nome da Escola'
                };


            // =================================================
            // GERAR PDF
            // =================================================

            await generatePdfReport(
                req,
                res,
                'pdf-resumo-projetos',
                {

                    titulo:
                        'Resumo de Projetos',

                    nomeFeira:
                        feiraAtual.nome,

                    projetos:
                        resumoProjetos,

                    escola
                },
                `resumo-projetos_${feiraAtual.nome}`
            );


        } catch (error) {


            console.error(
                'Erro ao gerar PDF de resumo de projetos:',
                error
            );


            if (!res.headersSent) {

                req.flash(
                    'error_msg',
                    'Erro ao gerar PDF de resumo de projetos. Detalhes: ' +
                    error.message
                );


                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }
        }
    }
);
// ROTA: Relatório Consolidado da Feira
router.get('/relatorio-consolidado/pdf', verificarAdminEscola, async (req, res) => {
    try {
        const escolaId = req.session.adminEscola.escolaId;
        const feiraAtual = await Feira.findOne({
            status: 'ativa',
            escolaId
        });
        if (!feiraAtual) {
            req.flash(
                'error_msg',
                'Nenhuma feira ativa encontrada.'
            );
            return res.redirect(
                '/admin/dashboard?tab=relatorios'
            );
        }
        // =====================================================
        // BUSCAR DADOS
        // =====================================================
        // IMPORTANTE:
        // projeto.criterios precisa estar populado porque:
        // - cada projeto possui seus próprios critérios;
        // - precisamos do peso;
        // - precisamos da ordemDesempate.
        // =====================================================
        const [
            projetos,
            avaliacoes,
            categorias,
            criteriosOficiais
        ] = await Promise.all([
            Projeto.find({
                feira: feiraAtual._id,
                escolaId
            })
                .populate('categoria')
                .populate('criterios')
                .lean(),
            Avaliacao.find({
                feira: feiraAtual._id,
                escolaId,
                status: { $ne: 'anulada' }
            }).lean(),
            Categoria.find({
                feira: feiraAtual._id,
                escolaId
            }).lean(),
            // Mantemos essa consulta porque a VIEW do relatório
            // pode utilizar criteriosOficiais para cabeçalhos.
            Criterio.find({
                feira: feiraAtual._id,
                escolaId
            })
                .sort({
                    ordemDesempate: 1,
                    nome: 1
                })
                .lean()
        ]);
        // =====================================================
        // MONTAR RESULTADO POR CATEGORIA
        // =====================================================
        const relatorioFinalPorProjeto = {};
        for (const projeto of projetos) {
            // -------------------------------------------------
            // Avaliações exclusivamente deste projeto
            // -------------------------------------------------

            const avaliacoesDoProjeto =
                avaliacoes.filter(
                    avaliacao =>
                        avaliacao.projeto &&
                        String(avaliacao.projeto) ===
                        String(projeto._id)
                );


            const numAvaliacoes =
                avaliacoesDoProjeto.length;


            // =================================================
            // CRITÉRIOS DO PRÓPRIO PROJETO
            // =================================================

            const criteriosDoProjeto =
                Array.isArray(projeto.criterios)
                    ? projeto.criterios
                    : [];


            const criteriosDoProjetoIds =
                new Set(
                    criteriosDoProjeto.map(
                        criterio =>
                            String(
                                criterio._id ||
                                criterio
                            )
                    )
                );


            // =================================================
            // MÉDIAS DOS CRITÉRIOS
            // =================================================

            const mediasCriterios = {};

            let totalPeso = 0;
            let totalNotaPonderada = 0;


            // -------------------------------------------------
            // IMPORTANTE:
            //
            // Antes:
            //
            // for (const criterio of criteriosOficiais)
            //
            // Agora:
            //
            // for (const criterio of criteriosDoProjeto)
            //
            // -------------------------------------------------

            for (
                const criterio
                of criteriosDoProjeto
            ) {

                const criterioId =
                    String(criterio._id);


                // ---------------------------------------------
                // Obter notas válidas deste critério
                // somente neste projeto
                // ---------------------------------------------

                const notasCriterio = [];


                for (
                    const avaliacao
                    of avaliacoesDoProjeto
                ) {

                    const itens =
                        Array.isArray(avaliacao.itens)
                            ? avaliacao.itens
                            : [];


                    for (const item of itens) {

                        if (
                            !item.criterio ||
                            String(item.criterio) !==
                                criterioId
                        ) {
                            continue;
                        }


                        const nota =
                            Number(item.nota);


                        if (
                            item.nota !== undefined &&
                            item.nota !== null &&
                            item.nota !== '' &&
                            !Number.isNaN(nota) &&
                            nota >= 5 &&
                            nota <= 10
                        ) {

                            notasCriterio.push(
                                nota
                            );
                        }
                    }
                }


                // ---------------------------------------------
                // Calcular média do critério
                // ---------------------------------------------

                if (
                    notasCriterio.length > 0
                ) {

                    const soma =
                        notasCriterio.reduce(
                            (acc, nota) =>
                                acc + nota,
                            0
                        );


                    const media =
                        soma /
                        notasCriterio.length;


                    mediasCriterios[
                        criterioId
                    ] =
                        media.toFixed(2);


                    const peso = Number(criterio.peso);
                    if (Number.isFinite(peso) && peso > 0) {
                        totalNotaPonderada += media * peso;
                        totalPeso += peso;
                    }

                } else {

                    mediasCriterios[
                        criterioId
                    ] = '-';
                }
            }


            // =================================================
            // NOTA FINAL PONDERADA
            // =================================================

            const mediaGeral =
                totalPeso > 0

                    ? (
                        totalNotaPonderada /
                        totalPeso
                    ).toFixed(2)

                    : '-';


            // =================================================
            // CATEGORIA
            // =================================================

            const categoriaNome =
                projeto.categoria?.nome ||
                'Sem Categoria';


            if (
                !relatorioFinalPorProjeto[
                    categoriaNome
                ]
            ) {

                relatorioFinalPorProjeto[
                    categoriaNome
                ] = [];
            }


            // =================================================
            // ADICIONAR PROJETO
            // =================================================

            relatorioFinalPorProjeto[
                categoriaNome
            ].push({

                ...projeto,

                numAvaliacoes,

                mediaGeral,

                mediasCriterios,

                // Mantemos explicitamente os critérios
                // deste projeto para o desempate e para a view.
                criterios:
                    criteriosDoProjeto,

                criteriosIds:
                    Array.from(
                        criteriosDoProjetoIds
                    )
            });
        }


        // =====================================================
// CLASSIFICAÇÃO / ORDENAÇÃO
// =====================================================
//
// REGRA:
//
// 1. Se os projetos ainda NÃO possuem nota:
//    ordenar pelo número do estande.
//
// 2. Se possuem nota:
//    ordenar pela maior média geral.
//
// 3. Em empate:
//    aplicar ordemDesempate.
//
// 4. Persistindo o empate:
//    ordenar pelo número do estande.
//
// 5. Sem número de estande:
//    ordenar alfabeticamente pelo título.
//
// Isso permite que o relatório seja útil tanto antes
// da avaliação quanto depois da avaliação.
// =====================================================

function compararPorEstandeOuTitulo(a, b) {

    const estandeA =
        a.numeroEstande !== undefined &&
        a.numeroEstande !== null &&
        a.numeroEstande !== ''
            ? Number(a.numeroEstande)
            : null;

    const estandeB =
        b.numeroEstande !== undefined &&
        b.numeroEstande !== null &&
        b.numeroEstande !== ''
            ? Number(b.numeroEstande)
            : null;


    // Ambos possuem estande
    if (
        estandeA !== null &&
        estandeB !== null
    ) {

        if (estandeA !== estandeB) {
            return estandeA - estandeB;
        }
    }


    // Somente A possui estande
    if (
        estandeA !== null &&
        estandeB === null
    ) {
        return -1;
    }


    // Somente B possui estande
    if (
        estandeA === null &&
        estandeB !== null
    ) {
        return 1;
    }


    // Mesmo estande ou nenhum estande:
    // desempata alfabeticamente pelo título
    return String(a.titulo || '')
        .localeCompare(
            String(b.titulo || ''),
            'pt-BR',
            {
                numeric: true,
                sensitivity: 'base'
            }
        );
}


Object
    .keys(relatorioFinalPorProjeto)
    .forEach(categoria => {

        relatorioFinalPorProjeto[
            categoria
        ].sort((a, b) => {

            // =========================================
            // NOTAS GERAIS
            // =========================================

            const notaA =
                parseFloat(
                    a.mediaGeral
                );

            const notaB =
                parseFloat(
                    b.mediaGeral
                );


            const temNotaA =
                !isNaN(notaA);

            const temNotaB =
                !isNaN(notaB);


            // =========================================
            // 1. NENHUM DOS DOIS POSSUI NOTA
            //
            // Neste caso não existe classificação ainda.
            // Usamos a ordem física dos estandes.
            // =========================================

            if (
                !temNotaA &&
                !temNotaB
            ) {

                return compararPorEstandeOuTitulo(
                    a,
                    b
                );
            }


            // =========================================
            // 2. SOMENTE UM POSSUI NOTA
            //
            // Projeto já avaliado fica antes.
            // =========================================

            if (
                temNotaA &&
                !temNotaB
            ) {
                return -1;
            }


            if (
                !temNotaA &&
                temNotaB
            ) {
                return 1;
            }


            // =========================================
            // 3. OS DOIS POSSUEM NOTA
            //
            // Maior nota primeiro.
            // =========================================

            if (
                notaB !== notaA
            ) {

                return (
                    notaB -
                    notaA
                );
            }


            // =========================================
            // 4. CRITÉRIOS DE DESEMPATE
            // =========================================

            const criteriosA =
                Array.isArray(a.criterios)
                    ? a.criterios
                    : [];


            const criteriosB =
                Array.isArray(b.criterios)
                    ? b.criterios
                    : [];


            const idsA =
                new Set(
                    criteriosA.map(
                        criterio =>
                            String(
                                criterio._id ||
                                criterio
                            )
                    )
                );


            const idsB =
                new Set(
                    criteriosB.map(
                        criterio =>
                            String(
                                criterio._id ||
                                criterio
                            )
                    )
                );


            const criteriosDesempate =
                criteriosOficiais
                    .filter(
                        criterio =>
                            Number(
                                criterio.ordemDesempate
                            ) > 0
                    )
                    .sort(
                        (x, y) =>
                            Number(
                                x.ordemDesempate
                            ) -
                            Number(
                                y.ordemDesempate
                            )
                    );


            for (
                const criterio
                of criteriosDesempate
            ) {

                const criterioId =
                    String(
                        criterio._id
                    );


                // Só usa o critério quando pertence
                // aos dois projetos comparados.
                if (
                    !idsA.has(criterioId) ||
                    !idsB.has(criterioId)
                ) {

                    continue;
                }


                const notaCriterioA =
                    parseFloat(
                        a.mediasCriterios[
                            criterioId
                        ]
                    );


                const notaCriterioB =
                    parseFloat(
                        b.mediasCriterios[
                            criterioId
                        ]
                    );


                if (
                    !isNaN(notaCriterioA) &&
                    !isNaN(notaCriterioB) &&
                    notaCriterioA !==
                        notaCriterioB
                ) {

                    return (
                        notaCriterioB -
                        notaCriterioA
                    );
                }
            }


            // =========================================
            // 5. EMPATE TOTAL
            //
            // Utiliza o estande como último desempate
            // de organização.
            // =========================================

            return compararPorEstandeOuTitulo(
                a,
                b
            );
        });
    });


        // =====================================================
        // ESCOLA
        // =====================================================

        const escola =
            await Escola.findById(
                escolaId
            ).lean();


        // =====================================================
        // GERAR PDF
        // =====================================================

        await generatePdfReport(
            req,
            res,
            'pdf-consolidado',
            {

                titulo:
                    'Relatório Consolidado de Avaliações',

                nomeFeira:
                    feiraAtual.nome,

                /*
                 * Mantido para compatibilidade com o EJS.
                 *
                 * NÃO significa que todos esses critérios
                 * entram no cálculo.
                 */
                criteriosOficiais,

                relatorioFinalPorProjeto,

                escola:
                    escola || {
                        nome:
                            'Nome da Escola'
                    }
            },
            `relatorio_consolidado_${feiraAtual.nome}`
        );


    } catch (err) {

        console.error(
            'Erro ao gerar relatório consolidado:',
            err
        );


        if (!res.headersSent) {

            req.flash(
                'error_msg',
                'Erro ao gerar relatório consolidado. ' +
                err.message
            );


            return res.redirect(
                '/admin/dashboard?tab=relatorios'
            );
        }
    }
});

// ===============================================
// ROTA PARA RELATÓRIO DE AVALIAÇÃO OFFLINE
// ===============================================
router.get('/relatorio/avaliacao-offline/:feiraId/:avaliadorId', verificarAdminEscola, async (req, res) => {
    const { feiraId, avaliadorId } = req.params;
    const adminEscolaId = req.session.adminEscola.escolaId;

    try {
        if (!feiraId || !mongoose.Types.ObjectId.isValid(feiraId)) {
            req.flash('error_msg', 'ID da feira inválido para o relatório.');
            return res.redirect('/admin/dashboard?tab=relatorios');
        }
        if (!avaliadorId || !mongoose.Types.ObjectId.isValid(avaliadorId)) {
            req.flash('error_msg', 'ID do avaliador inválido para o relatório.');
            return res.redirect('/admin/dashboard?tab=relatorios');
        }

        const feira = await Feira.findOne({ _id: feiraId, escolaId: adminEscolaId }).lean();
        if (!feira) {
            req.flash('error_msg', 'Feira não encontrada ou você não tem permissão para acessá-la.');
            return res.redirect('/admin/dashboard?tab=relatorios');
        }
        

        const avaliador = await Avaliador.findOne({
            _id: avaliadorId,
            escolaId: adminEscolaId,
            feira: feira._id
        }).lean();
        if (!avaliador) {
            req.flash('error_msg', 'Avaliador não encontrado ou não pertence a esta escola.');
            return res.redirect('/admin/dashboard?tab=relatorios');
            
        }

        let projetosQuery = { 
            feira: feira._id, 
            escolaId: adminEscolaId,
            _id: { $in: avaliador.projetosAtribuidos || [] }
        };

        console.log('Query para buscar projetos:', JSON.stringify(projetosQuery, null, 2));
        
        const projetos = await Projeto.find(projetosQuery)
                                      .populate('categoria')
                                      .populate('escolaId') 
                                      .lean();

        const categoriaIds = [...new Set(projetos.map(p => p.categoria && p.categoria._id).filter(Boolean))];
        const criteriosPorCategoria = {};
        if (categoriaIds.length > 0) {
            const criterios = await Criterio.find({ 
                escolaId: adminEscolaId, 
                categoriaId: { $in: categoriaIds } 
            }).lean();

            criterios.forEach(criterio => {
                const catId = criterio.categoriaId.toString();
                if (!criteriosPorCategoria[catId]) {
                    criteriosPorCategoria[catId] = [];
                }
                criteriosPorCategoria[catId].push(criterio);
            });
        }

        // ✅ Definindo a função formatarData aqui
        const formatarData = (dateString) => {
            if (!dateString) return 'N/A';
            const date = new Date(dateString);
            const day = String(date.getDate()).padStart(2, '0');
            const month = String(date.getMonth() + 1).padStart(2, '0');
            const year = date.getFullYear();
            return `${day}/${month}/${year}`;
        };

        const criterios = await Criterio.find({ escolaId: adminEscolaId, feira: feira._id }).lean();

        const dataForReport = {
    titulo: `Relatório de Avaliação - ${feira.nome}`,
    feira: feira,
    projetos: projetos.map(p => {
        const criteriosIds = p.criterios || [];
        const criteriosDoProjeto = criteriosIds.length > 0
            ? criterios.filter(c => criteriosIds.some(id => String(id) === String(c._id)))
            : [];

        return {
            ...p,
            criteriosAvaliacao: criteriosDoProjeto,
            escolaNome: p.escolaId ? p.escolaId.nome : 'N/A',
            alunos: p.alunos && p.alunos.length > 0 
                ? p.alunos.map(aluno => typeof aluno === 'object' && aluno !== null && aluno.nome ? aluno.nome : aluno).join(', ') 
                : 'N/A',
            resumo: p.descricao || 'N/A',
            numero: p.numero || 'N/A',
            area: p.area || 'N/A'
        };
    }),
    avaliador: avaliador,
    formatarData
};

        const filename = `relatorio_avaliacao_offline_${feira.nome.replace(/\s/g, '_')}_${avaliador.nome.replace(/\s/g, '_').substring(0, 20)}`;
        await generatePdfReport(req, res, 'relatorio_offline', dataForReport, filename);

    } catch (err) {
        console.error('Erro ao gerar relatório de avaliação (avaliador específico):', err);
        if (!res.headersSent) {
            req.flash('error_msg', 'Erro ao gerar o relatório. Detalhes: ' + err.message);
            res.redirect('/admin/dashboard?tab=relatorios');
        }
    }
});
// ============================================================
// RELATÓRIO DE AVALIAÇÃO OFFLINE
// GERAÇÃO INDIVIDUAL OU EM LOTE
// ============================================================

router.post(
    '/relatorio/avaliacao-offline/lote',
    verificarAdminEscola,
    async (req, res) => {

        try {

            const escolaId =
                req.session.adminEscola.escolaId;


            const {
                feiraId,
                tipoRelatorioOffline
            } = req.body;


            // =================================================
            // NORMALIZAR LISTA DE AVALIADORES
            // =================================================

            let avaliadoresSelecionados =
                req.body.avaliadoresSelecionados || [];


            if (
                !Array.isArray(
                    avaliadoresSelecionados
                )
            ) {

                avaliadoresSelecionados = [
                    avaliadoresSelecionados
                ];
            }


            // =================================================
            // VALIDAR FEIRA
            // =================================================

            if (
                !feiraId ||
                !mongoose.Types.ObjectId.isValid(
                    feiraId
                )
            ) {

                req.flash(
                    'error_msg',
                    'Feira inválida.'
                );

                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }


            // =================================================
            // VALIDAR TIPO
            // =================================================

            const tiposPermitidos = [
                'completo',
                'capa'
            ];


            const tipoRelatorio =
                tiposPermitidos.includes(
                    tipoRelatorioOffline
                )
                    ? tipoRelatorioOffline
                    : 'completo';


            const somenteCapa =
                tipoRelatorio === 'capa';


            // =================================================
            // VALIDAR IDS DOS AVALIADORES
            // =================================================

            avaliadoresSelecionados =
                avaliadoresSelecionados.filter(
                    id =>
                        mongoose.Types.ObjectId
                            .isValid(id)
                );


            if (
                avaliadoresSelecionados.length === 0
            ) {

                req.flash(
                    'error_msg',
                    'Selecione pelo menos um avaliador.'
                );

                return res.redirect(
                    `/admin/dashboard?tab=relatorios&feiraId=${feiraId}`
                );
            }


            // =================================================
            // BUSCAR FEIRA
            // =================================================

            const feira =
                await Feira.findOne({

                    _id:
                        feiraId,

                    escolaId

                }).lean();


            if (!feira) {

                req.flash(
                    'error_msg',
                    'Feira não encontrada.'
                );

                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }


            // =================================================
            // BUSCAR ESCOLA
            // =================================================

            const escola =
                await Escola.findById(
                    escolaId
                ).lean();


            // =================================================
            // BUSCAR AVALIADORES
            // =================================================

            const avaliadores =
                await Avaliador.find({

                    _id: {
                        $in:
                            avaliadoresSelecionados
                    },

                    escolaId,

                    feira:
                        feira._id

                }).lean();


            if (
                avaliadores.length === 0
            ) {

                req.flash(
                    'error_msg',
                    'Nenhum avaliador válido foi encontrado.'
                );

                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }


            // =================================================
            // MANTER ORDEM DA SELEÇÃO
            // =================================================

            const mapaAvaliadores =
                new Map(
                    avaliadores.map(
                        avaliador => [
                            String(
                                avaliador._id
                            ),
                            avaliador
                        ]
                    )
                );


            const avaliadoresOrdenados =
                avaliadoresSelecionados
                    .map(
                        id =>
                            mapaAvaliadores.get(
                                String(id)
                            )
                    )
                    .filter(Boolean);


            // =================================================
            // BUSCAR CRITÉRIOS DA FEIRA
            // =================================================

            const criterios =
                await Criterio.find({

                    escolaId,

                    feira:
                        feira._id

                }).lean();


            // =================================================
            // FORMATADOR DE DATA
            // =================================================

            const formatarData =
                dateString => {

                    if (!dateString) {
                        return 'N/A';
                    }


                    const data =
                        new Date(
                            dateString
                        );


                    if (
                        Number.isNaN(
                            data.getTime()
                        )
                    ) {

                        return 'N/A';
                    }


                    return data
                        .toLocaleDateString(
                            'pt-BR'
                        );
                };


            // =================================================
            // FUNÇÃO PARA MONTAR OS DADOS DE UM AVALIADOR
            // =================================================

            async function prepararRelatorioAvaliador(
                avaliador
            ) {

                let projetosPreparados = [];


                // -------------------------------------------------
                // SE FOR SOMENTE CAPA,
                // NÃO PRECISAMOS BUSCAR OS PROJETOS
                // -------------------------------------------------

                if (!somenteCapa) {

                    const idsProjetos =
                        Array.isArray(
                            avaliador.projetosAtribuidos
                        )
                            ? avaliador.projetosAtribuidos
                            : [];


                    const projetos =
                        await Projeto.find({

                            _id: {
                                $in:
                                    idsProjetos
                            },

                            feira:
                                feira._id,

                            escolaId

                        })
                            .populate(
                                'categoria'
                            )
                            .populate(
                                'escolaId'
                            )
                            .lean();


                    // =============================================
                    // PREPARAR PROJETOS
                    // =============================================

                    projetosPreparados =
                        projetos.map(
                            projeto => {

                                const criteriosIds =
                                    Array.isArray(
                                        projeto.criterios
                                    )
                                        ? projeto.criterios
                                        : [];


                                const criteriosDoProjeto =
                                    criterios.filter(
                                        criterio =>
                                            criteriosIds.some(
                                                id =>
                                                    String(id) ===
                                                    String(
                                                        criterio._id
                                                    )
                                            )
                                    );


                                return {

                                    ...projeto,

                                    criteriosAvaliacao:
                                        criteriosDoProjeto,

                                    escolaNome:
                                        projeto.escolaId
                                            ?.nome ||
                                        escola?.nome ||
                                        'N/A',

                                    alunos:
                                        Array.isArray(
                                            projeto.alunos
                                        ) &&
                                        projeto.alunos.length > 0

                                            ? projeto.alunos
                                                .map(
                                                    aluno => {

                                                        if (
                                                            typeof aluno ===
                                                                'object' &&
                                                            aluno !== null &&
                                                            aluno.nome
                                                        ) {

                                                            return aluno.nome;
                                                        }


                                                        return String(
                                                            aluno
                                                        );
                                                    }
                                                )
                                                .join(', ')

                                            : 'N/A',

                                    resumo:
                                        projeto.descricao ||
                                        'N/A',

                                    numero:
                                        projeto.numeroEstande ||
                                        projeto.numero ||
                                        'N/A',

                                    area:
                                        projeto.area ||
                                        projeto.categoria
                                            ?.nome ||
                                        'N/A'
                                };
                            }
                        );


                    // =============================================
                    // ORDENAR PROJETOS
                    // Número de estande primeiro; depois título
                    // =============================================

                    projetosPreparados.sort(
                        (a, b) => {

                            const estandeA =
                                a.numeroEstande !== undefined &&
                                a.numeroEstande !== null &&
                                a.numeroEstande !== ''
                                    ? Number(
                                        a.numeroEstande
                                    )
                                    : null;


                            const estandeB =
                                b.numeroEstande !== undefined &&
                                b.numeroEstande !== null &&
                                b.numeroEstande !== ''
                                    ? Number(
                                        b.numeroEstande
                                    )
                                    : null;


                            if (
                                estandeA !== null &&
                                estandeB !== null
                            ) {

                                if (
                                    estandeA !==
                                    estandeB
                                ) {

                                    return (
                                        estandeA -
                                        estandeB
                                    );
                                }
                            }


                            if (
                                estandeA !== null &&
                                estandeB === null
                            ) {

                                return -1;
                            }


                            if (
                                estandeA === null &&
                                estandeB !== null
                            ) {

                                return 1;
                            }


                            return String(
                                a.titulo || ''
                            ).localeCompare(
                                String(
                                    b.titulo || ''
                                ),
                                'pt-BR',
                                {
                                    numeric: true
                                }
                            );
                        }
                    );
                }


                return {

                    titulo:
                        somenteCapa
                            ? `Capa de Avaliação - ${feira.nome}`
                            : `Relatório de Avaliação - ${feira.nome}`,

                    feira,

                    projetos:
                        projetosPreparados,

                    avaliador,

                    escola,

                    formatarData,

                    // NOVO
                    somenteCapa,

                    tipoRelatorioOffline:
                        tipoRelatorio
                };
            }


            // =================================================
            // APENAS UM AVALIADOR
            // =================================================

            if (
                avaliadoresOrdenados.length === 1
            ) {

                const avaliador =
                    avaliadoresOrdenados[0];


                const dados =
                    await prepararRelatorioAvaliador(
                        avaliador
                    );


                const nomeAvaliador =
                    limparNomeArquivo(
                        avaliador.nome
                    );


                const prefixo =
                    somenteCapa
                        ? 'capa_offline'
                        : 'avaliacao_offline';


                const filename =
                    `${prefixo}_${nomeAvaliador}`;


                const pdfBuffer =
                    await generatePdfBuffer(

                        'relatorio_offline',

                        dados,

                        filename
                    );


                res.setHeader(
                    'Content-Type',
                    'application/pdf'
                );


                res.setHeader(
                    'Content-Disposition',
                    `attachment; filename="${filename}.pdf"`
                );


                return res.send(
                    pdfBuffer
                );
            }


            // =================================================
            // VÁRIOS AVALIADORES -> ZIP
            // =================================================

            const nomeFeira =
                limparNomeArquivo(
                    feira.nome
                );


            const prefixoZip =
                somenteCapa
                    ? 'capas_offline'
                    : 'relatorios_offline';


            const nomeZip =
                `${prefixoZip}_${nomeFeira}.zip`;


            res.setHeader(
                'Content-Type',
                'application/zip'
            );


            res.setHeader(
                'Content-Disposition',
                `attachment; filename="${nomeZip}"`
            );


            // =================================================
            // CRIAR ZIP
            // =================================================

            const archive = new ZipArchive({
                zlib: {
                    level: 9
                }
            });


            // Total de bytes escritos
            archive.on(
                'warning',
                err => {

                    if (
                        err.code ===
                        'ENOENT'
                    ) {

                        console.warn(
                            'Aviso ao gerar ZIP:',
                            err
                        );

                    } else {

                        console.error(
                            'Aviso crítico no ZIP:',
                            err
                        );
                    }
                }
            );


            archive.on(
                'error',
                err => {

                    console.error(
                        'Erro no arquivo ZIP:',
                        err
                    );


                    if (!res.destroyed) {

                        res.destroy(
                            err
                        );
                    }
                }
            );


            archive.pipe(
                res
            );


            // =================================================
            // GERAR PDF PARA CADA AVALIADOR
            // =================================================

            for (
                const avaliador
                of avaliadoresOrdenados
            ) {

                const dados =
                    await prepararRelatorioAvaliador(
                        avaliador
                    );


                const nomeAvaliador =
                    limparNomeArquivo(
                        avaliador.nome
                    );


                const prefixo =
                    somenteCapa
                        ? 'capa'
                        : 'avaliacao_offline';


                const filename =
                    `${prefixo}_${nomeAvaliador}`;


                const pdfBuffer =
                    await generatePdfBuffer(

                        'relatorio_offline',

                        dados,

                        filename
                    );


                archive.append(
                    pdfBuffer,
                    {
                        name:
                            `${filename}.pdf`
                    }
                );
            }


            // =================================================
            // FINALIZAR ZIP
            // =================================================

            await archive.finalize();


        } catch (err) {

            console.error(
                'Erro ao gerar relatório offline em lote:',
                err
            );


            if (!res.headersSent) {

                req.flash(
                    'error_msg',
                    'Erro ao gerar os relatórios offline. ' +
                    err.message
                );


                return res.redirect(
                    '/admin/dashboard?tab=relatorios'
                );
            }
        }
    }
);

// Gera PDF de Avaliadores com dados extras
router.get('/pdf-avaliadores/:feiraId', verificarAdminEscola, async (req, res) => {
  const { feiraId } = req.params;
  const adminEscolaId = req.session.adminEscola.escolaId;

  try {
    if (!feiraId || !mongoose.Types.ObjectId.isValid(feiraId)) {
      req.flash('error_msg', 'ID da feira inválido para o relatório.');
      return res.redirect('/admin/dashboard?tab=relatorios');
    }

    const feira = await Feira.findOne({ _id: feiraId, escolaId: adminEscolaId }).lean();
    if (!feira) {
      req.flash('error_msg', 'Feira não encontrada.');
      return res.redirect('/admin/dashboard?tab=relatorios');
    }

    const avaliadores = await Avaliador.find({ escolaId: adminEscolaId, feira: feira._id }).lean();
    if (!avaliadores || avaliadores.length === 0) {
      req.flash('error_msg', 'Nenhum avaliador encontrado.');
      return res.redirect('/admin/dashboard?tab=relatorios');
    }

    res.render('admin/pdf-avaliadores', {
      layout: false,
      titulo: `Relatório de Avaliadores - ${feira.nome}`,
      feira,
      avaliadores
    });

  } catch (err) {
    console.error('Erro ao gerar visualização do relatório de avaliadores:', err);
    req.flash('error_msg', 'Erro ao gerar visualização do relatório.');
    res.redirect('/admin/dashboard?tab=relatorios');
  }
});

// ✅ Rota para gerar o PDF de avaliadores usando generatePdfReport padronizado
router.get('/relatorio/avaliadores/pdf/:feiraId', verificarAdminEscola, async (req, res) => {
  const { feiraId } = req.params;
  const adminEscolaId = req.session.adminEscola.escolaId;

  try {
    if (!feiraId || !mongoose.Types.ObjectId.isValid(feiraId)) {
      req.flash('error_msg', 'ID da feira inválido para o relatório.');
      return res.redirect('/admin/dashboard?tab=relatorios');
    }

    const feira = await Feira.findOne({ _id: feiraId, escolaId: adminEscolaId }).lean();
    if (!feira) {
      req.flash('error_msg', 'Feira não encontrada.');
      return res.redirect('/admin/dashboard?tab=relatorios');
    }

    const avaliadores = await Avaliador.find({ escolaId: adminEscolaId, feira: feira._id }).lean();
    if (!avaliadores || avaliadores.length === 0) {
      req.flash('error_msg', 'Nenhum avaliador encontrado.');
      return res.redirect('/admin/dashboard?tab=relatorios');
    }

    const formatarData = (dateString) => {
      if (!dateString) return 'N/A';
      const date = new Date(dateString);
      const day = String(date.getDate()).padStart(2, '0');
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const year = date.getFullYear();
      return `${day}/${month}/${year}`;
    };

    const dataForReport = {
      titulo: `Relatório de Avaliadores - ${feira.nome}`,
      feira,
      avaliadores,
      formatarData
    };

    const filename = `relatorio_avaliadores_${feira.nome.replace(/\s/g, '_')}`;

    await generatePdfReport(req, res, 'pdf-avaliadores', dataForReport, filename);

  } catch (err) {
    console.error('Erro ao gerar relatório de avaliadores:', err);
    if (!res.headersSent) {
      req.flash('error_msg', 'Erro ao gerar relatório: ' + err.message);
      res.redirect('/admin/dashboard?tab=relatorios');
    }
  }
});

// ===========================================
// ROTAS DE CONFIGURAÇÃO (ADMIN)
// ===========================================

// Atualizar informações da escola (POST)
router.post('/escola', verificarAdminEscola, async (req, res) => {
    const { id, nome, endereco, telefone, email, descricao, diretor, responsavel } = req.body;
    const adminEscolaId = req.session.adminEscola.escolaId;

    try {
        // O administrador só pode atualizar a escola já vinculada à sua sessão.
        // A criação e a troca de vínculo de escolas são operações administrativas,
        // não devem estar disponíveis nesta rota.
        if (
            !id ||
            !mongoose.Types.ObjectId.isValid(id) ||
            String(id) !== String(adminEscolaId)
        ) {
            req.flash('error_msg', 'Escola inválida ou você não tem permissão para editá-la.');
            return res.redirect('/admin/dashboard?tab=configuracoes');
        }

        const updatedEscola = await Escola.findOneAndUpdate(
            { _id: adminEscolaId },
            { nome, endereco, telefone, email, descricao, diretor, responsavel },
            { new: true, runValidators: true }
        );

        if (!updatedEscola) {
            req.flash('error_msg', 'Escola não encontrada ou você não tem permissão para editá-la.');
            return res.redirect('/admin/dashboard?tab=configuracoes');
        }

        req.flash('success_msg', 'Informações da escola atualizadas com sucesso!');
        return res.redirect('/admin/dashboard?tab=configuracoes');
    } catch (err) {
        console.error('Erro ao salvar informações da escola:', err);
        req.flash('error_msg', 'Erro ao salvar informações da escola.');
        return res.redirect('/admin/dashboard?tab=configuracoes');
    }
});

// Atualizar datas da feira ativa (POST)
router.post('/configuracoes/feiradata', verificarAdminEscola, async (req, res) => {
    const { feiraId, inicioFeira, fimFeira } = req.body;
    const adminEscolaId = req.session.adminEscola.escolaId;

    // Validação de ID antes de tentar a operação no banco
    if (!feiraId || !mongoose.Types.ObjectId.isValid(feiraId)) {
        req.flash('error_msg', 'ID da feira inválido para atualização de datas.');
        return res.redirect('/admin/dashboard?tab=configuracoes');
    }

    try {
        // Atualiza a feira, garantindo que ela pertence à escola do admin logado
        const updatedFeira = await Feira.findOneAndUpdate(
            { _id: feiraId, escolaId: adminEscolaId }, // Encontra pelo ID E pela escola (USANDO escolaId AQUI)
            { inicioFeira, fimFeira },
            { new: true }
        );

        if (!updatedFeira) {
            req.flash('error_msg', 'Feira não encontrada ou você não tem permissão para atualizar suas datas.');
            return res.redirect('/admin/dashboard?tab=configuracoes');
        }

        req.flash('success_msg', 'Datas da feira atualizadas com sucesso!');
        res.redirect('/admin/dashboard?tab=configuracoes');
    } catch (err) {
        console.error('Erro ao atualizar datas da feira:', err);
        req.flash('error_msg', 'Erro ao atualizar datas da feira. Detalhes: ' + err.message);
        res.redirect('/admin/dashboard?tab=configuracoes');
    }
});

// Atualizar dados da escola (POST)
router.post('/escola/atualizar', verificarAdminEscola, uploadLogo.single('logo'), validarTokenCsrf, async (req, res) => {
  const escolaId = req.session.adminEscola.escolaId;
  const { nome, telefone, endereco } = req.body;

  try {
    const updateData = {
      nome,
      telefone,
      endereco
    };

    // Se enviou uma nova logo, salva a URL gerada pelo Cloudinary
if (req.file && req.file.path) {
  updateData.logo = req.file.path;
}

    await Escola.findByIdAndUpdate(escolaId, updateData);

    req.flash('success_msg', 'Dados da escola atualizados com sucesso!');
    res.redirect('/admin/dashboard?tab=tab-configuracoes');
  } catch (err) {
    console.error('Erro ao atualizar dados da escola:', err);
    req.flash('error_msg', 'Erro ao atualizar os dados da escola.');
    res.redirect('/admin/dashboard?tab=tab-configuracoes');
  }
});

router.post('/suporte', async (req, res) => {
  const { mensagem } = req.body;

  if (!mensagem) {
    req.flash('error_msg', 'Mensagem não pode estar vazia.');
    return res.redirect('/suporte');
  }

  let autorId = '';
let autorNome = '';
let autorEmail = '';
let autorTipo = '';

  if (req.session.superadmin) {
  autorNome = req.session.superadmin.nome;
  autorEmail = req.session.superadmin.email;
  autorTipo = 'SUPERADM';
} else if (req.session.adminEscola) {
  autorId = req.session.adminEscola._id;
  autorTipo = 'ADM';
} else {
  req.flash('error_msg', 'Usuário não autenticado.');
  return res.redirect('/suporte');
}

  await Mensagem.create({
  autorId,
  autorNome,
  autorEmail,
  autorTipo,
  mensagem,
  dataEnvio: new Date()
});

  req.flash('success_msg', 'Mensagem enviada com sucesso.');
  res.redirect('/suporte');
});

router.post('/dashboard/suporte', verificarAdminEscola, async (req, res) => {
  const { mensagem } = req.body;
  const autorId = req.session.adminEscola.id;

  if (!mensagem) {
    req.flash('error_msg', 'Por favor, escreva uma mensagem.');
    return res.redirect('/admin/dashboard?tab=suporte');
  }
  console.log('Sessão atual:', req.session);

  try {
    const novaMensagem = new Mensagem({
      autorId,
      autorTipo: 'ADM',
      mensagem
    });

    await novaMensagem.save();

    res.redirect('/admin/dashboard?tab=suporte');
  } catch (err) {
    console.error('Erro ao enviar mensagem:', err);
    req.flash('error_msg', 'Erro ao enviar mensagem.');
    res.redirect('/admin/dashboard?tab=suporte');
  }
});


module.exports = router;
