const fs = require('fs');
const path = require('path');

function resolveUploadsRoot() {
  const envDir = (process.env.UPLOAD_DIR || process.env.UPLOADS_DIR || '').toString().trim();
  const resolved = envDir
    ? path.resolve(envDir)
    : path.resolve(__dirname, '..', '..', 'uploads');
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

const UPLOADS_ROOT = resolveUploadsRoot();

module.exports = {
  UPLOADS_ROOT,
  resolveUploadsRoot,
};
