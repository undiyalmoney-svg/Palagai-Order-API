'use strict';

const fs = require('fs');
const path = require('path');

const SHORT_PAGES = 5;
const SEED_DIR = path.join(__dirname, 'previews');

function asPages(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && Array.isArray(value.pages)) return value.pages;
  return [];
}

function normalizePages(pages) {
  return asPages(pages)
    .map((p) => String(p || '').replace(/\r\n/g, '\n').trim())
    .filter(Boolean)
    .slice(0, SHORT_PAGES);
}

function parsePreview(input = {}) {
  if (input.preview != null && String(input.preview).trim() !== '') {
    return normalizePages(String(input.preview).split(/\n-{3,}\n/));
  }
  if (input.previewPages != null && String(input.previewPages).trim() !== '') {
    if (Array.isArray(input.previewPages)) return normalizePages(input.previewPages);
    const raw = String(input.previewPages).trim();
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return normalizePages(parsed);
    } catch {
      /* keep as a single page if it is not JSON */
    }
    return normalizePages(raw.split(/\n-{3,}\n/));
  }
  return [];
}

function seedPages(slug) {
  const name = String(slug || '').trim();
  if (!name || name.includes('/') || name.includes('\\')) return [];
  const file = path.join(SEED_DIR, `${name}.json`);
  try {
    return normalizePages(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

function pagesOf(book) {
  const stored = normalizePages(book?.previewPages);
  if (stored.length) return stored;
  return seedPages(book?.slug);
}

module.exports = {
  SHORT_PAGES,
  parsePreview,
  normalizePages,
  seedPages,
  pagesOf,
};
