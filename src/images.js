'use strict';
// Images d'un dépôt : lecture, import, réduction, renommage (File System Access) et dialogues.
const Images = (() => {
  async function getDir(root, folder, create = false) {
    let dir = root;
    for (const part of folder.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create });
    return dir;
  }

  // Map nom -> handle des fichiers d'un dossier (vide s'il n'existe pas).
  async function folderFiles(root, folder) {
    const files = new Map();
    try {
      for await (const [name, handle] of (await getDir(root, folder)).entries()) {
        if (handle.kind === 'file') files.set(name, handle);
      }
    } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
    }
    return files;
  }

  async function fileAt(root, path) {
    const handle = (await folderFiles(root, Attachments.folderOf(path))).get(Attachments.nameOf(path));
    return handle ? handle.getFile() : null;
  }

  async function writeBlob(dir, name, blob) {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return handle;
  }

  // Écrit l'image et renvoie le chemin à mettre dans la note ; `idBase` non nul : `idBase.NN.ext`.
  async function importImage(root, noteFolder, blob, stem, ext, idBase) {
    const folder = State.settings.imageLocation === 'media' ? Attachments.MEDIA_DIR : noteFolder;
    const dir = await getDir(root, folder, true);
    const taken = new Set();
    for await (const name of dir.keys()) taken.add(name.toLowerCase());
    const name = idBase ? Attachments.indexedName(idBase, ext, taken) : Attachments.freeName(stem, ext, taken);
    await writeBlob(dir, name, blob);
    return Attachments.relativePath(noteFolder, folder, name);
  }

  // Version d'au plus `maxBytes` (JPEG, ou PNG), orientation EXIF appliquée ; `null` si impossible.
  async function shrink(blob, png, maxBytes) {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    let width = bitmap.width;
    let height = bitmap.height;
    for (let i = 0; i < 10; i++) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      const out = await new Promise(done => canvas.toBlob(done, png ? 'image/png' : 'image/jpeg', 0.85));
      if (!out) return null;
      if (out.size <= maxBytes) return out;
      const ratio = Math.min(Math.sqrt(maxBytes / out.size) * 0.95, 0.9);
      width = Math.max(1, Math.floor(width * ratio));
      height = Math.max(1, Math.floor(height * ratio));
    }
    return null;
  }

  // Copie puis suppression (binaire sûr) ; jamais d'écrasement. Renvoie la Map des renommages faits.
  async function renameFiles(root, renames) {
    const done = new Map();
    for (const [path, newName] of renames) {
      try {
        const folder = Attachments.folderOf(path);
        const files = await folderFiles(root, folder);
        const source = files.get(Attachments.nameOf(path));
        if (!source || [...files.keys()].some(n => n.toLowerCase() === newName.toLowerCase())) continue;
        const dir = await getDir(root, folder);
        const file = await source.getFile();
        const copy = await writeBlob(dir, newName, file);
        if ((await copy.getFile()).size !== file.size) {
          await dir.removeEntry(newName);
          continue;
        }
        await dir.removeEntry(Attachments.nameOf(path));
        done.set(path, newName);
      } catch (e) {
        console.error('Échec du renommage de', path, e);
      }
    }
    return done;
  }

  // Met à jour les liens des autres notes du dépôt.
  async function repairLinks(repo, done, excludePath) {
    const files = await FSA.listNoteFilesRecursive(
      repo.dirHandle, noteExtensionsList(), State.settings.noteExtensionsFilterDisabled);
    for (const file of files) {
      if (file.path === excludePath) continue;
      try {
        const content = await FSA.readFileText(file.fileHandle);
        if (Attachments.looksBinary(content)) continue;
        const repaired = Attachments.rewrite(content, Attachments.folderOf(file.path), done);
        if (repaired === content) continue;
        const writable = await file.fileHandle.createWritable();
        await writable.write(repaired);
        await writable.close();
        await Index.indexNote(repo.id, file, repaired);
      } catch (e) {
        console.error('Échec de la mise à jour des liens de', file.path, e);
      }
    }
  }

  // Remplace les espaces réservés de l'aperçu par les images du dépôt.
  let _urls = [];
  async function hydrate(container, root, noteFolder) {
    _urls.forEach(url => URL.revokeObjectURL(url));
    _urls = [];
    for (const span of container.querySelectorAll('[data-image]')) {
      const path = Attachments.resolve(noteFolder, span.dataset.image);
      const file = path && await fileAt(root, path).catch(() => null);
      if (!file) continue;
      const img = document.createElement('img');
      img.className = 't2t-image';
      img.alt = span.dataset.image;
      img.src = URL.createObjectURL(file);
      _urls.push(img.src);
      span.replaceWith(img);
    }
  }

  // --- Dialogues --------------------------------------------------------------

  function node(tag, props = {}, children = []) {
    const element = Object.assign(document.createElement(tag), props);
    element.append(...children);
    return element;
  }

  // Dialogue éphémère : `build(body, close)` remplit le contenu ; résout avec la valeur de `close`.
  function dialog(title, build) {
    return new Promise(resolve => {
      const dlg = node('dialog', { className: 'image-dlg' });
      let result = null;
      const close = value => { result = value; dlg.close(); };
      const body = node('div', { className: 'image-dlg-body' });
      dlg.append(node('p', { className: 'image-dlg-title', textContent: title }), body);
      dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
      document.body.appendChild(dlg);
      build(body, close);
      dlg.showModal();
    });
  }

  const button = (label, onClick) => {
    const element = node('button', { type: 'button', textContent: label });
    element.addEventListener('click', onClick);
    return element;
  };
  const actions = (...buttons) => node('div', { className: 'image-dlg-actions' }, buttons);

  const askTooBig = (sizeKb, maxKb, canResize) => dialog(I18n.t('image.tooBigTitle'), (body, close) => {
    body.append(
      node('p', { textContent: I18n.t(canResize ? 'image.tooBig' : 'image.tooBigGif', { size: sizeKb, max: maxKb }) }),
      actions(
        button(I18n.t('common.cancel'), () => close(null)),
        button(I18n.t('image.keep'), () => close('keep')),
        ...(canResize ? [button(I18n.t('image.resize'), () => close('resize'))] : []),
      ));
  });

  // `plan(chemins, mode, nom, indexé)` -> Map ; résout avec la Map confirmée ou `null`.
  const askRename = (paths, mode, bulk, plan) => dialog(I18n.t('image.renameTitle'), (body, close) => {
    let chosen = mode || 'note';
    let freeName = '';
    // Une question par image (Oui / Non / Tous) ; « Tous » demande une dernière confirmation.
    // Les noms déjà acceptés ne bougent pas quand on passe une image suivante.
    const confirmStep = () => {
      const build = subset => plan(subset, chosen, freeName, bulk || chosen !== 'free');
      const candidates = [...build(paths).keys()];
      const accepted = [];
      const links = () => node('p', { className: 'hint', textContent: I18n.t('image.renameLinks') });
      const line = (renames, path) => `${Attachments.nameOf(path)} → ${renames.get(path)}`;
      const confirmAll = renames => body.replaceChildren(
        ...[...renames.keys()].map(path => node('div', { textContent: line(renames, path) })), links(),
        actions(button(I18n.t('common.cancel'), () => close(null)),
          button(I18n.t('image.renameConfirm'), () => close(renames))));
      const ask = index => {
        if (index === candidates.length) { close(accepted.length ? build(accepted) : null); return; }
        const path = candidates[index];
        const name = build([...accepted, path]).get(path);
        const count = candidates.length > 1 ? ` (${index + 1}/${candidates.length})` : '';
        body.replaceChildren(
          node('p', { textContent: I18n.t('image.askOne', { old: Attachments.nameOf(path), new: name }) + count }),
          links(),
          actions(
            button(I18n.t('image.yes'), () => { accepted.push(path); ask(index + 1); }),
            button(I18n.t('image.no'), () => ask(index + 1)),
            ...(candidates.length > 1
              ? [button(I18n.t('image.all'), () => confirmAll(build([...accepted, ...candidates.slice(index)])))]
              : [])));
      };
      if (candidates.length) ask(0);
      else body.replaceChildren(node('p', { textContent: I18n.t('image.renameNone') }),
        actions(button(I18n.t('common.cancel'), () => close(null))));
    };
    if (mode && mode !== 'free') { confirmStep(); return; }
    const input = node('input', { type: 'text', placeholder: I18n.t('image.name'), hidden: chosen !== 'free' });
    if (!mode) {
      for (const [value, key] of [['note', 'image.byNote'], ['id', 'image.byId'], ['free', 'image.free']]) {
        const radio = node('input', { type: 'radio', name: 'image-rename-mode', value, checked: value === chosen });
        radio.addEventListener('change', () => { chosen = value; input.hidden = value !== 'free'; });
        body.append(node('label', { className: 'settings-radio-row' }, [radio, ' ' + I18n.t(key)]));
      }
    }
    const next = () => {
      freeName = input.value;
      if (chosen !== 'free' || freeName.trim()) confirmStep();
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); next(); } });
    body.append(input, actions(button(I18n.t('common.cancel'), () => close(null)), button(I18n.t('image.next'), next)));
  });

  async function view(file) {
    const url = URL.createObjectURL(file);
    await dialog(file.name, (body, close) => {
      body.append(node('img', { className: 't2t-image', src: url, alt: file.name }), actions(button('OK', () => close(null))));
    });
    URL.revokeObjectURL(url);
  }

  function pickFile() {
    return new Promise(resolve => {
      const input = node('input', { type: 'file', accept: '.jpg,.jpeg,.png,.gif' });
      input.addEventListener('change', () => resolve(input.files[0] || null));
      input.addEventListener('cancel', () => resolve(null));
      input.click();
    });
  }

  return { folderFiles, importImage, shrink, renameFiles, repairLinks, hydrate, askTooBig, askRename, view, pickFile };
})();
