// Utilitários de credenciais dos avaliadores.
// PINs são códigos de baixa entropia: usamos HMAC com um segredo do servidor
// para impedir que um vazamento isolado do banco permita testar PINs offline.
const crypto = require('crypto');

function getPepper() {
  const pepper = process.env.AVALIADOR_PIN_SECRET || process.env.SESSION_SECRET;
  if (!pepper || pepper.length < 32) {
    throw new Error('Configure AVALIADOR_PIN_SECRET (ou SESSION_SECRET) com pelo menos 32 caracteres.');
  }
  return pepper;
}

function hashPin(pin) {
  if (typeof pin !== 'string') {
    throw new Error('PIN inválido.');
  }
  const normalizedPin = pin.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,6}$/.test(normalizedPin)) {
    throw new Error('PIN inválido.');
  }

  return crypto
    .createHmac('sha256', getPepper())
    .update(normalizedPin, 'utf8')
    .digest('hex');
}

function generateAccessToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashAccessToken(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
    throw new Error('Token de acesso inválido.');
  }

  return crypto
    .createHash('sha256')
    .update(token, 'utf8')
    .digest('hex');
}

function generatePin(length = 6) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let pin = '';

  for (let i = 0; i < length; i++) {
    pin += alphabet[crypto.randomInt(0, alphabet.length)];
  }

  return pin;
}

module.exports = {
  hashPin,
  generateAccessToken,
  hashAccessToken,
  generatePin
};
