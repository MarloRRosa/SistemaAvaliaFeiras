// routes/avaliador.js

const express = require('express');
const router = express.Router();

const mongoose = require('mongoose');

const Avaliador = require('../models/Avaliador');
const Projeto = require('../models/Projeto');
const Avaliacao = require('../models/Avaliacao');
const Criterio = require('../models/Criterio');
const Feira = require('../models/Feira');
const Escola = require('../models/Escola');
const Feedback = require('../models/Feedback');

const QRCode = require('qrcode');
const { hashPin, hashAccessToken } = require('../utils/avaliadorCredentials');
const { validarTokenCsrf } = require('../utils/csrf');

// Limite compartilhado entre instâncias usando MongoDB.
const crypto = require('crypto');
const JANELA_PIN_MS = 15 * 60 * 1000;
const MAX_TENTATIVAS_PIN = 10;
let indiceTentativasPinPromise;

function chaveTentativasPin(req) {
    const ip = req.ip || req.socket.remoteAddress || 'desconhecido';
    const segredo = process.env.AVALIADOR_PIN_SECRET || process.env.SESSION_SECRET || 'desenvolvimento-local';
    return crypto.createHmac('sha256', segredo).update(ip).digest('hex');
}

async function limitarTentativasPin(req, res, next) {
    try {
        const agora = new Date();
        const limite = new Date(agora.getTime() - JANELA_PIN_MS);
        const collection = mongoose.connection.collection('login_attempts');

        if (!indiceTentativasPinPromise) {
            indiceTentativasPinPromise = collection.createIndex(
                { expiresAt: 1 },
                { expireAfterSeconds: 0, name: 'ttl_login_attempts' }
            ).catch(err => {
                indiceTentativasPinPromise = null;
                throw err;
            });
        }
        await indiceTentativasPinPromise;

        const chave = chaveTentativasPin(req);
        const registro = await collection.findOneAndUpdate(
            { _id: chave },
            [{
                $set: {
                    count: {
                        $cond: [
                            { $gt: [{ $ifNull: ['$windowStartedAt', new Date(0)] }, limite] },
                            { $add: [{ $ifNull: ['$count', 0] }, 1] },
                            1
                        ]
                    },
                    windowStartedAt: {
                        $cond: [
                            { $gt: [{ $ifNull: ['$windowStartedAt', new Date(0)] }, limite] },
                            '$windowStartedAt',
                            agora
                        ]
                    },
                    expiresAt: {
                        $cond: [
                            { $gt: [{ $ifNull: ['$windowStartedAt', new Date(0)] }, limite] },
                            '$expiresAt',
                            new Date(agora.getTime() + JANELA_PIN_MS)
                        ]
                    }
                }
            }],
            { upsert: true, returnDocument: 'after' }
        );

        const documentoTentativas = registro && registro.value ? registro.value : registro;
        const tentativas = documentoTentativas && documentoTentativas.count;
        if (!Number.isInteger(tentativas)) {
            throw new Error('Contador de tentativas não retornou um registro válido.');
        }
        if (tentativas > MAX_TENTATIVAS_PIN) {
            return res.status(429).render('avaliador/login', {
                titulo: 'Login do Avaliador', layout: 'layouts/public',
                error_msg: ['Muitas tentativas. Aguarde 15 minutos e tente novamente.'],
                success_msg: []
            });
        }

        req.chaveTentativasPin = chave;
        return next();
    } catch (err) {
        console.error('Erro ao verificar limite de tentativas do PIN:', err);
        return res.status(503).render('avaliador/login', {
            titulo: 'Login do Avaliador', layout: 'layouts/public',
            error_msg: ['Não foi possível validar o acesso agora. Tente novamente em instantes.'],
            success_msg: []
        });
    }
}

function iniciarSessaoAvaliador(req, res, avaliador, destino = '/avaliador/dashboard') {
    req.session.regenerate(err => {
        if (err) {
            console.error('Erro ao regenerar sessão do avaliador:', err);
            return res.status(500).send('Não foi possível iniciar a sessão. Tente novamente.');
        }
        req.session.avaliador = {
            id: avaliador._id.toString(),
            nome: avaliador.nome,
            escolaId: avaliador.escolaId.toString(),
            feira: avaliador.feira.toString()
        };
        req.flash('success_msg', 'Login realizado com sucesso!');
        req.session.save(saveErr => {
            if (saveErr) {
                console.error('Erro ao salvar sessão do avaliador:', saveErr);
                return res.status(500).send('Não foi possível salvar sua sessão. Tente novamente.');
            }
            return res.redirect(destino);
        });
    });
}


