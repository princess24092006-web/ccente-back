const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { UPLOADS_ROOT } = require('../../config/uploads');

const AVATARS_DIR = path.join(UPLOADS_ROOT, 'avatars');
fs.mkdirSync(AVATARS_DIR, { recursive: true });

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const ALLOWED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(AVATARS_DIR, { recursive: true });
    cb(null, AVATARS_DIR);
  },
  filename: (req, file, cb) => {
    const extRaw = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_EXTS.has(extRaw) ? extRaw : '.jpg';
    const userId = req.params?.id || req.user?.id || 'u';
    const rand = crypto.randomBytes(4).toString('hex');
    cb(null, `avatar-${userId}-${Date.now()}-${rand}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_AVATAR_BYTES },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(mime) && !ALLOWED_EXTS.has(ext)) {
      const err = new Error('Formato de imagen no permitido. Usa JPG, JPEG, PNG o WEBP.');
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

function uploadAvatarMiddleware(req, res, next) {
  upload.single('avatar')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'La imagen de perfil no puede superar los 5 MB.' });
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

function safeRemoveOldLocalAvatar(oldAvatarUrl, newAvatarUrl) {
  if (!oldAvatarUrl || oldAvatarUrl === newAvatarUrl) return;
  if (!oldAvatarUrl.startsWith('/uploads/avatars/')) return;
  const filename = path.basename(oldAvatarUrl);
  if (!filename) return;
  safeRemoveFile(path.join(AVATARS_DIR, filename));
}

module.exports = {
  AVATARS_DIR,
  ALLOWED_MIME_TYPES,
  ALLOWED_EXTS,
  MAX_AVATAR_BYTES,
  uploadAvatarMiddleware,
  safeRemoveFile,
  safeRemoveOldLocalAvatar,
};
