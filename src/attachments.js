'use strict';
// Images jointes : extensions, noms, chemins relatifs et réécriture des liens (port de
// `Attachments.kt`). Sans entrées-sorties.
const Attachments = (() => {
  const MEDIA_DIR = 'media';
  const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif'];
  const extensionOf = name => name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const isImageName = name => IMAGE_EXTENSIONS.includes(extensionOf(name));
  const looksBinary = content => content.slice(0, 8000).includes('\u0000');

  const sanitize = base => base.trim()
    .replace(/[^\p{L}\p{M}\p{N}_.\-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '') || 'image';

  // `taken` : Set de noms en minuscules.
  function freeName(base, ext, taken) {
    const clean = sanitize(base);
    let candidate = `${clean}.${ext}`;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${clean}-${n}.${ext}`;
    return candidate;
  }

  function indexedName(base, ext, taken) {
    const clean = sanitize(base);
    for (let n = 1; ; n++) {
      const candidate = `${clean}.${String(n).padStart(2, '0')}.${ext}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  const folderOf = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const nameOf = path => path.slice(path.lastIndexOf('/') + 1);

  // Voir `Attachments.planRenames` ; `filesIn(dossier)` donne les noms présents. Renvoie une Map.
  function planRenames(paths, base, indexed, filesIn) {
    const clean = sanitize(base);
    const taken = new Map();
    const plan = new Map();
    for (const path of paths) {
      const folder = folderOf(path);
      const name = nameOf(path);
      const ext = extensionOf(name);
      const stem = name.slice(0, name.lastIndexOf('.'));
      const done = indexed
        ? stem.startsWith(clean + '.') && /^\d{2,}$/.test(stem.slice(clean.length + 1))
        : stem === clean;
      if (done) continue;
      if (!taken.has(folder)) taken.set(folder, new Set([...filesIn(folder)].map(n => n.toLowerCase())));
      const used = taken.get(folder);
      const newName = indexed ? indexedName(clean, ext, used) : freeName(clean, ext, used);
      used.add(newName.toLowerCase());
      plan.set(path, newName);
    }
    return plan;
  }

  // Cible d'un lien : après `[`, `(` ou un blanc, avant `]` ou `)`.
  const TARGET = /(?<=[[(\s])[\p{L}\p{M}\p{N}_,.+%$#@!?~/\-]+\.(?:png|jpe?g|jpe|jfif|gif)(?=[\])])|(?<=\(<)[^<>\n]+\.(?:png|jpe?g|jpe|jfif|gif)(?=>\))/giu;

  function imageRefs(content) {
    return [...content.matchAll(TARGET)]
      .filter(m => !m[0].includes('/' + '/'))
      .map(m => ({ start: m.index, end: m.index + m[0].length, path: m[0] }));
  }

  // Référence dont le lien touche la sélection [start, end].
  const refAt = (content, start, end) => imageRefs(content).find(r => start <= r.end && end >= r.start) || null;

  /** `%20` et autres `%XX` d'un chemin (forme markdown d'un nom avec espace) ; tel quel si invalide. */
  function decode(path) {
    if (!path.includes('%')) return path;
    try { return decodeURIComponent(path); } catch (_) { return path; }
  }

  function resolve(noteFolder, path) {
    const out = path.startsWith('/') ? [] : noteFolder.split('/').filter(Boolean);
    for (const segment of decode(path).split('/')) {
      if (segment === '' || segment === '.') continue;
      if (segment === '..') {
        if (!out.length) return null;
        out.pop();
      } else out.push(segment);
    }
    return out.join('/');
  }

  function relativePath(noteFolder, targetFolder, name) {
    const from = noteFolder.split('/').filter(Boolean);
    const to = targetFolder.split('/').filter(Boolean);
    let common = 0;
    while (common < from.length && common < to.length && from[common] === to[common]) common++;
    return [...Array(from.length - common).fill('..'), ...to.slice(common), name].join('/');
  }

  // `renames` : Map chemin dépôt -> nouveau nom.
  function rewrite(content, noteFolder, renames) {
    let result = content;
    for (const { start, end, path } of imageRefs(content).reverse()) {
      const newName = renames.get(resolve(noteFolder, path));
      if (!newName) continue;
      result = result.slice(0, start) + path.slice(0, path.lastIndexOf('/') + 1) + newName + result.slice(end);
    }
    return result;
  }

  // Taille ramenée pour que le grand côté ne dépasse pas `maxSide` (proportions gardées).
  function fitSide(width, height, maxSide) {
    const longest = Math.max(width, height);
    if (maxSide <= 0 || longest <= maxSide) return [width, height];
    const ratio = maxSide / longest;
    return [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
  }

  // Grand côté proposé pour une image trop lourde : 1600 px au plus, sinon les trois quarts.
  const suggestedSide = longest => Math.max(1, Math.min(1600, Math.floor(longest * 3 / 4)));

  const syntax = (path, markdown) => markdown ? `![](${path})` : `[${path}]`;

  return {
    MEDIA_DIR, isImageName, extensionOf, looksBinary, sanitize, freeName, indexedName, folderOf, nameOf,
    planRenames, imageRefs, refAt, decode, resolve, relativePath, rewrite, syntax, fitSide, suggestedSide,
  };
})();
