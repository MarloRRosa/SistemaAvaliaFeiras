const mongoose = require('mongoose');

const ConviteAvaliadorSchema = new mongoose.Schema({
  escolaId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Escola',
    required: true,
    index: true
  },
  feiraOrigem: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Feira',
    required: true
  },
  feiraDestino: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Feira',
    required: true
  },
  avaliadorOrigem: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Avaliador',
    required: true
  },
  nome: { type: String, required: true, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  tokenHash: { type: String, required: true, select: false },
  status: {
    type: String,
    enum: ['pendente', 'processando', 'aceito', 'recusado', 'expirado'],
    default: 'pendente',
    index: true
  },
  expiraEm: { type: Date, required: true },
  respondidoEm: { type: Date, default: null },
  processandoEm: { type: Date, default: null },
  avaliadorDestino: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Avaliador',
    default: null
  },
  criadoEm: { type: Date, default: Date.now }
});

ConviteAvaliadorSchema.index(
  { feiraDestino: 1, avaliadorOrigem: 1 },
  { unique: true, name: 'uniq_convite_avaliador_feira_destino' }
);

module.exports = mongoose.model('ConviteAvaliador', ConviteAvaliadorSchema);
