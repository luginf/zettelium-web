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

  // Largeur et hauteur affichées (EXIF compris) ; `null` si illisible.
  async function dimensions(blob) {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      const size = [bitmap.width, bitmap.height];
      bitmap.close();
      return size;
    } catch (e) { return null; }
  }

  // Version d'au plus `maxBytes` (JPEG, ou PNG), orientation EXIF appliquée ; `null` si impossible.
  // `maxSide` > 0 : grand côté ramené à `maxSide` pixels, un seul encodage, `maxBytes` ignoré.
  async function shrink(blob, png, maxBytes, maxSide = 0) {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    let [width, height] = Attachments.fitSide(bitmap.width, bitmap.height, maxSide);
    for (let i = 0; i < 10; i++) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      const out = await new Promise(done => canvas.toBlob(done, png ? 'image/png' : 'image/jpeg', 0.85));
      if (!out) return null;
      if (maxSide > 0 || out.size <= maxBytes) return out;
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

  // Garder, ou réduire au choix sous N Ko ou à un grand côté en pixels (`dims` connues).
  // Résout avec `null`, 'keep' ou `{ maxKb, maxSide }` (un seul des deux > 0).
  const askTooBig = (sizeKb, maxKb, canResize, dims) => dialog(I18n.t('image.tooBigTitle'), (body, close) => {
    body.append(node('p', { textContent: I18n.t(canResize ? 'image.tooBig' : 'image.tooBigGif', { size: sizeKb, max: maxKb }) }));
    if (dims) body.append(node('p', { textContent: I18n.t('image.dimensions', { w: dims[0], h: dims[1] }) }));
    const longest = dims ? Math.max(dims[0], dims[1]) : 0;
    const limits = [];
    let resize = null;
    const update = () => {
      const chosen = limits.find(l => l.radio.checked);
      const value = parseInt(chosen.input.value, 10) || 0;
      resize.disabled = !(value > 0 && value < (chosen.pixels ? longest : sizeKb));
      return { value, pixels: chosen.pixels };
    };
    const limit = (pixels, label, value) => {
      const radio = node('input', { type: 'radio', name: 'image-limit', checked: !pixels });
      const input = node('input', { type: 'text', inputMode: 'numeric', value: String(value), size: 7 });
      input.addEventListener('input', () => {
        input.value = input.value.replace(/\D/g, '').slice(0, 6);
        radio.checked = true;
        update();
      });
      input.addEventListener('focus', () => { radio.checked = true; update(); });
      radio.addEventListener('change', update);
      limits.push({ radio, input, pixels });
      return node('label', { className: 'image-limit' }, [radio, node('span', { textContent: I18n.t(label) }), input]);
    };
    if (canResize) {
      body.append(limit(false, 'image.limitKb', maxKb));
      if (longest > 0) body.append(limit(true, 'image.limitPx', Attachments.suggestedSide(longest)));
      resize = button(I18n.t('image.resize'), () => {
        const { value, pixels } = update();
        close(pixels ? { maxKb: 0, maxSide: value } : { maxKb: value, maxSide: 0 });
      });
    }
    body.append(actions(
      button(I18n.t('common.cancel'), () => close(null)),
      button(I18n.t('image.keep'), () => close('keep')),
      ...(resize ? [resize] : []),
    ));
    if (resize) update();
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

  // Plein écran : molette ou pincement = zoom, glisser = déplacer, double clic = 1x / 2,5x, Échap = fermer.
  // `blob` : l'image a sa propre URL, indépendante de celles de l'aperçu.
  function zoomView(blob, title) {
    const url = URL.createObjectURL(blob);
    const img = node('img', { src: url, alt: title, draggable: false });
    const box = node('div', { className: 'zoom-box' }, [img]);
    const close = node('button', { type: 'button', className: 'zoom-close', title: I18n.t('image.close'), textContent: '✕' });
    const dlg = node('dialog', { className: 'zoom-dlg' }, [box, node('div', { className: 'zoom-bar' }, [node('span', { textContent: title }), close])]);
    let scale = 1, x = 0, y = 0;
    const apply = () => { img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`; };
    const clamp = () => {
      const maxX = box.clientWidth * (scale - 1) / 2, maxY = box.clientHeight * (scale - 1) / 2;
      x = Math.max(-maxX, Math.min(maxX, x));
      y = Math.max(-maxY, Math.min(maxY, y));
    };
    // Le point (px, py) de la boîte reste sous le pointeur.
    const zoom = (factor, px, py) => {
      const next = Math.max(1, Math.min(8, scale * factor));
      const f = next / scale;
      const r = box.getBoundingClientRect();
      const sx = px - r.left - r.width / 2, sy = py - r.top - r.height / 2;
      x = sx * (1 - f) + x * f;
      y = sy * (1 - f) + y * f;
      scale = next;
      clamp();
      apply();
    };
    box.addEventListener('wheel', e => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.25 : 0.8, e.clientX, e.clientY); }, { passive: false });
    box.addEventListener('dblclick', e => {
      if (scale > 1) { scale = 1; x = 0; y = 0; apply(); } else zoom(2.5, e.clientX, e.clientY);
    });
    const pointers = new Map();
    let last = null;   // { x, y, d } : centre et écart des pointeurs au dernier mouvement
    const state = () => {
      const p = [...pointers.values()];
      const cx = p.reduce((s, q) => s + q.x, 0) / p.length, cy = p.reduce((s, q) => s + q.y, 0) / p.length;
      return { x: cx, y: cy, d: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 };
    };
    box.addEventListener('pointerdown', e => {
      box.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      last = state();
    });
    box.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const now = state();
      if (last.d > 0 && now.d > 0) zoom(now.d / last.d, now.x, now.y);
      x += now.x - last.x;
      y += now.y - last.y;
      clamp();
      apply();
      last = now;
    });
    const up = e => { pointers.delete(e.pointerId); last = pointers.size ? state() : null; };
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    close.addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => { dlg.remove(); URL.revokeObjectURL(url); });
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  const view = file => zoomView(file, file.name);

  function pickFile() {
    return new Promise(resolve => {
      const input = node('input', { type: 'file', accept: '.jpg,.jpeg,.png,.gif' });
      input.addEventListener('change', () => resolve(input.files[0] || null));
      input.addEventListener('cancel', () => resolve(null));
      input.click();
    });
  }

  return { fileAt, folderFiles, importImage, dimensions, shrink, renameFiles, repairLinks, hydrate, askTooBig, askRename, view, zoomView, pickFile };
})();
