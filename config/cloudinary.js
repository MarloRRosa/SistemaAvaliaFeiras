
const cloudinary = require('cloudinary').v2;
const crypto = require('crypto');
const path = require('path');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// =====================================================
// ARMAZENAMENTO PRÓPRIO COMPATÍVEL COM MULTER
// =====================================================

function criarArmazenamentoCloudinary({
  folder,
  resourceType
}) {

  return {

    _handleFile(req, file, cb) {

      const nomeOriginal = path.basename(
        file.originalname.replace(/\\/g, '/')
      );

      const extensao = path.extname(nomeOriginal);

      const nomeBase = path.basename(
        nomeOriginal,
        extensao
      )
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .replace(/^_+|_+$/g, '') || 'arquivo';

      const identificador = crypto.randomUUID();

      // Arquivos RAW precisam preservar a extensão.
      const publicId = resourceType === 'raw'
        ? `${nomeBase}-${identificador}${extensao.toLowerCase()}`
        : `${nomeBase}-${identificador}`;

      let finalizado = false;

      const concluir = (erro, arquivo) => {
        if (finalizado) return;
        finalizado = true;
        cb(erro, arquivo);
      };

      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder,
          public_id: publicId,
          resource_type: resourceType
        },
        (erro, resultado) => {

          if (erro) {
            return concluir(erro);
          }

          if (!resultado || !resultado.public_id) {
            return concluir(
              new Error('Cloudinary não retornou o identificador do arquivo.')
            );
          }

          concluir(null, {
            path: resultado.secure_url || resultado.url,
            filename: resultado.public_id,
            public_id: resultado.public_id,
            secure_url: resultado.secure_url,
            url: resultado.url,
            resource_type: resultado.resource_type,
            format: resultado.format,
            size: resultado.bytes
          });
        }
      );

      file.stream.on('error', erro => {
        uploadStream.destroy(erro);
      });

      uploadStream.on('error', erro => {
        concluir(erro);
      });

      file.stream.pipe(uploadStream);
    },

    _removeFile(req, file, cb) {

      const publicId = file.public_id || file.filename;

      if (!publicId) {
        return cb(null);
      }

      cloudinary.uploader.destroy(
        publicId,
        {
          resource_type: file.resource_type || resourceType
        },
        (erro) => cb(erro)
      );
    }
  };
}

// =====================================================
// ARMAZENAMENTOS
// =====================================================

const storageImagem = criarArmazenamentoCloudinary({
  folder: 'certificados',
  resourceType: 'image'
});

const storageLogo = criarArmazenamentoCloudinary({
  folder: 'logos_escolas',
  resourceType: 'image'
});

const storagePdf = criarArmazenamentoCloudinary({
  folder: 'relatorios_projetos',
  resourceType: 'raw'
});

module.exports = {
  cloudinary,
  storageImagem,
  storageLogo,
  storagePdf
};
