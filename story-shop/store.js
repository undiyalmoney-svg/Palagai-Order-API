'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { coverExtOf, validateBook } = require('./validate');
const { pagesOf } = require('./preview');

function rootDir() {
  return process.env.STORY_SHOP_DIR || path.join(__dirname, '..', 'data', 'story-shop');
}

function catalogFile() {
  return path.join(rootDir(), 'catalog.json');
}

function filesDir(id) {
  return path.join(rootDir(), 'files', id);
}

function empty() {
  return { books: [] };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(catalogFile(), 'utf8'));
    const books = Array.isArray(raw?.books) ? raw.books : [];
    return { books };
  } catch {
    return empty();
  }
}

function save(state) {
  const dir = rootDir();
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const tmp = `${catalogFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, catalogFile());
}

function uniqueSlug(books, slug, exceptId) {
  let next = slug;
  let n = 2;
  while (books.some((b) => b.slug === next && b.id !== exceptId)) {
    next = `${slug}-${n}`;
    n += 1;
  }
  return next;
}

function writeFile(id, name, buffer) {
  const dir = filesDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buffer);
}

function coverName(book) {
  return `cover.${book.coverExt || 'jpg'}`;
}

function publicBook(book) {
  if (!book) return null;
  const pages = pagesOf(book);
  return {
    id: book.id,
    slug: book.slug,
    title: book.title,
    description: book.description,
    priceRs: book.priceRs,
    published: !!book.published,
    coverUrl: `/shop/books/${book.id}/cover`,
    previewCount: pages.length,
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
  };
}

function publicDetail(book) {
  const row = publicBook(book);
  if (!row) return null;
  return {
    ...row,
    pages: pagesOf(book),
  };
}

function adminBook(book) {
  return {
    ...publicBook(book),
    hasCover: !!book.coverExt,
    hasPdf: !!book.pdfName,
    previewPages: pagesOf(book),
  };
}

function createBook(input, files) {
  const parsed = validateBook(input, files, { requireFiles: true });
  if (!parsed.ok) {
    const err = new Error(parsed.why[0]);
    err.code = 'INVALID';
    err.why = parsed.why;
    throw err;
  }
  const state = load();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const book = {
    id,
    slug: uniqueSlug(state.books, parsed.slug),
    title: parsed.title,
    description: parsed.description,
    priceRs: parsed.priceRs,
    published: parsed.published,
    coverExt: coverExtOf(files.cover),
    pdfName: 'story.pdf',
    previewPages: parsed.previewPages,
    createdAt: now,
    updatedAt: now,
  };
  writeFile(id, coverName(book), files.cover.buffer);
  writeFile(id, book.pdfName, files.pdf.buffer);
  state.books.push(book);
  save(state);
  return adminBook(book);
}

function updateBook(id, input, files = {}) {
  const state = load();
  const book = state.books.find((b) => b.id === id);
  if (!book) {
    const err = new Error('Story not found.');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const parsed = validateBook(
    {
      title: input.title ?? book.title,
      description: input.description ?? book.description,
      priceRs: input.priceRs ?? book.priceRs,
      published: input.published ?? book.published,
      preview: input.preview,
      previewPages: input.previewPages ?? book.previewPages,
    },
    files,
    { requireFiles: false },
  );
  if (!parsed.ok) {
    const err = new Error(parsed.why[0]);
    err.code = 'INVALID';
    err.why = parsed.why;
    throw err;
  }
  book.title = parsed.title;
  book.description = parsed.description;
  book.priceRs = parsed.priceRs;
  book.published = parsed.published;
  book.slug = uniqueSlug(state.books, parsed.slug, book.id);
  if (parsed.previewPages.length) book.previewPages = parsed.previewPages;
  book.updatedAt = new Date().toISOString();
  if (files.cover?.buffer?.length) {
    book.coverExt = coverExtOf(files.cover);
    writeFile(book.id, coverName(book), files.cover.buffer);
  }
  if (files.pdf?.buffer?.length) {
    book.pdfName = 'story.pdf';
    writeFile(book.id, book.pdfName, files.pdf.buffer);
  }
  save(state);
  return adminBook(book);
}

function listPublic() {
  return load()
    .books.filter((b) => b.published && b.coverExt && b.pdfName)
    .map(publicBook);
}

function listAdmin() {
  return load().books.map(adminBook);
}

function byId(id) {
  return load().books.find((b) => b.id === id) || null;
}

function bySlug(slug) {
  return load().books.find((b) => b.slug === slug) || null;
}

function coverPath(book) {
  if (!book?.coverExt) return null;
  const p = path.join(filesDir(book.id), coverName(book));
  return fs.existsSync(p) ? p : null;
}

function pdfPath(book) {
  if (!book?.pdfName) return null;
  const p = path.join(filesDir(book.id), book.pdfName);
  return fs.existsSync(p) ? p : null;
}

module.exports = {
  rootDir,
  load,
  save,
  publicBook,
  publicDetail,
  adminBook,
  createBook,
  updateBook,
  listPublic,
  listAdmin,
  byId,
  bySlug,
  coverPath,
  pdfPath,
};
