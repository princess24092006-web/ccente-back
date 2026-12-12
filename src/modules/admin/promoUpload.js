const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { UPLOADS_ROOT } = require('../../config/uploads');

const PROMOS_DIR = path.join(UPLOADS_ROOT, 'promociones');
fs.mkdirSync(PROMOS_DIR, { recursive: true });

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);
const ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MAX_PROMO_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(PROMOS_DIR, { recursive: true });
    cb(null, PROMOS_DIR);
  },
  filename: (_req, file, cb) => {
    const extRaw = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_EXTS.has(extRaw) ? extRaw : '.jpg';
    const rand = crypto.randomBytes(4).toString('hex');
    cb(null, `promo-${Date.now()}-${rand}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_PROMO_IMAGE_BYTES },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(mime) && !ALLOWED_EXTS.has(ext)) {
      const err = new Error('Formato de imagen inválido. Solo se permiten PNG, JPG o WebP.');
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

function uploadPromoImagenMiddleware(req, res, next) {
  upload.single('imagen')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'La imagen de promoción no puede superar los 5 MB.' });
      }
      return res.status(400).json({ error: `Error al subir imagen: ${err.message}` });
    }
    return res.status(err.status || 400).json({
      error: err.message || 'Archivo de imagen inválido.',
    });
  });
}

function safeRemoveFile(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

function safeRemoveOldLocalPromoImagen(oldUrl, newUrl) {
  if (!oldUrl || oldUrl === newUrl) return;
  if (!oldUrl.startsWith('/uploads/promociones/')) return;
  const filename = path.basename(oldUrl);
  if (!filename) return;
  safeRemoveFile(path.join(PROMOS_DIR, filename));
}

module.exports = {
  PROMOS_DIR,
  ALLOWED_MIME_TYPES,
  ALLOWED_EXTS,
  MAX_PROMO_IMAGE_BYTES,
  uploadPromoImagenMiddleware,
  safeRemoveFile,
  safeRemoveOldLocalPromoImagen,
};
