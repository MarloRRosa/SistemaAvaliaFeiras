// Utilitários de credenciais dos avaliadores.
// PINs são códigos de baixa entropia: usamos HMAC com um segredo do servidor
// para impedir que um vazamento isolado do banco permita testar PINs offline.
const crypto = require('crypto');

function getPepper() {
  const pepper = process.env.AVALIADOR_PIN_SECRET;
  if (!pepper || pepper.length < 32) {
    throw new Error('Configure AVALIADOR_PIN_SECRET com pelo menos 32 caracteres.');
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

// Criptografia reversível do PIN para uso em documentos administrativos autorizados.
// A chave é derivada do segredo já configurado, com separação de finalidade via HKDF.
function getPinEncryptionKey() {
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    Buffer.from(getPepper(), 'utf8'),
    Buffer.from('AvaliaFeiras', 'utf8'),
    Buffer.from('avaliador-pin-encryption-v1', 'utf8'),
    32
  ));
}

function encryptPin(pin) {
  if (typeof pin !== 'string' || !/^[A-Z0-9]{4,6}$/.test(pin.trim().toUpperCase())) {
    throw new Error('PIN inválido.');
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getPinEncryptionKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(pin.trim().toUpperCase(), 'utf8'),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();

  return ['v1', iv.toString('base64'), authTag.toString('base64'), encrypted.toString('base64')].join(':');
}

function decryptPin(encryptedPin) {
  if (typeof encryptedPin !== 'string') return null;
  const [version, ivBase64, tagBase64, dataBase64] = encryptedPin.split(':');
  if (version !== 'v1' || !ivBase64 || !tagBase64 || !dataBase64) return null;

  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getPinEncryptionKey(),
      Buffer.from(ivBase64, 'base64')
    );
    decipher.setAuthTag(Buffer.from(tagBase64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataBase64, 'base64')),
      decipher.final()
    ]).toString('utf8');

    return /^[A-Z0-9]{4,6}$/.test(decrypted) ? decrypted : null;
  } catch (err) {
    return null;
  }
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


function getAccessTokenEncryptionKey() {
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    Buffer.from(getPepper(), 'utf8'),
    Buffer.from('AvaliaFeiras', 'utf8'),
    Buffer.from('avaliador-access-token-encryption-v1', 'utf8'),
    32
  ));
}

function encryptAccessToken(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
    throw new Error('Token de acesso inválido.');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAccessTokenEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join(':');
}

function decryptAccessToken(encryptedToken) {
  if (typeof encryptedToken !== 'string') return null;
  const [version, ivBase64, tagBase64, dataBase64] = encryptedToken.split(':');
  if (version !== 'v1' || !ivBase64 || !tagBase64 || !dataBase64) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', getAccessTokenEncryptionKey(), Buffer.from(ivBase64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagBase64, 'base64'));
    const token = Buffer.concat([decipher.update(Buffer.from(dataBase64, 'base64')), decipher.final()]).toString('utf8');
    return /^[a-f0-9]{64}$/i.test(token) ? token : null;
  } catch {
    return null;
  }
}

module.exports = {
  encryptAccessToken,
  decryptAccessToken,
  hashPin,
  encryptPin,
  decryptPin,
  generateAccessToken,
  hashAccessToken,
  generatePin
};
