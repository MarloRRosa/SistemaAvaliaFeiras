// models/Avaliador.js
const mongoose = require('mongoose');

const AvaliadorSchema = new mongoose.Schema({
  nome: { type: String, required: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  // Campo legado temporário; será removido da coleção pela migração.
  pin: { type: String, required: false, minlength: 4, maxlength: 6, select: false },
  // Novos campos para credenciais protegidas.
  pinHash: { type: String, default: undefined, select: false },
  // PIN criptografado com AES-256-GCM; nunca armazenado em texto aberto.
  pinEncrypted: { type: String, default: undefined, select: false },
  accessTokenHash: { type: String, default: undefined, select: false },
  accessTokenEncrypted: { type: String, default: undefined, select: false },
  // Impede reenvios duplicados de credenciais para o mesmo avaliador.
  reenvioAcessoLockToken: { type: String, default: undefined, select: false },
  reenvioAcessoLockUntil: { type: Date, default: undefined, select: false },
  ultimoReenvioAcessoEm: { type: Date, default: undefined, select: false },
  ativo: { type: Boolean, default: true },
  // Impede reabertura das avaliações após a finalização geral.
  statusAvaliacaoGeral: { type: Boolean, default: false },
  // Reserva temporária para impedir finalização enquanto uma gravação está em andamento.
  avaliacaoSaveLockToken: { type: String, default: undefined, select: false },
  avaliacaoSaveLockUntil: { type: Date, default: undefined, select: false },
  projetosAtribuidos: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Projeto' }],
  escolaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Escola', required: true },
  feira: { type: mongoose.Schema.Types.ObjectId, ref: 'Feira', required: true },
  dataCadastro: { type: Date, default: Date.now },
  qrcode: { type: String },
  criadoVia: { type: String, enum: ['manual', 'pre-cadastro'], default: 'manual' },
  extras: { type: mongoose.Schema.Types.Mixed }
}, { timestamps: true });

AvaliadorSchema.index(
  { email: 1, escolaId: 1, feira: 1 },
  { unique: true, name: 'uniq_email_escola_feira' }
);

// Índices preparados para a migração gradual das credenciais.
AvaliadorSchema.index(
  { pinHash: 1 },
  { unique: true, sparse: true, name: 'uniq_pin_hash' }
);

AvaliadorSchema.index(
  { accessTokenHash: 1 },
  { unique: true, sparse: true, name: 'uniq_access_token_hash' }
);

module.exports = mongoose.model('Avaliador', AvaliadorSchema);
