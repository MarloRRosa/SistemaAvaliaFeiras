// Migração única de PINs e links de acesso dos avaliadores.
// Execute com o mesmo MONGO_URI e SESSION_SECRET/AVALIADOR_PIN_SECRET da aplicação.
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

  // O índice antigo unique do PIN em texto puro precisa sair antes de
  // remover esse campo dos documentos.
  try {
    await collection.dropIndex('uniq_pin');
    console.log('Índice legado uniq_pin removido.');
  } catch (err) {
    if (err.codeName !== 'IndexNotFound' && err.code !== 27) throw err;
    console.log('Índice legado já não existe.');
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