// Confirma que os vínculos do avaliador ainda existem e que a feira
// pertence à mesma escola cadastrada no avaliador.
async function vinculoAvaliadorValido(avaliador) {
    if (
        !avaliador ||
        !mongoose.Types.ObjectId.isValid(avaliador.escolaId) ||
        !mongoose.Types.ObjectId.isValid(avaliador.feira)
    ) {
        return false;
    }

    const escolaExiste = await Escola.exists({ _id: avaliador.escolaId });
    if (!escolaExiste) return false;

    return Boolean(await Feira.exists({
        _id: avaliador.feira,
        escolaId: avaliador.escolaId
    }));
}

// ============================================================
// MIDDLEWARE - VERIFICAR AVALIADOR
// ============================================================

async function verificarAvaliador(req, res, next) {
    try {
        if (res.headersSent) {
            console.warn('Headers já enviados em verificarAvaliador, abortando.');
            return;
        }

        if (!req.session || !req.session.avaliador) {
            req.flash('error_msg', 'Acesso não autorizado. Informe seu PIN.');
            return res.redirect('/avaliador/login');
        }

        const avaliador = await Avaliador.findById(
            req.session.avaliador.id
        );

        const vinculoValido = avaliador && await vinculoAvaliadorValido(avaliador);
        if (!avaliador || !avaliador.ativo || !vinculoValido) {
            const avaliadorId = req.session.avaliador.id;
            await mongoose.connection.collection('sessions').deleteMany({
                'session.avaliador.id': String(avaliadorId)
            });
            return req.session.destroy(err => {
                if (err) console.error('Erro ao encerrar sessão inválida do avaliador:', err);
                if (!res.headersSent) return res.redirect('/avaliador/login');
            });
        }

        // Mantém o avaliador completo disponível nas rotas
        res.locals.avaliador = avaliador;

        next();

    } catch (err) {
        console.error('Erro no middleware verificarAvaliador:', err);

        if (!res.headersSent) {
            req.flash(
                'error_msg',
                'Erro ao verificar acesso do avaliador.'
            );

            return res.redirect('/avaliador/login');
        }
    }
}


// ============================================================
// LOGIN
// ============================================================

router.get('/login', (req, res) => {
    // O middleware global já consome as mensagens flash e as disponibiliza
    // em res.locals. Não chamar req.flash novamente, pois isso as apagaria.
    res.render('avaliador/login', {
        titulo: 'Login do Avaliador',
        layout: 'layouts/public',
        error_msg: res.locals.error_msg || [],
        success_msg: res.locals.success_msg || []
    });
});


// ============================================================
// VALIDAR PIN
// ============================================================

router.post('/login', validarTokenCsrf, limitarTentativasPin, async (req, res) => {
    try {
        const pinInformado = typeof req.body.pin === 'string' ? req.body.pin.trim().toUpperCase() : '';
        if (!/^[A-Z0-9]{4,6}$/.test(pinInformado)) {
            req.flash('error_msg', 'PIN inválido ou avaliador inativo.');
            return res.redirect('/avaliador/login');
        }

        const pinHash = hashPin(pinInformado);
        let avaliador = await Avaliador.findOne({ pinHash })
            .select('+pinHash +pin')
            .populate('projetosAtribuidos');

        // Compatibilidade temporária: localiza também cadastros legados.
        if (!avaliador) {
            avaliador = await Avaliador.findOne({ pin: pinInformado })
                .select('+pin +pinHash')
                .populate('projetosAtribuidos');
        }

        if (!avaliador) {
            req.flash('error_msg', 'PIN inválido. Confira o código informado e tente novamente.');
            return res.redirect('/avaliador/login');
        }

        if (!avaliador.ativo) {
            req.flash(
                'error_msg',
                avaliador.statusAvaliacaoGeral
                    ? 'Suas avaliações já foram finalizadas. Por isso, seu acesso foi desativado e não é mais possível entrar ou alterar as notas.'
                    : 'Este acesso foi desativado pela organização da feira. Entre em contato com a equipe responsável.'
            );
            return res.redirect('/avaliador/login');
        }

        // Converte o PIN legado somente para avaliadores que ainda estão ativos.
        if (!avaliador.pinHash) {
            avaliador.pinHash = pinHash;
            // O PIN legado permanece até a migração remover o índice único antigo
            // e limpar todos os documentos de forma coordenada.
            await avaliador.save();
        }

        if (!(await vinculoAvaliadorValido(avaliador))) {
            req.flash('error_msg', 'O cadastro do avaliador possui vínculo inválido de escola ou feira. Solicite a correção ao administrador.');
            return res.redirect('/avaliador/login');
        }

        if (req.chaveTentativasPin) await mongoose.connection.collection('login_attempts').deleteOne({ _id: req.chaveTentativasPin });
        return iniciarSessaoAvaliador(req, res, avaliador);
    } catch (err) {
        console.error('Erro no login do avaliador:', err);
        if (!res.headersSent) {
            req.flash('error_msg', 'Erro ao tentar autenticar. Verifique os dados e tente novamente.');
            return res.redirect('/avaliador/login');
        }
    }
});


