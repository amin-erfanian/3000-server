const path = require('path');

const SERVER_ROOT = path.resolve(__dirname, '../..');

const numberFromEnv = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

module.exports = {
  SERVER_ROOT,
  // Served publicly at /uploads (express.static in index.js, nginx in production)
  UPLOADS_ROOT: path.join(SERVER_ROOT, 'uploads'),
  // Never served: the untouched uploads, kept so the variants can be regenerated
  ORIGINALS_ROOT: path.join(SERVER_ROOT, 'storage', 'originals'),

  // Public URL prefix and the path stored in the DB for originals (relative to SERVER_ROOT)
  PUBLIC_PREFIX: '/uploads/products',
  ORIGINALS_PREFIX: 'storage/originals',

  MAX_FILE_SIZE: 5 * 1024 * 1024,
  LIMIT_INPUT_PIXELS: 40_000_000,
  MIN_SIDE: 600,
  ALLOWED_FORMATS: ['jpeg', 'png', 'webp'],
  ORIGINAL_EXTENSIONS: { jpeg: 'jpg', png: 'png', webp: 'webp' },

  VARIANTS: [
    { size: 'sm', width: 300 },
    { size: 'md', width: 800 },
    { size: 'lg', width: 1600 },
  ],
  WEBP_QUALITY: 80,

  // Below this sharpness an image is flagged needsReview (never rejected)
  SHARPNESS_THRESHOLD: numberFromEnv('IMAGE_SHARPNESS_THRESHOLD', 1),
  // Image-processing requests allowed to run at the same time; the rest wait
  MAX_CONCURRENT_JOBS: numberFromEnv('IMAGE_MAX_CONCURRENT_JOBS', 2),

  MAX_ALT_LENGTH: 200,
};
