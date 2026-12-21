'use strict';
// Opérations sur le fichier de la note ouverte (infos, suppression, renommage,
// sauvegardes). Séparé d'editor.js : ne dépend de l'éditeur que par `host`.

const EditorNoteOps = (() => {
  const el = id => document.getElementById(id);
  let host = null;

  function init(editorHost) { host = editorHost; }

  // --- Renommer (menu ⋮) -------------------------------------------------------

  // Taille et dernière modification du fichier sur disque.
  async function showNoteInfo() {
    if (!host.file()) return;
    try {
      const f = await host.file().fileHandle.getFile();
      const kb = f.size < 1024 ? `${f.size} o` : `${(f.size / 1024).toFixed(1)} Ko (${f.size} o)`;
      alert(`${host.file().name}\n\n${I18n.t('editor.infoSize', { size: kb })}\n${I18n.t('editor.infoModified', { date: new Date(f.lastModified).toLocaleString() })}`);
    } catch (e) {
      alert(I18n.t('editor.infoFailed', { error: e.message }));
    }
  }

  // Supprime la note ouverte (confirmation), purge favori et index, ferme l'éditeur.
  async function deleteCurrentNote() {
    if (!host.file() || !host.repo()) return;
    if (!confirm(I18n.t('browser.deleteConfirm', { name: host.file().name }))) return;
    const repo = host.repo(), file = host.file();
    host.cancelAutosave();
    try {
      const parentDir = await FSA.getParentDirHandle(repo.dirHandle, file.path);
      await FSA.deleteFile(parentDir, file.name);
    } catch (e) {
      alert(I18n.t('browser.deleteFailed', { error: e.message }));
      return;
    }
    host.setDirty(false);
    await removeFavorite(repo.id, file.path);
    await host.close();
    try {
      await Index.indexRepository(repo, { forceFull: true });
    } catch (e) {
      console.error('Échec de la réindexation après suppression', e);
    }
    Browser.rescan();
  }

  function openRenameDialog() {
    if (!host.file()) return;
    el('rename-note-input').value = host.file().name;
    el('rename-note-dlg').showModal();
    el('rename-note-input').focus();
    el('rename-note-input').select();
  }

  // Écrit d'abord les modifications en cours (le renommage conserve le
  // contenu sur disque mais pas les édits en mémoire — même précaution
  // qu'Android : `EditorViewModel.renameNote`), renomme via FSA, réindexe
  // le dépôt en entier (`forceFull`, comme Android : l'ancien chemin doit
  // disparaître de l'index, pas seulement le nouveau apparaître) puis
  // rouvre l'éditeur sur le fichier renommé.
  async function confirmRename() {
    const raw = el('rename-note-input').value.trim();
    el('rename-note-dlg').close();
    if (!raw || !host.repo() || !host.file() || raw === host.file().name) return;

    const extensions = noteExtensionsList();
    const hasRecognisedExt = extensions.some(ext => raw.toLowerCase().endsWith(ext));
    const newName = hasRecognisedExt ? raw : raw + (extensions[0] || '');

    // Annule un éventuel autosave en attente avant de renommer — sinon il
    // pourrait se déclencher pendant le renommage/reindex et écrire sur un
    // baselineMtime/chemin déjà périmé (même précaution qu'Android
    // `EditorViewModel.renameNote`).
    host.cancelAutosave();
    if (host.isDirty()) await host.save();

    let newHandle;
    try {
      const parentDir = await FSA.getParentDirHandle(host.repo().dirHandle, host.file().path);
      newHandle = await FSA.renameFile(host.file().fileHandle, parentDir, newName);
    } catch (e) {
      alert(I18n.t('common.renameFailed', { error: e.message }));
      return;
    }

    const slash = host.file().path.lastIndexOf('/');
    const folderPrefix = slash >= 0 ? host.file().path.slice(0, slash + 1) : '';
    const newFile = { path: folderPrefix + newName, name: newName, fileHandle: newHandle, lastModified: Date.now() };
    await rekeyFavorite(host.repo().id, host.file().path, host.repo().id, newFile.path);

    try {
      await Index.indexRepository(host.repo(), { forceFull: true });
    } catch (e) {
      console.error('Échec de la réindexation après renommage', e);
    }
    await host.open(newFile, { tabMode: 'replace' });
  }

  // --- Sauvegardes (créer / restaurer) ----------------------------------------

  async function createBackupNow() {
    if (!host.repo() || !host.file()) return;
    const name = await Backup.create(host.repo(), host.file().name, host.content());
    alert(name ? I18n.t('editor.backupCreated', { name }) : I18n.t('editor.backupFailed'));
  }

  async function openBackupRestore() {
    if (!host.repo() || !host.file()) return;
    const backups = await Backup.list(host.repo(), host.file().name);
    const list = el('backup-restore-list');
    list.innerHTML = '';
    el('backup-restore-empty-hint').hidden = backups.length > 0;

    for (const backup of backups) {
      const item = document.createElement('div');
      item.className = 'backup-restore-item';

      const date = document.createElement('span');
      date.className = 'backup-restore-date';
      date.textContent = new Date(backup.lastModified).toLocaleString(I18n.locale());
      item.appendChild(date);

      const name = document.createElement('span');
      name.className = 'backup-restore-name';
      name.textContent = backup.name;
      item.appendChild(name);

      // Charge le contenu choisi comme une frappe normale (marque `dirty`,
      // ne sauvegarde pas directement) — l'utilisateur garde la main via
      // "Enregistrer" et les garde-fous existants, même choix qu'Android
      // ("pas un remplacement irréversible en un tap").
      item.addEventListener('click', async () => {
        el('backup-restore-dlg').close();
        const content = await FSA.readFileText(backup.fileHandle);
        host.replaceAllContent(content);
      });
      list.appendChild(item);
    }
    el('backup-restore-dlg').showModal();
  }

  return { init, showNoteInfo, deleteCurrentNote, openRenameDialog, confirmRename, createBackupNow, openBackupRestore };
})();