// ============================================================
// DASHBOARD DO AVALIADOR
// ============================================================
// IMPORTANTE:
// O dashboard NÃO utiliza mais todos os critérios da feira.
// O status de cada projeto é calculado somente pelos critérios
// existentes em projeto.criterios.
// ============================================================

router.get('/dashboard', verificarAvaliador, async (req, res) => {
    if (res.headersSent) {
        return;
    }
    try {
        const avaliadorData = res.locals.avaliador;
        const escolaDoAvaliador = await Escola.findById(
    avaliadorData.escolaId
).lean();

const feiraDoAvaliador = await Feira.findById(
    avaliadorData.feira
).lean();

        // Carrega apenas projetos atribuídos que também pertencem à escola e à feira
        // registradas no cadastro do avaliador. Isso evita exibir vínculos inconsistentes.
        const projetosAtribuidosValidos = await Projeto.find({
            _id: { $in: avaliadorData.projetosAtribuidos || [] },
            escolaId: avaliadorData.escolaId,
            feira: avaliadorData.feira
        });
        const projetosComStatus = await Promise.all(
            projetosAtribuidosValidos.map(async (projeto) => {

                // ------------------------------------------------
                // CRITÉRIOS DO PRÓPRIO PROJETO
                // ------------------------------------------------
                const criteriosDoProjeto = [...new Set(
                    (Array.isArray(projeto.criterios) ? projeto.criterios : [])
                        .map(criterio => String(criterio))
                )];
                const totalCriteriosProjeto = criteriosDoProjeto.length;

                // ------------------------------------------------
                // BUSCAR AVALIAÇÃO DESTE AVALIADOR PARA ESTE PROJETO
                // ------------------------------------------------
                const avaliacao = await Avaliacao.findOne({
                    avaliador: avaliadorData._id,
                    projeto: projeto._id,
                    feira: projeto.feira,
                    escolaId: projeto.escolaId,
                    status: { $ne: 'anulada' }
                }).lean();
                const criteriosAvaliados = avaliacao && Array.isArray(avaliacao.itens)
                    ? new Set(avaliacao.itens
                        .filter(item => {
                            const criterioId = String(item.criterio);
                            const pertenceAoProjeto = criteriosDoProjeto.some(
                                criterio => String(criterio) === criterioId
                            );
                            const possuiNota = Number.isInteger(item.nota) &&
                                item.nota >= 5 && item.nota <= 10;
                            return pertenceAoProjeto && possuiNota;
                        })
                        .map(item => String(item.criterio))
                    ).size
                    : 0;

                // ------------------------------------------------
                // STATUS
                // ------------------------------------------------
                let statusAvaliacao = 'Pendente';
                let corStatus = 'text-yellow-600';
                // Projeto sem critérios:
                // não deveria normalmente acontecer, mas tratamos
                // de maneira segura.
                if (totalCriteriosProjeto === 0) {
                    if (avaliacao) {
                        statusAvaliacao = 'Avaliado';
                        corStatus = 'text-green-600';
                    }
                } else if (
                    criteriosAvaliados === totalCriteriosProjeto
                ) {
                    statusAvaliacao = 'Avaliado';
                    corStatus = 'text-green-600';
                } else if (criteriosAvaliados > 0) {
                    statusAvaliacao = 'Em Processo';
                    corStatus = 'text-orange-600';
                }
                return {
                    ...projeto.toObject(),

                    // Informações úteis para a view
                    totalCriterios: totalCriteriosProjeto,
                    criteriosAvaliados,
                    statusAvaliacao,
                    corStatus,
                    avaliadoPorAvaliador:
                        statusAvaliacao === 'Avaliado'
                };
            })
        );

        const todosProjetosAvaliados =
            projetosComStatus.length > 0 &&
            projetosComStatus.every(
                projeto =>
                    projeto.statusAvaliacao === 'Avaliado'
            );
        res.render('avaliador/dashboard', {
            escola: escolaDoAvaliador,
            feira: feiraDoAvaliador,
            titulo: 'Meus Projetos',
            projetos: projetosComStatus,
            avaliador: avaliadorData,
            todosProjetosAvaliados,
            layout: 'layouts/public',
            error_msg: req.flash('error_msg'),
            success_msg: req.flash('success_msg')
        });
    } catch (err) {
        console.error(
            'Erro ao carregar projetos do avaliador:',
            err
        );
        if (!res.headersSent) {
            req.flash(
                'error_msg',
                'Erro ao carregar seus projetos. Detalhes: ' +
                err.message
            );
            return res.redirect('/avaliador/login');
        }
    }
});

