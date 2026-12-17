'use strict';
// Gestion des images d'un dépôt : celles de la note (effacer une à une) et les orphelines
// (aucune note ne les cite). Analyse des fichiers réels, jamais de l'index. Voir ImageAudit.kt.
const ImageManager = (() => {
  const MAX_NOTE_BYTES = 4 * 1024 * 1024;
  const kb = bytes => Math.ceil(bytes / 1024);
  const norm = name => Attachments.normalizedName(name);

  // `usage` : nom normalisé -> chemins des notes qui le citent ; `images` : { path, handle, size, parent }.
  async function scan(root, progress, cancelled) {
    const images = [];
    const notes = [];
    const extensions = noteExtensionsList();
    const disabled = State.settings.noteExtensionsFilterDisabled;
    async function walk(dir, prefix) {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'directory') {
          if (name !== FSA.BACKUPS_DIR_NAME && name !== FSA.PLUGINS_DIR_NAME) await walk(handle, `${prefix}${name}/`);
        } else if (Attachments.isImageName(name)) {
          images.push({ path: prefix + name, name, handle, parent: dir, size: (await FSA.statFile(handle)).size });
        } else if (FSA.isNoteFileName(name, extensions, disabled)) {
          notes.push({ path: prefix + name, handle });
        }
      }
    }
    await walk(root, '');
    const usage = new Map();
    let encrypted = 0;
    let unreadable = 0;
    for (const [index, note] of notes.entries()) {
      if (cancelled()) return null;
      let text = null;
      try {
        const file = await note.handle.getFile();
        if (file.size <= MAX_NOTE_BYTES) text = await file.text();
      } catch (_) { /* illisible */ }
      if (text === null || Attachments.looksBinary(text)) unreadable++;
      else {
        if (NoteCrypto.findEncryptedBlock(text)) encrypted++;
        for (const name of Attachments.mentionedImageNames(text)) {
          if (!usage.has(name)) usage.set(name, []);
          usage.get(name).push(note.path);
        }
      }
      progress(index + 1);
    }
    images.sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()));
    return { images, usage, encrypted, unreadable };
  }

  const usedBy = (audit, image, except) => (audit.usage.get(norm(image.name)) || []).filter(p => p !== except);
  const orphansOf = audit => audit.images.filter(i => !(audit.usage.get(norm(i.name)) || []).length);

  function open({ repo, notePath, getText, onNoteImageDeleted, onChanged }) {
    const t = I18n.t;
    const dlg = document.createElement('dialog');
    dlg.className = 'image-manager';
    document.body.appendChild(dlg);
    let tab = notePath ? 'note' : 'orphans';
    let audit = null;
    let scanned = 0;
    let message = '';
    let cancelled = false;
    let checked = new Set();
    const urls = [];

    const thumb = async image => {
      const img = document.createElement('img');
      img.className = 'image-manager-thumb';
      try {
        const url = URL.createObjectURL(await image.handle.getFile());
        urls.push(url);
        img.src = url;
      } catch (_) { /* vignette vide */ }
      return img;
    };
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const button = (label, onClick, disabled = false) => {
      const b = el('button', null, label);
      b.disabled = disabled;
      b.addEventListener('click', onClick);
      return b;
    };
    const close = () => {
      cancelled = true;
      urls.forEach(u => URL.revokeObjectURL(u));
      dlg.close();
      dlg.remove();
    };

    async function rescan() {
      audit = null;
      scanned = 0;
      render();
      const result = await scan(repo.dirHandle, n => { scanned = n; if (!audit) render(); }, () => cancelled);
      if (cancelled) return;
      audit = result;
      render();
    }

    async function deleteFile(image) {
      await image.parent.removeEntry(image.name);
    }

    async function confirmOne(path) {
      const image = audit.images.find(i => i.path === path);
      if (!image) return;
      const others = usedBy(audit, image, notePath);
      let text = `${t('imageManager.deleteOne', { name: image.name })}\n\n${t('imageManager.removeLink')}`;
      if (others.length) text += `\n${t('imageManager.stillUsed', { notes: others.slice(0, 5).join(', ') + (others.length > 5 ? '...' : '') })}`;
      text += `\n${t('imageManager.permanent')}`;
      if (!confirm(text)) return;
      await deleteFile(image);
      onNoteImageDeleted(path);
      onChanged();
      message = t('imageManager.deleted', { count: 1 });
      rescan();
    }

    async function confirmMany(images) {
      if (!images.length) return;
      const total = images.reduce((sum, i) => sum + kb(i.size), 0);
      if (!confirm(`${t('imageManager.deleteMany', { count: images.length, kb: total })}\n\n${t('imageManager.permanent')}`)) return;
      let done = 0;
      for (const image of images) {
        try { await deleteFile(image); done++; } catch (_) { /* déjà absente */ }
      }
      checked = new Set();
      onChanged();
      message = t('imageManager.deleted', { count: done });
      rescan();
    }

    async function noteList(body) {
      const folder = Attachments.folderOf(notePath);
      const paths = [...new Set(Attachments.imageRefs(getText()).map(r => Attachments.resolve(folder, r.path)).filter(Boolean))];
      if (!paths.length) return body.append(el('p', null, t('imageManager.noneNote')));
      for (const path of paths) {
        const image = audit && audit.images.find(i => i.path === path);
        const row = el('div', 'image-manager-row');
        row.append(image ? await thumb(image) : el('span', 'image-manager-thumb'));
        const info = el('div', 'image-manager-info');
        info.append(el('div', 'image-manager-name', path));
        if (audit) info.append(el('div', image ? 'image-manager-small' : 'image-manager-warn', image ? `${kb(image.size)} Ko` : t('imageManager.missing')));
        const others = image ? usedBy(audit, image, notePath) : [];
        if (others.length) info.append(el('div', 'image-manager-small', t('imageManager.usedElsewhere', { notes: others.slice(0, 3).join(', ') + (others.length > 3 ? '...' : '') })));
        row.append(info, button('🗑', () => confirmOne(path), !image));
        row.lastChild.title = t('imageManager.delete');
        body.append(row);
      }
    }

    async function orphanList(body) {
      if (!audit) return;
      body.append(el('p', 'image-manager-small', t('imageManager.orphansHint')));
      if (audit.encrypted + audit.unreadable > 0) body.append(el('p', 'image-manager-warn', t('imageManager.encryptedWarning', { count: audit.encrypted + audit.unreadable })));
      const orphans = orphansOf(audit);
      if (!orphans.length) return body.append(el('p', null, t('imageManager.noneOrphans')));
      const bar = el('div', 'image-manager-bar');
      const del = button(t('imageManager.deleteChecked', { count: checked.size }), () => confirmMany(orphans.filter(i => checked.has(i.path))), checked.size === 0);
      bar.append(
        button(t('imageManager.selectAll'), () => { checked = new Set(orphans.map(i => i.path)); render(); }),
        button(t('imageManager.selectNone'), () => { checked = new Set(); render(); }),
        del,
      );
      body.append(bar);
      for (const image of orphans) {
        const row = el('div', 'image-manager-row');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = checked.has(image.path);
        box.addEventListener('change', () => {
          if (box.checked) checked.add(image.path); else checked.delete(image.path);
          del.disabled = checked.size === 0;
          del.textContent = t('imageManager.deleteChecked', { count: checked.size });
        });
        const info = el('div', 'image-manager-info');
        info.append(el('div', 'image-manager-name', image.path), el('div', 'image-manager-small', `${kb(image.size)} Ko`));
        row.append(box, await thumb(image), info);
        body.append(row);
      }
    }

    let renderToken = 0;
    async function render() {
      const token = ++renderToken;
      const body = el('div', 'image-manager-body');
      const head = el('div', 'image-manager-head');
      head.append(el('strong', null, t('imageManager.title')), button(t('image.close'), close));
      const parts = [head];
      if (notePath) {
        const tabs = el('div', 'image-manager-tabs');
        for (const [id, label] of [['note', t('imageManager.thisNote')], ['orphans', t('imageManager.orphans')]]) {
          const b = button(label, () => { tab = id; render(); });
          if (tab === id) b.classList.add('active');
          tabs.append(b);
        }
        parts.push(tabs);
      }
      if (!audit) {
        const progress = el('p', 'image-manager-small', t('imageManager.scanning', { count: scanned }));
        parts.push(progress);
      }
      if (message) parts.push(el('p', 'image-manager-ok', message));
      if (notePath && tab === 'note') await noteList(body); else await orphanList(body);
      if (token !== renderToken) return;
      dlg.replaceChildren(...parts, body);
    }

    dlg.addEventListener('close', () => { cancelled = true; });
    dlg.showModal();
    rescan();
  }

  return { open };
})();
