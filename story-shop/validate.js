'use strict';

const { parsePreview } = require('./preview');

const COVER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const COVER_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function trimText(v) {
  return String(v || '').replace(/\s+/g, ' ').trim();
}

function slugify(title) {
  const s = trimText(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || 'story';
}

function priceRsOf(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.round(n);
}

function coverExtOf(file) {
  const type = String(file?.mimetype || '').toLowerCase();
  return COVER_EXT[type] || '';
}

function isPdf(file) {
  const type = String(file?.mimetype || '').toLowerCase();
  const name = String(file?.originalname || '').toLowerCase();
  return type === 'application/pdf' || name.endsWith('.pdf');
}

function isCover(file) {
  const type = String(file?.mimetype || '').toLowerCase();
  return COVER_TYPES.has(type);
}

/**
 * Every story needs title, description, cover card, PDF, and a rupee price.
 * `requireFiles` is true on create; false on patch if those files already exist.
 */
function validateBook(input, files = {}, opts = {}) {
  const requireFiles = opts.requireFiles !== false;
  const title = trimText(input.title);
  const description = trimText(input.description);
  const priceRs = priceRsOf(input.priceRs);
  const why = [];
  if (title.length < 2) why.push('Title is required.');
  if (description.length < 20) why.push('Story description is required (at least 20 characters).');
  if (priceRs == null) why.push('Price in rupees is required.');
  const cover = files.cover;
  const pdf = files.pdf;
  if (requireFiles || cover) {
    if (!cover?.buffer?.length) why.push('Cover card image is required.');
    else if (!isCover(cover)) why.push('Cover must be a JPG, PNG, or WebP image.');
  }
  if (requireFiles || pdf) {
    if (!pdf?.buffer?.length) why.push('Story PDF is required.');
    else if (!isPdf(pdf)) why.push('Story file must be a PDF.');
  }
  const previewPages = parsePreview(input);
  if (previewPages.some((p) => p.length < 40)) {
    why.push('Each preview page needs at least 40 characters.');
  }
  if (previewPages.length > 5) {
    why.push('Preview is the first 5 pages only.');
  }
  return {
    ok: why.length === 0,
    why,
    title,
    description,
    priceRs,
    published: String(input.published) === 'true' || input.published === true,
    slug: slugify(title),
    previewPages,
  };
}

module.exports = {
  trimText,
  slugify,
  priceRsOf,
  coverExtOf,
  isPdf,
  isCover,
  validateBook,
  COVER_TYPES,
};