// ============================================================
// TELA DE AVALIAÇÃO DO PROJETO
// ============================================================
// IMPORTANTE:
// Aqui está a principal correção.
// Os critérios vêm de projeto.criterios.
// ============================================================
router.get(
    '/avaliar/:projetoId',
    verificarAvaliador,
    async (req, res) => {
        if (res.headersSent) {
            return;
        }
        try {
            const { projetoId } = req.params;
            const avaliadorData = res.locals.avaliador;
            if (!mongoose.Types.ObjectId.isValid(projetoId)) {
                req.flash(
                    'error_msg',
                    'ID do projeto inválido.'
                );
                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // BUSCAR PROJETO
            // ------------------------------------------------
            const projeto = await Projeto.findById(projetoId)
                .lean();
            if (!projeto) {
                req.flash(
                    'error_msg',
                    'Projeto não encontrado.'
                );
                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // VALIDAR ESCOLA
            // ------------------------------------------------
            if (
                String(projeto.escolaId) !==
                String(avaliadorData.escolaId)
            ) {
                req.flash(
                    'error_msg',
                    'Este projeto não pertence à sua escola.'
                );
                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // VALIDAR FEIRA
            // ------------------------------------------------
            if (
                String(projeto.feira) !==
                String(avaliadorData.feira)
            ) {
                req.flash(
                    'error_msg',
                    'Este projeto não pertence à feira do avaliador.'
                );
                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // VALIDAR SE O PROJETO ESTÁ ATRIBUÍDO AO AVALIADOR
            // ------------------------------------------------
            const avaliadorAtualizado =
                await Avaliador.findById(
                    avaliadorData._id
                ).lean();

            const projetoAtribuido =
                avaliadorAtualizado &&
                Array.isArray(
                    avaliadorAtualizado.projetosAtribuidos
                ) &&
                avaliadorAtualizado.projetosAtribuidos.some(
                    id => String(id) === String(projeto._id)
                );

            if (!projetoAtribuido) {

                req.flash(
                    'error_msg',
                    'Este projeto não está atribuído a você.'
                );

                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // PEGAR SOMENTE OS IDs DOS CRITÉRIOS DO PROJETO
            // ------------------------------------------------

            const criteriosDoProjeto = Array.isArray(
                projeto.criterios
            )
                ? projeto.criterios
                : [];

            // ------------------------------------------------
            // BUSCAR SOMENTE OS CRITÉRIOS DO PROJETO
            // ------------------------------------------------

            let criterios = [];

            if (criteriosDoProjeto.length > 0) {

                criterios = await Criterio.find({
                    _id: {
                        $in: criteriosDoProjeto
                    },

                    // Segurança adicional
                    feira: projeto.feira,
                    escolaId: projeto.escolaId

                })
                    .sort({ ordemDesempate: 1, nome: 1 })
                    .lean();
            }

            // ------------------------------------------------
            // AVALIAÇÃO EXISTENTE
            // ------------------------------------------------

            const avaliacaoExistente =
               await Avaliacao.findOne({
                avaliador: avaliadorData._id,
                projeto: projetoId,
                feira: projeto.feira,
                escolaId: projeto.escolaId
            }).populate('itens.criterio');
// ------------------------------------------------
// PROTEGER AVALIAÇÃO ANULADA
// ------------------------------------------------
// Se a avaliação foi anulada administrativamente,
// ela permanece no banco apenas como histórico.
// O avaliador não pode abrir essa avaliação para
// editar ou sobrescrever o registro anulado.
// ------------------------------------------------
if (
    avaliacaoExistente &&
    avaliacaoExistente.status === 'anulada'
) {
    req.flash(
        'error_msg',
        'Esta avaliação foi anulada administrativamente e não pode mais ser editada.'
    );
    return res.redirect(
        '/avaliador/dashboard'
    );
}
            // ------------------------------------------------
            // RENDER
            // ------------------------------------------------
            res.render('avaliador/avaliar_projeto', {
                titulo: `Avaliar: ${projeto.titulo}`,
                projeto,
                criterios,
                avaliador: avaliadorData,
                avaliacaoExistente,
                layout: 'layouts/public',
                error_msg: req.flash('error_msg'),
                success_msg: req.flash('success_msg')
            });
        } catch (err) {
            console.error(
                'Erro ao carregar página de avaliação:',
                err
            );
            if (!res.headersSent) {
                req.flash(
                    'error_msg',
                    'Erro ao carregar a página de avaliação do projeto. Detalhes: ' +
                    err.message
                );
                return res.redirect('/avaliador/dashboard');
            }
        }
    }
);
// ============================================================
// SALVAR AVALIAÇÃO
// ============================================================
// IMPORTANTE:
// Somente critérios presentes em projeto.criterios podem ser
// avaliados e salvos.
// ============================================================
router.post(
    '/avaliar/:projetoId',
    validarTokenCsrf,
    verificarAvaliador,
    async (req, res) => {

        const { projetoId } = req.params;

        try {

            const avaliadorData = res.locals.avaliador;

            const {
                criterios: criteriosRecebidos
            } = req.body;

            // ------------------------------------------------
            // VERIFICAR SE O AVALIADOR JÁ FINALIZOU
            // ------------------------------------------------

            if (avaliadorData.statusAvaliacaoGeral) {

                req.flash(
                    'error_msg',
                    'Suas avaliações já foram finalizadas. Não é possível editar.'
                );

                return res.redirect(
                    '/avaliador/dashboard'
                );
            }

            // ------------------------------------------------
            // VALIDAR ID E BUSCAR PROJETO
            // ------------------------------------------------

            if (!mongoose.Types.ObjectId.isValid(projetoId)) {
                req.flash('error_msg', 'ID do projeto inválido.');
                return res.redirect('/avaliador/dashboard');
            }

            const projeto = await Projeto.findById(projetoId).lean();

            if (!projeto) {

                req.flash(
                    'error_msg',
                    'Projeto não encontrado.'
                );

                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // VALIDAR ESCOLA
            // ------------------------------------------------

            if (
                String(projeto.escolaId) !==
                String(avaliadorData.escolaId)
            ) {

                req.flash(
                    'error_msg',
                    'Este projeto não pertence à sua escola.'
                );

                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // VALIDAR FEIRA
            // ------------------------------------------------

            if (
                String(projeto.feira) !==
                String(avaliadorData.feira)
            ) {

                req.flash(
                    'error_msg',
                    'Este projeto não pertence à feira do avaliador.'
                );

                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // VALIDAR ATRIBUIÇÃO
            // ------------------------------------------------

            const avaliadorCompleto = await Avaliador.findOne({
                _id: avaliadorData._id,
                escolaId: avaliadorData.escolaId,
                feira: avaliadorData.feira,
                ativo: true,
                statusAvaliacaoGeral: { $ne: true },
                projetosAtribuidos: projeto._id
            }).lean();

            if (!avaliadorCompleto) {

                req.flash(
                    'error_msg',
                    'Este projeto não está atribuído a você.'
                );

                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // CRITÉRIOS DO PROJETO
            // ------------------------------------------------

            const criteriosDoProjeto =
                Array.isArray(projeto.criterios)
                    ? projeto.criterios
                    : [];

            const criteriosDoProjetoIds =
                new Set(
                    criteriosDoProjeto.map(id => String(id))
                );

            // Confirma que cada critério do projeto pertence à mesma
            // escola e feira. Não basta confiar apenas nos IDs gravados
            // no array do projeto.
            const criteriosValidos = await Criterio.find({
                _id: { $in: [...criteriosDoProjetoIds] },
                escolaId: projeto.escolaId,
                feira: projeto.feira
            }).select('_id').lean();

            if (criteriosValidos.length !== criteriosDoProjetoIds.size) {
                req.flash('error_msg', 'O projeto possui critérios inválidos ou vinculados a outra escola/feira. Solicite a correção ao administrador.');
                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // BUSCAR AVALIAÇÃO EXISTENTE
            // ------------------------------------------------
            let avaliacaoExistente =
                await Avaliacao.findOne({
                    avaliador: avaliadorData._id,
                    projeto: projetoId,
                    feira: projeto.feira,
                    escolaId: projeto.escolaId
                });
            if (
                avaliacaoExistente &&
                avaliacaoExistente.status === 'anulada'
                ) {
            req.flash(
            'error_msg',
            'Esta avaliação foi anulada administrativamente e não pode ser alterada.'
            );
    return res.redirect(
        '/avaliador/dashboard'
    );
}
            // ------------------------------------------------
            // CRIAR NOVA AVALIAÇÃO
            // ------------------------------------------------

            if (!avaliacaoExistente) {

                avaliacaoExistente =
                    new Avaliacao({

                        avaliador:
                            avaliadorData._id,

                        projeto:
                            projetoId,

                        feira:
                            projeto.feira,

                        escolaId:
                            projeto.escolaId,

                        itens: []
                    });
            }

            // ------------------------------------------------
            // MANTER SOMENTE ITENS DE CRITÉRIOS DO PROJETO
            // ------------------------------------------------

            let novosItensAvaliacao =
                Array.isArray(avaliacaoExistente.itens)
                    ? avaliacaoExistente.itens
                        .filter(item =>
                            criteriosDoProjetoIds.has(
                                String(item.criterio)
                            )
                        )
                        .map(item => ({
                            ...item.toObject()
                        }))
                    : [];

            const novosItensMap =
                new Map(
                    novosItensAvaliacao.map(
                        item => [
                            String(item.criterio),
                            item
                        ]
                    )
                );

            // ------------------------------------------------
            // NORMALIZAR BODY
            // ------------------------------------------------

            const dadosRecebidos =
                criteriosRecebidos &&
                typeof criteriosRecebidos === 'object'
                    ? criteriosRecebidos
                    : {};

            // ------------------------------------------------
            // PROCESSAR SOMENTE CRITÉRIOS DO PROJETO
            // ------------------------------------------------

            for (
                const criterioId
                of criteriosDoProjetoIds
            ) {

                const dados =
                    dadosRecebidos[criterioId];

                // Se o formulário não enviou este critério,
                // simplesmente não altera nada.
                if (!dados) {
                    continue;
                }

                const nota =
                    dados.nota;

                const comentario =
                    typeof dados.comentario === 'string'
                        ? dados.comentario.trim()
                        : '';

                // ------------------------------------------------
                // NOTA VAZIA
                // ------------------------------------------------

                if (
                    nota === undefined ||
                    nota === null ||
                    nota === ''
                ) {

                    const itemExistente =
                        novosItensMap.get(criterioId);

                    if (itemExistente) {
                        itemExistente.comentario =
                            comentario;
                    }

                    continue;
                }

                // ------------------------------------------------
                // VALIDAR NOTA
                // ------------------------------------------------

                const notaNum = Number(nota);

                if (
                    !Number.isInteger(notaNum) ||
                    notaNum < 5 ||
                    notaNum > 10
                ) {

                    const criterio =
                        await Criterio.findById(
                            criterioId
                        ).lean();

                    req.flash(
                        'error_msg',
                        `Nota inválida para o critério "${criterio?.nome || 'selecionado'}". As notas devem ser entre 5 e 10.`
                    );

                    return res.redirect(
                        `/avaliador/avaliar/${projetoId}`
                    );
                }

                // ------------------------------------------------
                // ATUALIZAR ITEM EXISTENTE
                // ------------------------------------------------

                const itemExistente =
                    novosItensMap.get(criterioId);

                if (itemExistente) {

                    itemExistente.nota =
                        notaNum;

                    itemExistente.comentario =
                        comentario;

                } else {

                    // ------------------------------------------------
                    // CRIAR NOVO ITEM
                    // ------------------------------------------------

                    const novoItem = {

                        criterio:
                            criterioId,

                        nota:
                            notaNum,

                        comentario
                    };

                    novosItensAvaliacao.push(
                        novoItem
                    );

                    novosItensMap.set(
                        criterioId,
                        novoItem
                    );
                }
            }

            // ------------------------------------------------
            // SEGURANÇA EXTRA:
            // NÃO PERMITIR CRITÉRIOS QUE NÃO PERTENCEM AO PROJETO
            // ------------------------------------------------

            novosItensAvaliacao =
                novosItensAvaliacao.filter(
                    item =>
                        criteriosDoProjetoIds.has(
                            String(item.criterio)
                        )
                );

            avaliacaoExistente.itens =
                novosItensAvaliacao;

            // ------------------------------------------------
            // MARCAR COMO INICIADA
            // ------------------------------------------------

            avaliacaoExistente.finalizadaPorAvaliador =
                avaliacaoExistente.itens.some(
                    item =>
                        item.nota !== undefined &&
                        item.nota !== null
                );

            // Reserva atomicamente uma janela curta para a gravação.
            // A finalização só poderá ocorrer quando não houver gravação ativa.
            const lockToken = crypto.randomUUID();
            const lockAgora = new Date();
            const lockAte = new Date(lockAgora.getTime() + 10 * 60 * 1000);

            const avaliadorComLock = await Avaliador.findOneAndUpdate(
                {
                    _id: avaliadorData._id,
                    escolaId: avaliadorData.escolaId,
                    feira: avaliadorData.feira,
                    ativo: true,
                    statusAvaliacaoGeral: { $ne: true },
                    projetosAtribuidos: projeto._id,
                    $or: [
                        { avaliacaoSaveLockUntil: { $exists: false } },
                        { avaliacaoSaveLockUntil: null },
                        { avaliacaoSaveLockUntil: { $lte: lockAgora } }
                    ]
                },
                {
                    $set: {
                        avaliacaoSaveLockToken: lockToken,
                        avaliacaoSaveLockUntil: lockAte
                    }
                },
                { returnDocument: 'after' }
            );

            if (!avaliadorComLock) {
                req.flash(
                    'error_msg',
                    'Não foi possível salvar: seu acesso foi encerrado ou outra gravação está em andamento. Atualize a página e tente novamente.'
                );
                return res.redirect('/avaliador/dashboard');
            }

            try {
                await avaliacaoExistente.save();
            } finally {
                // Libera somente a reserva criada por esta requisição.
                await Avaliador.updateOne(
                    { _id: avaliadorData._id, avaliacaoSaveLockToken: lockToken },
                    {
                        $unset: {
                            avaliacaoSaveLockToken: '',
                            avaliacaoSaveLockUntil: ''
                        }
                    }
                );
            }

            req.flash(
                'success_msg',
                'Avaliação salva com sucesso!'
            );

            return res.redirect(
                '/avaliador/dashboard'
            );

        } catch (err) {

            console.error(
                'Erro ao salvar avaliação do projeto:',
                err
            );

            if (!res.headersSent) {

                if (err.name === 'ValidationError') {

                    const messages =
                        Object.values(err.errors)
                            .map(val => val.message);

                    req.flash(
                        'error_msg',
                        messages.join(', ')
                    );

                } else {

                    req.flash(
                        'error_msg',
                        'Erro ao salvar a avaliação. Detalhes: ' +
                        err.message
                    );
                }

                return res.redirect(
                    `/avaliador/avaliar/${projetoId}`
                );
            }
        }
    }
);


// ============================================================
// FINALIZAR TODAS AS AVALIAÇÕES
// ============================================================
// Cada projeto possui seus próprios critérios.
// Não usamos mais o total de critérios da feira.
// ============================================================

router.post(
    '/finalizar-avaliacoes',
    validarTokenCsrf,
    verificarAvaliador,
    async (req, res) => {

        try {

            const avaliadorData =
                res.locals.avaliador;

            // ------------------------------------------------
            // VERIFICAR SE JÁ FINALIZOU
            // ------------------------------------------------

            if (
                avaliadorData.statusAvaliacaoGeral
            ) {

                req.flash(
                    'error_msg',
                    'Suas avaliações já foram finalizadas.'
                );

                return res.redirect(
                    '/avaliador/dashboard'
                );
            }

            // ------------------------------------------------
            // BUSCAR PROJETOS ATRIBUÍDOS
            // ------------------------------------------------

            const avaliadorCompleto =
                await Avaliador.findById(
                    avaliadorData._id
                );

            if (!avaliadorCompleto) {

                req.flash(
                    'error_msg',
                    'Avaliador não encontrado.'
                );

                return res.redirect(
                    '/avaliador/login'
                );
            }

            const projetosAtribuidos = await Projeto.find({
                _id: { $in: avaliadorCompleto.projetosAtribuidos || [] },
                escolaId: avaliadorData.escolaId,
                feira: avaliadorData.feira
            });

            // ------------------------------------------------
            // VERIFICAR CADA PROJETO INDIVIDUALMENTE
            // ------------------------------------------------

            const projetosNaoCompletos = [];

            for (
                const projeto
                of projetosAtribuidos
            ) {

                // ------------------------------------------------
                // CRITÉRIOS DESTE PROJETO
                // ------------------------------------------------

                const criteriosDoProjeto = [...new Set(
                    (Array.isArray(projeto.criterios) ? projeto.criterios : [])
                        .map(id => String(id))
                )];

                const totalCriteriosProjeto =
                    criteriosDoProjeto.length;

                // ------------------------------------------------
                // BUSCAR AVALIAÇÃO DESTE PROJETO
                // ------------------------------------------------
const avaliacao =
    await Avaliacao.findOne({

        avaliador:
            avaliadorData._id,

        projeto:
            projeto._id,

        feira:
            projeto.feira,

        escolaId:
            projeto.escolaId,

        status: {
            $ne: 'anulada'
        }

    }).lean();
                // ------------------------------------------------
                // PROJETO SEM CRITÉRIOS
                // ------------------------------------------------

                if (
                    totalCriteriosProjeto === 0
                ) {

                    if (!avaliacao) {

                        projetosNaoCompletos.push(
                            projeto
                        );
                    }

                    continue;
                }

                // ------------------------------------------------
                // CONTAR SOMENTE CRITÉRIOS DESTE PROJETO
                // ------------------------------------------------

                const criteriosAvaliados =
                    avaliacao && Array.isArray(avaliacao.itens)
                        ? new Set(
                            avaliacao.itens
                                .filter(item => {
                                    const criterioId = String(item.criterio);
                                    return (
                                        criteriosDoProjeto.includes(criterioId) &&
                                        Number.isInteger(item.nota) &&
                                        item.nota >= 5 &&
                                        item.nota <= 10
                                    );
                                })
                                .map(item => String(item.criterio))
                        ).size
                        : 0;

                // ------------------------------------------------
                // VERIFICAR SE ESTÁ COMPLETO
                // ------------------------------------------------

                if (
                    criteriosAvaliados !==
                    totalCriteriosProjeto
                ) {

                    projetosNaoCompletos.push(
                        projeto
                    );
                }
            }

            // ------------------------------------------------
            // EXISTEM PROJETOS PENDENTES
            // ------------------------------------------------

            if (
                projetosNaoCompletos.length > 0
            ) {

                const titles =
                    projetosNaoCompletos
                        .map(
                            projeto =>
                                projeto.titulo
                        )
                        .join(', ');

                req.flash(
                    'error_msg',
                    `Você precisa avaliar todos os critérios dos projetos atribuídos antes de finalizar. Projetos pendentes: ${titles}.`
                );

                return res.redirect(
                    '/avaliador/dashboard'
                );
            }

            // ------------------------------------------------
            // TUDO COMPLETO
            // ------------------------------------------------

            // Atualização condicional para impedir duas finalizações
            // concorrentes e persistir o estado no documento.
            const avaliadorFinalizado = await Avaliador.findOneAndUpdate(
                {
                    _id: avaliadorCompleto._id,
                    ativo: true,
                    statusAvaliacaoGeral: { $ne: true },
                    $or: [
                        { avaliacaoSaveLockUntil: { $exists: false } },
                        { avaliacaoSaveLockUntil: null },
                        { avaliacaoSaveLockUntil: { $lte: new Date() } }
                    ]
                },
                {
                    $set: {
                        ativo: false,
                        statusAvaliacaoGeral: true
                    }
                },
                { returnDocument: 'after', runValidators: true }
            );

            if (!avaliadorFinalizado) {
                req.flash('error_msg', 'As avaliações já foram finalizadas ou o acesso foi desativado.');
                return res.redirect('/avaliador/dashboard');
            }

            // ------------------------------------------------
            // ENCERRAR SESSÃO
            // ------------------------------------------------

            req.session.destroy(err => {

                if (err) {

                    console.error(
                        'Erro ao encerrar sessão do avaliador:',
                        err
                    );

                    if (!res.headersSent) {
                        return res.redirect(
                            '/avaliador/login'
                        );
                    }

                    return;
                }

                if (!res.headersSent) {

                    return res.redirect(
                        '/avaliador/agradecimento'
                    );
                }
            });

        } catch (err) {

            console.error(
                'Erro ao finalizar avaliações do avaliador:',
                err
            );

            if (!res.headersSent) {

                req.flash(
                    'error_msg',
                    'Erro ao tentar finalizar avaliações. Detalhes: ' +
                    err.message
                );

                return res.redirect(
                    '/avaliador/dashboard'
                );
            }
        }
    }
);


// ============================================================
// LOGOUT
// ============================================================

router.post('/logout', validarTokenCsrf, (req, res) => {

    req.session.destroy(err => {

        if (err) {
            console.error(
                'Erro ao encerrar sessão do avaliador:',
                err
            );
        }

        if (!res.headersSent) {

            return res.redirect(
                '/avaliador/login'
            );
        }
    });
});


// ============================================================
// AGRADECIMENTO
// ============================================================

router.get('/agradecimento', (req, res) => {

    if (res.headersSent) {
        return;
    }

    res.render('avaliador/agradecimento', {

        layout: 'layouts/public',

        titulo:
            'Obrigado por sua participação'
    });
});


// ============================================================
// ACESSO DIRETO VIA TOKEN SEGURO (QR CODE)
// ============================================================

router.get('/acesso-direto/:token', async (req, res) => {
    try {
        const tokenHash = hashAccessToken(req.params.token);
        let avaliador = await Avaliador.findOne({
            accessTokenHash: tokenHash
        }).select('+accessTokenHash').populate('projetosAtribuidos');

        if (!avaliador) {
            return res.status(404).render('avaliador/acesso-indisponivel', {
                titulo: 'Link de acesso indisponível',
                layout: 'layouts/public',
                tipoAcesso: 'expirado'
            });
        }

        if (!avaliador.ativo) {
            return res.status(403).render('avaliador/acesso-indisponivel', {
                titulo: 'Acesso desativado',
                layout: 'layouts/public',
                tipoAcesso: 'desativado'
            });
        }

        if (!(await vinculoAvaliadorValido(avaliador))) {
            return res.status(400).render('avaliador/acesso-indisponivel', {
                titulo: 'Cadastro incompleto ou vínculo inválido',
                layout: 'layouts/public',
                tipoAcesso: 'expirado'
            });
        }

        return iniciarSessaoAvaliador(req, res, avaliador);
    } catch (err) {
        console.error('Erro no acesso direto do avaliador:', err);
        return res.status(500).render('avaliador/acesso-indisponivel', {
            titulo: 'Não foi possível acessar',
            layout: 'layouts/public',
            tipoAcesso: 'expirado'
        });
    }
});


// ============================================================
// FEEDBACK
// ============================================================

router.post('/feedback', validarTokenCsrf, async (req, res) => {

    try {

        const {
            tipo,
            mensagem,
            categoria,
            nome,
            email
        } = req.body;

        const novoFeedback =
            new Feedback({

                tipo:
                    tipo || 'Avaliador',

                mensagem,

                categoria,

                nome:
                    nome?.trim() || '',

                email:
                    email?.trim() || ''
            });

        await novoFeedback.save();

        req.flash(
            'success_msg',
            'Feedback enviado com sucesso!'
        );

        return res.redirect(
            '/avaliador/agradecimento'
        );

    } catch (error) {

        console.error(
            'Erro ao enviar feedback:',
            error
        );

        req.flash(
            'error_msg',
            'Ocorreu um erro ao enviar o feedback. Tente novamente.'
        );

        return res.redirect(
            '/avaliador/agradecimento'
        );
    }
});


module.exports = router;
