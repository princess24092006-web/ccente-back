const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { UPLOADS_ROOT } = require('../../config/uploads');

const SERVICIOS_DIR = path.join(UPLOADS_ROOT, 'servicios');
fs.mkdirSync(SERVICIOS_DIR, { recursive: true });

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const ALLOWED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MAX_SERVICIO_IMG_BYTES = 5 * 1024 * 1024; // 5 MB

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(SERVICIOS_DIR, { recursive: true });
    cb(null, SERVICIOS_DIR);
  },
  filename: (_req, file, cb) => {
    const extRaw = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_EXTS.has(extRaw) ? extRaw : '.jpg';
    const rand = crypto.randomBytes(4).toString('hex');
    cb(null, `servicio-${Date.now()}-${rand}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_SERVICIO_IMG_BYTES },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(mime) && !ALLOWED_EXTS.has(ext)) {
      const err = new Error('Formato de imagen no permitido. Usa PNG, JPG o WebP.');
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

function uploadServicioImagenMiddleware(req, res, next) {
  upload.single('imagen')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'La imagen del servicio no puede superar los 5 MB.' });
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

function safeRemoveOldLocalServicioImagen(oldUrl, newUrl) {
  if (!oldUrl || oldUrl === newUrl) return;
  if (!oldUrl.startsWith('/uploads/servicios/')) return;
  const filename = path.basename(oldUrl);
  if (!filename) return;
  safeRemoveFile(path.join(SERVICIOS_DIR, filename));
}

module.exports = {
  SERVICIOS_DIR,
  ALLOWED_MIME_TYPES,
  ALLOWED_EXTS,
  uploadServicioImagenMiddleware,
  safeRemoveFile,
  safeRemoveOldLocalServicioImagen,
};
