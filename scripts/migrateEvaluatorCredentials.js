// Migração única de PINs e links de acesso dos avaliadores.
// Execute com MONGO_URI, APP_URL e AVALIADOR_PIN_SECRET configuradas no ambiente.
// Comando: node scripts/migrateEvaluatorCredentials.js
require('dotenv').config();

const mongoose = require('mongoose');
const QRCode = require('qrcode');
const Avaliador = require('../models/Avaliador');
const {
  hashPin,
  generateAccessToken,
  hashAccessToken
} = require('../utils/avaliadorCredentials');

async function main() {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI não configurada.');
  }
  if (!process.env.AVALIADOR_PIN_SECRET || process.env.AVALIADOR_PIN_SECRET.length < 32) {
    throw new Error('AVALIADOR_PIN_SECRET precisa estar configurada com pelo menos 32 caracteres.');
  }

  const baseUrl = (process.env.APP_URL || '').replace(/\/$/, '');
  if (!baseUrl.startsWith('https://')) {
    throw new Error('APP_URL precisa estar configurada com HTTPS antes da migração.');
  }

  await mongoose.connect(process.env.MONGO_URI);

  const collection = Avaliador.collection;

  // Remove qualquer índice único legado sobre o PIN em texto puro.
  // O nome pode variar conforme a versão anterior do schema (ex.: uniq_pin ou pin_1).
  const indexes = await collection.listIndexes().toArray();
  const legacyPinIndexes = indexes.filter(index =>
    index.unique === true &&
    Object.keys(index.key || {}).length === 1 &&
    index.key.pin === 1
  );

  for (const index of legacyPinIndexes) {
    await collection.dropIndex(index.name);
    console.log(`Índice legado ${index.name} removido.`);
  }

  if (legacyPinIndexes.length === 0) {
    console.log('Nenhum índice único legado de PIN em texto puro encontrado.');
  }

  const docs = await collection.find({}).toArray();
  let migrados = 0;
  let jaMigrados = 0;
  let semPin = 0;

  for (const doc of docs) {
    const set = {};

    if (!doc.pinHash) {
      if (typeof doc.pin !== 'string' || !doc.pin) {
        semPin++;
        console.warn('Avaliador sem PIN legado e sem hash; registro preservado:', String(doc._id));
        continue;
      }
      set.pinHash = hashPin(doc.pin);
    }

    if (!doc.accessTokenHash) {
      const token = generateAccessToken();
      set.accessTokenHash = hashAccessToken(token);
      set.qrcode = await QRCode.toDataURL(`${baseUrl}/avaliador/acesso-direto/${token}`);
    }

    if (Object.keys(set).length) {
      await collection.updateOne(
        { _id: doc._id },
        { $set: set, $unset: { pin: '' } }
      );
      migrados++;
    } else {
      // Garante que nenhum PIN em texto puro permaneça após execução anterior parcial.
      if (doc.pin !== undefined) {
        await collection.updateOne({ _id: doc._id }, { $unset: { pin: '' } });
      }
      jaMigrados++;
    }
  }

  console.log('Migração concluída. PINs em texto puro removidos dos registros processados.');
  console.log(`Atualizados: ${migrados}; já atualizados: ${jaMigrados}; precisam de revisão: ${semPin}`);
  console.log('Os links/QR Codes antigos foram invalidados. Reenvie os novos acessos por e-mail pela administração.');

  await mongoose.disconnect();
}

main().catch(async err => {
  console.error('Falha na migração de credenciais:', err.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exitCode = 1;
});
