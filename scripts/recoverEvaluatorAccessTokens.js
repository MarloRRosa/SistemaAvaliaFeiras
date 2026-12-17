// Recupera os tokens originais a partir dos QR Codes já armazenados.
// Não gera tokens novos, não altera hashes existentes e não substitui QR Codes.
// Execute no ambiente de produção com MONGO_URI e AVALIADOR_PIN_SECRET configuradas:
// node scripts/recoverEvaluatorAccessTokens.js
require('dotenv').config();

const mongoose = require('mongoose');
const puppeteer = require('puppeteer-core');
const chromium = require('@sparticuz/chromium').default;
const Avaliador = require('../models/Avaliador');
const { hashAccessToken, encryptAccessToken } = require('../utils/avaliadorCredentials');

async function main() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI não configurada.');
  if (!process.env.AVALIADOR_PIN_SECRET || process.env.AVALIADOR_PIN_SECRET.length < 32) {
    throw new Error('AVALIADOR_PIN_SECRET precisa ter pelo menos 32 caracteres.');
  }

  await mongoose.connect(process.env.MONGO_URI);

  let browser;
  try {
    browser = await puppeteer.launch({
      args: chromium.args,
      defaultViewport: chromium.defaultViewport,
      executablePath: await chromium.executablePath(),
      headless: true
    });

    const page = await browser.newPage();
    const docs = await Avaliador.collection.find({
      qrcode: { $type: 'string', $ne: '' },
      $or: [
        { accessTokenEncrypted: { $exists: false } },
        { accessTokenEncrypted: null },
        { accessTokenEncrypted: '' }
      ]
    }).toArray();

    let recuperados = 0;
    let ignorados = 0;
    let inconsistentes = 0;

    for (const doc of docs) {
      try {
        if (!doc.qrcode.startsWith('data:image/')) {
          ignorados++;
          console.warn('QR Code não está em formato de imagem reconhecido; registro preservado:', String(doc._id));
          continue;
        }

        await page.addScriptTag({ path: require('path').join(__dirname, '../public/vendor/jsQR.js') });
        const decoded = await page.evaluate(async dataUrl => {
          const image = new Image();
          image.src = dataUrl;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          const result = window.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' });
          return result ? result.data : null;
        }, doc.qrcode);

        const match = typeof decoded === 'string'
          ? decoded.match(/\/avaliador\/acesso-direto\/([a-f0-9]{64})(?:[?#].*)?$/i)
          : null;

        if (!match) {
          ignorados++;
          console.warn('QR Code não contém um link de acesso direto reconhecido; registro preservado:', String(doc._id));
          continue;
        }

        const token = match[1];
        const tokenHash = hashAccessToken(token);

        if (doc.accessTokenHash && doc.accessTokenHash !== tokenHash) {
          inconsistentes++;
          console.error('Hash não corresponde ao token do QR Code; registro preservado:', String(doc._id));
          continue;
        }

        const update = { accessTokenEncrypted: encryptAccessToken(token) };
        if (!doc.accessTokenHash) update.accessTokenHash = tokenHash;

        const result = await Avaliador.collection.updateOne(
          {
            _id: doc._id,
            accessTokenHash: doc.accessTokenHash || { $exists: false },
            $or: [
              { accessTokenEncrypted: { $exists: false } },
              { accessTokenEncrypted: null },
              { accessTokenEncrypted: '' }
            ]
          },
          { $set: update }
        );

        if (result.modifiedCount === 1) {
          recuperados++;
        } else {
          ignorados++;
          console.warn('Registro alterado durante a recuperação; nenhuma sobrescrita feita:', String(doc._id));
        }
      } catch (err) {
        ignorados++;
        console.error('Falha ao recuperar token do avaliador', String(doc._id), err.message);
      }
    }

    console.log('Recuperação finalizada.');
    console.log(`Tokens recuperados: ${recuperados}; ignorados: ${ignorados}; divergências de hash: ${inconsistentes}.`);
    console.log('Nenhum token novo foi gerado. Hashes existentes e QR Codes foram preservados.');
  } finally {
    if (browser) await browser.close();
    await mongoose.disconnect();
  }
}

main().catch(async err => {
  console.error('Falha na recuperação dos tokens:', err);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exitCode = 1;
});
