const crypto = require('crypto');

function garantirTokenCsrf(req, res, next) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  res.locals.csrfToken = req.session.csrfToken;
  next();
}

async function validarTokenCsrf(req, res, next) {
  const esperado = req.session && req.session.csrfToken;
  const recebido = req.body && req.body._csrf;
  if (typeof esperado !== 'string' || typeof recebido !== 'string') {
    return res.status(403).send('Solicitação inválida. Atualize a página e tente novamente.');
  }
  const a = Buffer.from(esperado);
  const b = Buffer.from(recebido);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    // Se um upload já chegou ao Cloudinary antes da validação, remove o arquivo órfão.
    if (req.file && req.file.public_id) {
      try {
        const { cloudinary } = require('../config/cloudinary');
        await cloudinary.uploader.destroy(req.file.public_id, {
          resource_type: req.file.resource_type || 'image'
        });
      } catch (erro) {
        console.error('Não foi possível remover upload rejeitado por CSRF:', erro);
      }
    }
    return res.status(403).send('Solicitação inválida. Atualize a página e tente novamente.');
  }
  return next();
}

module.exports = { garantirTokenCsrf, validarTokenCsrf };
