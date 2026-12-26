'use strict';
// File browser for the active repository — subfolder navigation (phase 6,
// generalizes writhdeck-web's dirStack/scanDir pattern) plus an inline
// search bar (phase 4, folded in here rather than a separate screen —
// desktop web has the room Android's smaller screen doesn't) which also
// hosts the note-sort toggle (name / last modified, like Android's
// AppSettings.noteSortOrder). Clicking a file opens it in the real editor
// (editor.js); clicking a folder row descends into it; search always
// searches the whole repository regardless of the folder being browsed
// (same as Android — never scoped to the current subfolder).
// Teinte selon la dernière modification : plus récent = plus foncé.
function noteAgeOpacity(lastModified, now = Date.now(), settings = State.settings) {
  if (settings.ageTint === false) return 1;
  const [d1, d2, d3] = [settings.ageDay1, settings.ageDay2, settings.ageDay3].map(v => Math.max(0, v ?? 0)).sort((a, b) => a - b);
  const days = (now - lastModified) / 86400000;
  if (days < d1) return 1;
  if (days <= d2) return 0.65;
  if (days <= d3) return 0.45;
  return 0.3;
}

const Browser = (() => {
  function el(id) { return document.getElementById(id); }

  function searchPlaceholder(mode) {
    if (mode === 'content') return I18n.t('browser.searchPlaceholderContent');
    if (mode === 'tag') return I18n.t('browser.searchPlaceholderTag');
    return I18n.t('browser.searchPlaceholderName');
  }

  let _searchMode = 'name'; // 'name' | 'content' | 'tag' | 'noid'
  let _searchDebounce = null;

  // Portée de la recherche (round 27a Android) — 'repo' (dépôt actif
  // seulement, comportement historique) | 'all' (tous les dépôts déjà
  // ajoutés). Variable de session pure, comme `_searchMode` : jamais
  // persistée, retombe sur 'repo' à chaque rechargement — même choix
  // qu'Android (`SearchViewModel.scope`, `mutableStateOf`, pas dans
  // `AppSettings`).
  let _searchScope = 'repo';

  // NoteFile ciblé par le menu d'actions (Renommer/Déplacer/Supprimer) —
  // équivalent web du clic long d'Android (`fileForActions`/`fileToRename`/
  // `fileToMove`/`fileToDelete`, BrowserScreen.kt) : pas de geste long-press
  // naturel à la souris, un petit bouton "⋮" par ligne ouvre le même menu.
  let _actionsFile = null;

  // État de navigation du dialogue "Déplacer" — indépendant de
  // `State.dirStack` (qui reste celui du navigateur principal) : Android
  // (`MoveNoteDialog.kt`) démarre toujours à la RACINE du dépôt sélectionné,
  // pas au dossier actuellement parcouru, et navigue dans sa propre pile.
  let _moveFile = null;
  let _moveTargetRepo = null;
  let _movePath = []; // [{name, handle, path}] racine..courant, dans _moveTargetRepo

  function sortFiles(files) {
    const sorted = [...files];
    if (State.settings.noteSortOrder === 'modified') {
      sorted.sort((a, b) => b.lastModified - a.lastModified); // most recent first
    } else {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
    if (State.settings.noteSortFavoritesFirst) {
      const isFav = f => isFavorite(f.repositoryId || State.activeRepositoryId, f.path);
      return [...sorted.filter(isFav), ...sorted.filter(f => !isFav(f))];
    }
    return sorted;
  }

  // `mode` pris en paramètre (pas lu sur `_searchMode`) pour être appelable
  // depuis un autre écran que celui-ci — repositories.js (recherche depuis
  // l'accueil, round 28) a sa propre variable de mode, indépendante de
  // celle du navigateur d'un dépôt.
  // Repli casse/accents (réglage State.settings.searchAccentSensitive) : par défaut, la
  // recherche ignore casse ET accents ("depart" trouve "départ"). NFD décompose un
  // caractère accentué en base + marque combinante, qu'on retire ensuite — quasi
  // toujours 1:1 en longueur pour les accents latins usuels, hypothèse déjà implicite
  // avant (toLowerCase) sur laquelle contentExcerpt s'appuie pour ses index.
  function foldForSearch(s) {
    if (State.settings.searchAccentSensitive) return s;
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  function matchesQuery(entry, mode, rawQuery) {
    const q = foldForSearch(rawQuery);
    // Notes sans ID Zettelkasten ; la saisie, si présente, filtre sur le nom de fichier.
    if (mode === 'noid') return !entry.pending && !entry.zkId && foldForSearch(entry.name).includes(q);
    // Le nom seul, jamais le titre (première ligne/titre détecté) — un résultat "Nom" doit
    // correspondre au nom de fichier, pas à un contenu sans rapport avec ce qui a été tapé.
    if (mode === 'name') return foldForSearch(entry.name).includes(q);
    if (mode === 'content') return foldForSearch(entry.content).includes(q);
    if (mode === 'tag') {
      // "#voiture" et "voiture" doivent matcher pareil — un tag est toujours
      // stocké sans le `#` (voir tags.js), on retire juste un `#` de tête
      // sur la requête si l'utilisateur l'a tapé (même règle qu'Android :
      // `raw.removePrefix("#")`, pas un retrait de tous les `#`).
      const cleaned = q.startsWith('#') ? q.slice(1) : q;
      return [...entry.tags].some(t => foldForSearch(t).includes(cleaned));
    }
    return false;
  }

  /** Sous une recherche : avancement de l'indexation, sinon « Aucun résultat » ; `null` si rien à dire. */
  function searchHint(repositoryId, resultCount) {
    const progress = Index.progress(repositoryId);
    if (progress) return I18n.t('browser.indexing', progress.total ? { n: `${progress.done} / ${progress.total}` } : { n: '…' });
    return resultCount > 0 ? null : I18n.t('browser.emptyHintNoResults');
  }

  // Extrait de contenu centré sur la première occurrence de `rawQuery` (recherche par
  // contenu uniquement), `contextWords` mots avant/après plutôt qu'un nombre de caractères
  // (une ligne trouvée peut être très longue) — voir `foldForSearch` pour la casse/accents.
  // Fenêtre large en caractères d'abord (assez pour contenir largement `contextWords` mots
  // des deux côtés sans scanner tout le document), affinée ensuite en mots exactement.
  function contentExcerpt(content, rawQuery, contextWords = 10) {
    const q = foldForSearch(rawQuery);
    if (!q) return '';
    const idx = foldForSearch(content).indexOf(q);
    if (idx < 0) return '';
    const matchEnd = idx + q.length;
    const charMargin = 400;
    const rawStart = Math.max(0, idx - charMargin);
    const rawEnd = Math.min(content.length, matchEnd + charMargin);
    const beforeWords = content.slice(rawStart, idx).trim().split(/\s+/).filter(Boolean);
    const afterWords = content.slice(matchEnd, rawEnd).trim().split(/\s+/).filter(Boolean);
    const beforeTrimmed = beforeWords.slice(-contextWords);
    const afterTrimmed = afterWords.slice(0, contextWords);

    let snippet = [beforeTrimmed.join(' '), content.slice(idx, matchEnd).trim(), afterTrimmed.join(' ')]
      .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (rawStart > 0 || beforeWords.length > beforeTrimmed.length) snippet = '…' + snippet;
    if (rawEnd < content.length || afterWords.length > afterTrimmed.length) snippet += '…';
    return snippet;
  }

  // Tags distincts de tout le dépôt (pas juste le dossier navigué, comme la
  // recherche elle-même) avec leur nombre d'occurrences, du plus fréquent
  // au moins fréquent puis par ordre alphabétique — porté de
  // `SearchViewModel.loadTagCounts`/`TagBrowserPanel` (Android round 17).
  // Pas de table dédiée : chaque `Index` entry porte déjà son `Set` de tags
  // (voir index.js), l'agrégation se fait ici en mémoire au moment de
  // l'ouverture du panneau, pas dans une base — voir CLAUDE.md pour le
  // détail de ce choix ("index en mémoire, pas de SQL/FTS").
  function computeTagCounts(repositoryId) {
    const counts = new Map();
    for (const entry of Index.entries(repositoryId)) {
      for (const tag of entry.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  function openTagBrowser() {
    const repo = activeRepository();
    if (!repo) return;
    const list = el('tag-browser-list');
    list.innerHTML = '';
    const counts = computeTagCounts(repo.id);
    el('tag-browser-empty-hint').hidden = counts.length > 0;

    for (const [tag, count] of counts) {
      const item = document.createElement('div');
      item.className = 'tag-browser-item';

      const label = document.createElement('span');
      label.className = 'tag-browser-tag';
      label.textContent = `#${tag}`;
      item.appendChild(label);

      const countSpan = document.createElement('span');
      countSpan.className = 'tag-browser-count';
      countSpan.textContent = String(count);
      item.appendChild(countSpan);

      // Tap remplit le champ de recherche avec ce tag et relance la
      // recherche — même comportement qu'Android (`updateQuery(tag)`).
      item.addEventListener('click', () => {
        el('tag-browser-dlg').close();
        el('browser-search-input').value = tag;
        render();
      });
      list.appendChild(item);
    }
    el('tag-browser-dlg').showModal();
  }

  function updateBreadcrumb() {
    el('browser-title').textContent = State.dirStack.map(s => s.name).join(' / ');
  }

  // Teinte l'en-tête du navigateur avec la couleur d'identification du
  // dépôt actif (round 22) — voir style.css `.repo-tinted` pour le détail
  // de ce que la classe couvre exactement (jamais le menu déroulant "⋮").
  function applyRepoColorTint() {
    const repo = activeRepository();
    const header = el('browser-header');
    if (repo && repo.colorTag) {
      header.style.setProperty('--repo-tint-bg', repo.colorTag);
      header.style.setProperty('--repo-tint-fg', readableTextColor(repo.colorTag));
      header.classList.add('repo-tinted');
    } else {
      header.classList.remove('repo-tinted');
    }
  }

  // `searchTerm` : passé seulement pour un résultat de recherche de CONTENU
  // (voir render() plus bas) — au clic, la note s'ouvre directement sur la
  // première occurrence du terme trouvé plutôt que de laisser l'utilisateur
  // la rechercher à la main dans le texte ; sert aussi à afficher un extrait
  // du contenu autour du terme (round 28, retour utilisateur : le nom seul
  // ne dit pas où dans la note le terme apparaît).
  // `crossRepo` : true si ce résultat peut venir d'un dépôt différent du
  // dépôt actif (recherche "tous les dépôts" du navigateur, OU recherche
  // depuis l'accueil - repositories.js - qui est TOUJOURS cross-dépôt vu
  // qu'aucun dépôt n'y est "actif") — affiche le nom du dépôt, masque le
  // menu d'actions (Renommer/Déplacer/... supposent tous le dépôt actif).
  // `file.repositoryId` n'est porté QUE par les entrées de l'Index (résultats
  // de recherche, voir index.js `buildEntry`) — les lignes de navigation
  // normale (`State.repoFiles`, `FSA.listChildren`) n'en ont pas, d'où le
  // repli sur le dépôt actif.
  function renderFileRow(file, searchTerm, crossRepo) {
    const item = document.createElement('div');
    item.className = 'file-item';
    const repo = activeRepository();
    const fileRepositoryId = file.repositoryId || (repo && repo.id);
    // Surligne la note actuellement ouverte dans le panneau épinglé
    // (round 19) — sans effet hors de ce mode. `fileRepositoryId ===
    // State.activeRepositoryId` évite une collision de chemin entre deux
    // dépôts différents en recherche multi-dépôts (round 27a) : après un
    // clic cross-dépôt, `State.activeRepositoryId` a déjà basculé sur le
    // dépôt de la note ouverte (voir plus bas), donc cette comparaison reste
    // correcte même dans ce mode.
    if (State.settings.fileListSidebarMode && fileRepositoryId === State.activeRepositoryId
        && Editor.currentPath() === file.path) {
      item.classList.add('file-item-active');
    }

    // Nom + extrait empilés verticalement (`.file-item-main`), pas sur la
    // même ligne que la date/le dépôt (`.file-item-meta`, qui reste à côté)
    // — retour utilisateur explicite contre un extrait/nom collés bout à
    // bout sur une seule ligne (voir la même correction côté Tcl,
    // CLAUDE.md round 8 tcl).
    const main = document.createElement('div');
    main.className = 'file-item-main';
    item.appendChild(main);

    const name = document.createElement('span');
    name.className = 'file-item-name';
    name.textContent = file.name;
    name.style.opacity = String(noteAgeOpacity(file.lastModified));
    main.appendChild(name);
    if (fileRepositoryId && isFavorite(fileRepositoryId, file.path)) item.classList.add('file-item-fav');

    if (searchTerm && file.content) {
      const excerpt = contentExcerpt(file.content, searchTerm);
      if (excerpt) {
        const excerptEl = document.createElement('span');
        excerptEl.className = 'file-item-excerpt';
        excerptEl.textContent = excerpt;
        main.appendChild(excerptEl);
      }
    }

    // Bouton étoile toujours visible, cliquable directement — mécanisme
    // unifié avec android/desktop (round "inventaire d'UI comparable",
    // demande explicite de l'utilisateur : un seul mécanisme de favori sur
    // les 3 plateformes plutôt que 3 approches différentes). Remplace
    // l'ancien indicateur passif (round 28 Android) + la bascule dans le
    // menu ⋮ (voir `openNoteActions`, qui ne la propose plus). Fonctionne
    // aussi sur un résultat cross-dépôt (`toggleFavorite` prend un
    // `repositoryId` explicite, pas besoin que ce soit le dépôt actif).
    if (fileRepositoryId) {
      const favBtn = document.createElement('button');
      favBtn.className = 'icon-btn file-item-favorite';
      const fav = isFavorite(fileRepositoryId, file.path);
      favBtn.innerHTML = Icons.star(14, fav);
      favBtn.title = I18n.t(fav ? 'browser.removeFavorite' : 'browser.addFavorite');
      favBtn.addEventListener('click', async e => {
        e.stopPropagation(); // ne pas déclencher l'ouverture de la note
        await toggleFavorite(fileRepositoryId, file.path);
        render(); // rafraîchit l'étoile (et son état filled/outline)
      });
      item.appendChild(favBtn);
    }

    const meta = document.createElement('span');
    meta.className = 'file-item-meta';
    const dateStr = new Date(file.lastModified).toLocaleString();
    // Search results can come from a subfolder (path !== name) — show it,
    // since two notes in different folders can share the same bare name.
    // En recherche multi-dépôts (round 27a) ou depuis l'accueil (round 28),
    // préfixe aussi le nom du dépôt — même raison, deux dépôts peuvent avoir
    // un fichier de même nom/chemin — même principe que le
    // `repositoryNames[note.repositoryId]` d'Android.
    const repoNamePart = (crossRepo && file.repositoryId)
      ? (State.repositories.find(r => r.id === file.repositoryId)?.name) : null;
    const pathPart = (file.path && file.path !== file.name) ? file.path : null;
    const prefix = [repoNamePart, pathPart].filter(Boolean).join(' / ');
    meta.textContent = prefix ? `${prefix} — ${dateStr}` : dateStr;
    item.appendChild(meta);

    // Menu d'actions (Renommer/Déplacer/Dupliquer/Supprimer) : pas proposé
    // sur un résultat de recherche multi-dépôts — même choix qu'Android,
    // dont SearchScreen n'a aucun menu d'actions par ligne (contrairement à
    // BrowserScreen) ; toutes ces actions supposent ici le dépôt ACTIF, ce
    // qui serait incorrect pour une note d'un AUTRE dépôt.
    if (!crossRepo) {
      const actionsBtn = document.createElement('button');
      actionsBtn.className = 'icon-btn file-item-actions-btn';
      actionsBtn.title = I18n.t('browser.actionsTooltip');
      actionsBtn.textContent = '⋮';
      actionsBtn.addEventListener('click', e => {
        e.stopPropagation(); // ne pas déclencher l'ouverture de la note
        openNoteActions(file);
      });
      item.appendChild(actionsBtn);
    }

    // `openOther` (pas `open` direct) : avec le panneau épinglé (round 19),
    // cette ligne peut rester cliquable pendant qu'une AUTRE note, déjà
    // ouverte dans le panneau, a des modifications non enregistrées. Un
    // résultat d'un AUTRE dépôt que l'actif (round 27a) bascule d'abord le
    // dépôt actif — mêmes garanties ensuite (Editor.open lit
    // `activeRepository()` en interne).
    item.addEventListener('click', async () => {
      if (file.repositoryId && file.repositoryId !== State.activeRepositoryId) {
        State.activeRepositoryId = file.repositoryId;
        await scanActiveRepo();
      }
      Editor.openOther(file, searchTerm ? { searchTerm } : undefined);
    });
    return item;
  }

  // --- Menu d'actions par note (Renommer / Déplacer / Dupliquer / Nouvelle
  // note / Supprimer) -----------------------------------------------------
  // Porté de BrowserScreen.kt : `fileForActions` (menu) -> `fileToRename`/
  // `fileToMove`/`fileToDelete` (dialogues dédiés), même ordre. "Dupliquer"
  // et "Nouvelle note" n'ont pas d'équivalent à cet endroit côté Android —
  // ajoutés ici sur demande explicite, juste avant "Supprimer" (qui reste
  // en dernier, seule action destructrice du menu).

  function openNoteActions(file) {
    _actionsFile = file;
    el('note-actions-title').textContent = file.name;
    el('note-actions-dlg').showModal();
  }

  function closeNoteActions() {
    el('note-actions-dlg').close();
  }

  // Favori retiré de ce menu (round "inventaire d'UI comparable" —
  // unification du mécanisme sur les 3 plateformes) : maintenant un bouton
  // étoile toujours visible sur la ligne elle-même (voir `renderFileRow`),
  // plus besoin de passer par ce menu.

  function openRenameFromActions() {
    const file = _actionsFile;
    closeNoteActions();
    if (!file) return;
    el('note-rename-input').value = file.name;
    el('note-rename-dlg').showModal();
    el('note-rename-input').focus();
    el('note-rename-input').select();
  }

  // Renomme depuis le navigateur (pas depuis l'éditeur — editor.js a son
  // propre `confirmRename`, distinct : renommer la note actuellement
  // ouverte n'a pas besoin d'écrire d'abord le contenu en attente d'une
  // AUTRE note). Même règle d'extension que partout ailleurs (conserve
  // l'extension reconnue existante, sinon ajoute la première configurée).
  async function confirmNoteRenameFromBrowser() {
    const raw = el('note-rename-input').value.trim();
    el('note-rename-dlg').close();
    const file = _actionsFile;
    const repo = activeRepository();
    if (!raw || !file || !repo || raw === file.name) return;

    const extensions = noteExtensionsList();
    const hasRecognisedExt = extensions.some(ext => raw.toLowerCase().endsWith(ext));
    const newName = hasRecognisedExt ? raw : raw + (extensions[0] || '');

    try {
      const parentDir = await FSA.getParentDirHandle(repo.dirHandle, file.path);
      await FSA.renameFile(file.fileHandle, parentDir, newName);
    } catch (e) {
      alert(I18n.t('common.renameFailed', { error: e.message }));
      return;
    }
    const slash = file.path.lastIndexOf('/');
    const folderPrefix = slash >= 0 ? file.path.slice(0, slash + 1) : '';
    await rekeyFavorite(repo.id, file.path, repo.id, folderPrefix + newName);
    try {
      await Index.indexRepository(repo, { forceFull: true });
    } catch (e) {
      console.error('Échec de la réindexation après renommage', e);
    }
    await rescan();
  }

  // Duplique une note dans son dossier d'origine, suffixe `_copy` inséré
  // juste avant l'extension (ex. "note.txt" -> "note_copy.txt"). Bloque
  // (plutôt que d'écraser silencieusement, `getFileHandle(create:true)`
  // de FSA ne suffixe pas automatiquement en cas de collision comme SAF
  // côté Android) si ce nom existe déjà — l'utilisateur peut alors
  // renommer la copie existante avant de réessayer.
  async function duplicateFromActions() {
    const file = _actionsFile;
    closeNoteActions();
    if (!file) return;
    const repo = activeRepository();
    if (!repo) return;

    const dotIndex = file.name.lastIndexOf('.');
    const base = dotIndex > 0 ? file.name.slice(0, dotIndex) : file.name;
    const ext = dotIndex > 0 ? file.name.slice(dotIndex) : '';
    const newName = `${base}_copy${ext}`;

    try {
      const parentDir = await FSA.getParentDirHandle(repo.dirHandle, file.path);
      let exists = true;
      try {
        await parentDir.getFileHandle(newName);
      } catch (e) {
        exists = false;
      }
      if (exists) {
        alert(I18n.t('browser.duplicateAlreadyExists', { name: newName }));
        return;
      }
      const content = await FSA.readFileText(file.fileHandle);
      await FSA.writeNewFile(parentDir, newName, content);
    } catch (e) {
      alert(I18n.t('browser.duplicateFailed', { error: e.message }));
      return;
    }
    try {
      await Index.indexRepository(repo, { forceFull: true });
    } catch (e) {
      console.error('Échec de la réindexation après duplication', e);
    }
    await rescan();
  }

  async function deleteFromActions() {
    const file = _actionsFile;
    closeNoteActions();
    if (!file) return;
    if (!confirm(I18n.t('browser.deleteConfirm', { name: file.name }))) return;
    const repo = activeRepository();
    if (!repo) return;
    try {
      const parentDir = await FSA.getParentDirHandle(repo.dirHandle, file.path);
      await FSA.deleteFile(parentDir, file.name);
    } catch (e) {
      alert(I18n.t('browser.deleteFailed', { error: e.message }));
      return;
    }
    await removeFavorite(repo.id, file.path);
    // Room = projection reconstructible : purge la note (et ses backlinks)
    // par une réindexation complète, pas une suppression ciblée par chemin
    // dans chaque structure — même raisonnement qu'Android (round 10).
    try {
      await Index.indexRepository(repo, { forceFull: true });
    } catch (e) {
      console.error('Échec de la réindexation après suppression', e);
    }
    await rescan();
  }

  // --- Déplacer une note (sous-dossier ou autre dépôt) ------------------------
  // Porté de MoveNoteDialog.kt : sélecteur de dépôt destination (si plusieurs
  // dépôts) + navigation dans son arborescence + "Déplacer ici", désactivé
  // sur l'emplacement actuel. Démarre toujours à la RACINE du dépôt
  // sélectionné (comportement Android exact, pas le dossier navigué).

  function moveIsCurrentLocation() {
    if (!_moveTargetRepo || !_movePath.length) return false;
    const repo = activeRepository();
    if (!repo || _moveTargetRepo.id !== repo.id) return false;
    return _movePath[_movePath.length - 1].path === currentDirPath();
  }

  function openMoveDialog(file) {
    const repo = activeRepository();
    if (!repo) return;
    _moveFile = file;
    _moveTargetRepo = repo;
    _movePath = [{ name: repo.name, handle: repo.dirHandle, path: '' }];
    renderMoveRepoSelect();
    renderMoveBreadcrumbAndList();
    el('note-move-file').textContent = I18n.t('browser.moveNoteFileLabel', { name: file.name });
    el('note-move-dlg').showModal();
  }

  function renderMoveRepoSelect() {
    const select = el('note-move-repo-select');
    select.innerHTML = '';
    for (const repo of State.repositories) {
      const opt = document.createElement('option');
      opt.value = repo.id;
      opt.textContent = repo.name;
      select.appendChild(opt);
    }
    select.value = _moveTargetRepo.id;
    el('note-move-repo-row').hidden = State.repositories.length <= 1;
  }

  async function renderMoveBreadcrumbAndList() {
    el('note-move-breadcrumb').textContent =
      [_moveTargetRepo.name, ...(_movePath.slice(1).map(s => s.name))].join(' / ');

    const list = el('note-move-list');
    list.innerHTML = '';
    const current = _movePath[_movePath.length - 1];

    if (_movePath.length > 1) {
      const up = document.createElement('div');
      up.className = 'file-item folder-item';
      up.textContent = '⬆ ..';
      up.addEventListener('click', () => {
        _movePath.pop();
        renderMoveBreadcrumbAndList();
        updateMoveConfirmState();
      });
      list.appendChild(up);
    }

    let subdirs = [];
    try {
      ({ subdirs } = await FSA.listChildren(current.handle, [], true));
    } catch (e) {
      console.error('Échec de la lecture des sous-dossiers', e);
    }
    for (const subdir of subdirs) {
      const item = document.createElement('div');
      item.className = 'file-item folder-item';
      item.innerHTML = Icons.folder();
      const label = document.createElement('span');
      label.textContent = subdir.name;
      item.appendChild(label);
      item.addEventListener('click', () => {
        _movePath.push({ name: subdir.name, handle: subdir.handle, path: current.path + subdir.name + '/' });
        renderMoveBreadcrumbAndList();
        updateMoveConfirmState();
      });
      list.appendChild(item);
    }
    if (!subdirs.length && _movePath.length === 1) {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = I18n.t('browser.moveNoSubfolderHint');
      list.appendChild(hint);
    }
    updateMoveConfirmState();
  }

  function updateMoveConfirmState() {
    el('note-move-confirm').disabled = moveIsCurrentLocation();
  }

  // Copie le contenu vers la destination, PUIS supprime la source — jamais
  // l'inverse (perte possible sinon) — même précaution qu'Android
  // (`moveNote`/`MoveOutcome`, pas `DocumentsContract.moveDocument`, non
  // fiable entre deux arbres SAF/FSA distincts).
  async function performMove() {
    const file = _moveFile;
    const sourceRepo = activeRepository();
    const destRepo = _moveTargetRepo;
    const destEntry = _movePath[_movePath.length - 1];
    el('note-move-dlg').close();
    if (!file || !sourceRepo || !destRepo) return;

    let content;
    try {
      content = await FSA.readFileText(file.fileHandle);
    } catch (e) {
      alert(I18n.t('browser.moveFailed', { error: e.message }));
      return;
    }

    try {
      await FSA.writeNewFile(destEntry.handle, file.name, content);
    } catch (e) {
      alert(I18n.t('browser.moveWriteFailed', { error: e.message }));
      return;
    }

    try {
      const parentDir = await FSA.getParentDirHandle(sourceRepo.dirHandle, file.path);
      await FSA.deleteFile(parentDir, file.name);
    } catch (e) {
      alert(I18n.t('browser.movePartialFailure', { error: e.message }));
    }
    await rekeyFavorite(sourceRepo.id, file.path, destRepo.id, destEntry.path + file.name);

    try { await Index.indexRepository(sourceRepo, { forceFull: true }); } catch (e) { console.error(e); }
    if (destRepo.id !== sourceRepo.id) {
      try { await Index.indexRepository(destRepo, { forceFull: true }); } catch (e) { console.error(e); }
    }
    await rescan();
  }

  // Plain browse mode (no search query) — ".." row (unless at the repo
  // root), then subfolders, then files, à la classic file manager.
  function renderBrowseRows(list) {
    let anyRow = false;

    if (State.dirStack.length > 1) {
      const up = document.createElement('div');
      up.className = 'file-item folder-item';
      up.textContent = '⬆ ..';
      up.addEventListener('click', async () => { await dirUp(); render(); });
      list.appendChild(up);
      anyRow = true;
    }

    for (const subdir of State.dirSubdirs) {
      const item = document.createElement('div');
      // Pas d'icône de dossier : déjà distingué des fichiers par
      // `.folder-item` (couleur d'accent + gras) sans avoir besoin d'un
      // glyphe supplémentaire.
      item.className = 'file-item folder-item';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'file-item-name';
      nameSpan.textContent = subdir.name;
      item.appendChild(nameSpan);
      const count = document.createElement('span');
      count.className = 'folder-count';
      count.dataset.path = subdir.path;
      item.appendChild(count);
      item.addEventListener('click', async () => { await dirEnter(subdir); render(); });
      list.appendChild(item);
      anyRow = true;
    }

    for (const file of sortFiles(State.repoFiles)) {
      list.appendChild(renderFileRow(file));
      anyRow = true;
    }
    updateFolderCounts();
    for (const image of (State.settings.listImages ? State.repoImages || [] : [])) {
      const row = document.createElement('div');
      row.className = 'file-item file-item-image';
      row.textContent = image.name;
      row.addEventListener('click', async () => Images.view(await image.fileHandle.getFile()));
      list.appendChild(row);
    }

    el('browser-empty-hint').hidden = anyRow;
    el('browser-empty-hint').textContent = I18n.t('browser.emptyHintNoFolder');
  }

  function render() {
    const repo = activeRepository();
    updateBreadcrumb();
    applyRepoColorTint();
    syncRepoOptionsUI();
    updateSortButton();
    updateSortFavButton();
    updateSearchScopeButton();
    updateSidebarCloseButton();

    const list = el('browser-list');
    list.innerHTML = '';

    const query = el('browser-search-input').value.trim();
    el('browser-search-clear-btn').hidden = !query;
    // Étoile active + champ vide : tous les favoris de la portée (dépôt ou tous les dépôts).
    const favoritesView = !query && !!State.settings.noteSortFavoritesFirst;
    if (!query && _searchMode !== 'noid' && !favoritesView) {
      renderBrowseRows(list);
      return;
    }

    // Searching reaches into the recursive index (Index.entries), so it
    // surfaces notes from every subfolder regardless of which one is
    // currently being browsed — same as Android's search screen, never
    // scoped to the current folder. En portée 'all' (round 27a), interroge
    // tous les dépôts déjà indexés au lieu du seul dépôt actif.
    const pool = (_searchScope === 'all') ? Index.entriesAllRepos() : (repo ? Index.entries(repo.id) : []);
    const results = sortFiles(pool.filter(e => matchesQuery(e, _searchMode, query)
      && (!favoritesView || isFavorite(e.repositoryId || State.activeRepositoryId, e.path))));
    const hint = searchHint(_searchScope === 'all' ? null : (repo && repo.id), results.length);
    el('browser-empty-hint').hidden = !hint;
    el('browser-empty-hint').textContent = hint || '';
    const jumpTerm = _searchMode === 'content' ? query : undefined;
    results.forEach(file => list.appendChild(renderFileRow(file, jumpTerm, _searchScope === 'all')));
  }

  function scheduleRender() {
    if (_searchDebounce) clearTimeout(_searchDebounce);
    _searchDebounce = setTimeout(render, 150);
  }

  async function rescan() {
    await scanActiveRepo();
    render();
    const repo = activeRepository();
    if (repo) refreshFolderCounts(repo); // en arrière-plan : les compteurs se complètent
  }

  function countText(n) { return n === undefined ? '' : String(n); }

  // Met à jour sur place les compteurs des dossiers affichés (sans re-rendre la liste).
  function updateFolderCounts() {
    for (const span of document.querySelectorAll('#browser-list .folder-count')) {
      const n = folderCount(State.activeRepositoryId, span.dataset.path);
      span.textContent = countText(n);
      span.title = n === undefined ? '' : I18n.t('browser.folderCountTooltip', { n });
    }
  }

  // Search and link repair (phase 4/5) both need the repo's index built —
  // kicked off whenever the browser opens/refreshes, in the background: the
  // flat file list (fast, root-only) renders immediately, indexing (which
  // walks the whole tree, see fsa.js) can take longer on a big repo — same
  // tradeoff Android hit (~20s on 360 files the first time, then cached by
  // lastModified). Only the repair button is disabled meanwhile — a search
  // typed while indexing is still running just returns partial results that
  // complete themselves once it's done, rewriting files against a stale
  // index would be the actually risky one.
  async function reindexActive() {
    const repo = activeRepository();
    if (!repo) return;
    el('repo-options-repair').disabled = true;
    try {
      await Index.indexRepository(repo);
      render(); // refresh in case a search was already active
    } finally {
      el('repo-options-repair').disabled = false;
      updateRepairButtonLabel();
    }
  }

  async function openActive() {
    _searchScope = 'repo'; // toujours limité au dépôt actif à l'entrée d'un dépôt (round 27a)
    if (State.activeRepositoryId) await reloadFavorites(State.activeRepositoryId).catch(() => {});
    await rescan();
    reindexActive(); // not awaited — see reindexActive() comment
  }

  // Recherche multi-dépôts (round 27a) : contrairement à `reindexActive`
  // (un seul dépôt, déjà lancé à chaque ouverture du navigateur), les
  // AUTRES dépôts ne sont indexés qu'à la demande, la première fois que la
  // portée "Tous les dépôts" est activée — inutile d'indexer en arrière-plan
  // des dépôts que l'utilisateur ne cherche peut-être jamais globalement.
  // Pas attendue par l'appelant, même compromis "résultats partiels qui se
  // complètent" que `reindexActive`.
  async function reindexAllRepos() {
    await Promise.all(State.repositories.map(r => Index.indexRepository(r).catch(e => console.error(e))));
    render();
  }

  // --- Créer une nouvelle note -------------------------------------------------
  // Porté de BrowserScreen.kt (round 10 Android) : bouton "+" -> dialogue de
  // nom -> création dans le dossier actuellement affiché -> ouverture directe
  // dans l'éditeur (contrairement à writhdeck-android, qui se contente de
  // rafraîchir la liste). Round 16 (retour utilisateur) : la même action est
  // aussi accessible depuis le menu ⋮ d'une note existante, pour créer dans
  // SON dossier sans remonter à la racine si on navigue dans un sous-dossier
  // — `_newNoteTarget` porte donc le dossier cible explicitement plutôt que
  // de toujours supposer "le dossier actuellement affiché".

  let _newNoteTarget = null; // {handle, path} — dossier où la nouvelle note sera créée

  function openNewNoteDialog(initialName) {
    _newNoteTarget = { handle: currentDirHandle(), path: currentDirPath() };
    el('new-note-input').value = typeof initialName === 'string' ? initialName : '';
    el('new-note-dlg').showModal();
    el('new-note-input').focus();
  }

  // `_actionsFile` peut venir d'un résultat de recherche (portée récursive),
  // pas forcément du dossier actuellement affiché — on vise donc TOUJOURS le
  // dossier réel de la note ciblée, jamais `currentDirHandle()`.
  async function openNewNoteDialogFromActions() {
    const file = _actionsFile;
    closeNoteActions();
    if (!file) return;
    const repo = activeRepository();
    if (!repo) return;
    const parts = file.path.split('/').filter(Boolean);
    parts.pop();
    const dirPath = parts.length ? parts.join('/') + '/' : '';
    let handle;
    try {
      handle = await FSA.getParentDirHandle(repo.dirHandle, file.path);
    } catch (e) {
      alert(I18n.t('browser.newNoteFailed', { error: e.message }));
      return;
    }
    _newNoteTarget = { handle, path: dirPath };
    el('new-note-input').value = '';
    el('new-note-dlg').showModal();
    el('new-note-input').focus();
  }

  async function confirmNewNote() {
    const raw = el('new-note-input').value.trim();
    el('new-note-dlg').close();
    const target = _newNoteTarget;
    if (!raw || !target) return;
    const repo = activeRepository();
    if (!repo) return;

    const extensions = noteExtensionsList();
    const hasRecognisedExt = extensions.some(ext => raw.toLowerCase().endsWith(ext));
    const finalName = hasRecognisedExt ? raw : raw + (extensions[0] || '');
    // Liste réelle du dossier CIBLE (pas `State.repoFiles`, qui ne reflète
    // que le dossier actuellement affiché — peut différer de la cible
    // quand on vient du menu ⋮ d'une note d'un autre dossier), tous
    // fichiers confondus (pas seulement les notes reconnues) pour ne
    // jamais silencieusement réutiliser/écraser un fichier existant.
    let siblings;
    try {
      ({ files: siblings } = await FSA.listChildren(target.handle, [], true));
    } catch (e) {
      alert(I18n.t('browser.newNoteFailed', { error: e.message }));
      return;
    }
    if (siblings.some(f => f.name.toLowerCase() === finalName.toLowerCase())) {
      alert(I18n.t('browser.newNoteAlreadyExists', { name: finalName }));
      return;
    }

    let created;
    try {
      created = await FSA.createNoteFile(target.handle, raw, extensions);
    } catch (e) {
      alert(I18n.t('browser.newNoteFailed', { error: e.message }));
      return;
    }
    const file = {
      path: target.path + created.name, name: created.name,
      fileHandle: created.handle, lastModified: Date.now()
    };
    // Greffons cochés "à la création" : contenu initial et position du curseur.
    let template = { text: '', cursor: 0 };
    try {
      template = await EditorPlugins.buildNewNoteTemplate(repo, created.name.replace(/\.[^.]*$/, ''));
      if (template.text) {
        const writable = await created.handle.createWritable();
        await writable.write(template.text);
        await writable.close();
        await Storage.setCursor(`${repo.id}::${file.path}`, template.cursor);
      }
    } catch (e) {
      console.error('Échec de l\'application du modèle à la nouvelle note', e);
      template = { text: '', cursor: 0 };
    }
    try {
      await Index.indexNote(repo.id, file, template.text);
    } catch (e) {
      console.error('Échec de l\'indexation de la nouvelle note', e);
    }
    // `openOther` : voir le commentaire de renderFileRow — même risque en
    // panneau épinglé si une AUTRE note dirty était déjà ouverte.
    Editor.openOther(file);
  }

  // Note proposée par un greffon, à côté de `filePath`, la fin du nom sélectionnée.
  async function openNewNoteDialogForPlugin(filePath, name, selectStart) {
    const repo = activeRepository();
    if (!repo) return;
    const parts = filePath.split('/').filter(Boolean);
    parts.pop();
    let handle, free;
    try {
      handle = await FSA.getParentDirHandle(repo.dirHandle, filePath);
      const { files } = await FSA.listChildren(handle, [], true);
      free = Plugins.freeNoteName(name, new Set(files.map(f => f.name.toLowerCase())), noteExtensionsList());
    } catch (e) {
      alert(I18n.t('browser.newNoteFailed', { error: e.message }));
      return;
    }
    _newNoteTarget = { handle, path: parts.length ? parts.join('/') + '/' : '' };
    el('new-note-input').value = free;
    el('new-note-dlg').showModal();
    el('new-note-input').focus();
    el('new-note-input').setSelectionRange(Math.min(selectStart, free.length), free.length);
  }

  // Ligne de texte cliquable dans "Options du dépôt" (jamais une icône
  // isolée dans la barre — demande explicite : rien de potentiellement
  // destructif en accès direct sans contexte). Reste désactivée + relabellisée
  // pendant l'exécution (même retour visuel qu'Android : `isRepairingLinks`),
  // le dialogue reste ouvert derrière l'alerte de résultat.
  function updateRepairButtonLabel() {
    const btn = el('repo-options-repair');
    btn.innerHTML = `${Icons.wrench()} ${I18n.t(btn.disabled ? 'browser.repairingLabel' : 'browser.repairLinksLabel')}`;
  }

  async function repairAllLinks() {
    const repo = activeRepository();
    if (!repo) return;
    el('repo-options-repair').disabled = true;
    updateRepairButtonLabel();
    try {
      const count = await Index.repairAllLinks(repo.id, repo);
      alert(count > 0 ? I18n.t('browser.repairDone', { count }) : I18n.t('browser.repairNothing'));
    } finally {
      el('repo-options-repair').disabled = false;
      updateRepairButtonLabel();
    }
  }

  // Un seul glyphe pour les deux états (le tri par nom/date n'a pas
  // d'équivalent monochrome simple et distinct) — le libellé de l'infobulle
  // dit quel ordre est actif.
  function updateSortButton() {
    const btn = el('browser-sort-btn');
    if (!btn.firstChild) btn.innerHTML = Icons.sort();
    btn.title = State.settings.noteSortOrder === 'modified'
      ? I18n.t('browser.sortByNameTooltip')
      : I18n.t('browser.sortByModifiedTooltip');
  }

  function updateSortFavButton() {
    const on = !!State.settings.noteSortFavoritesFirst;
    const btn = el('browser-sort-fav-btn');
    btn.innerHTML = Icons.star(18, on);
    btn.title = I18n.t('browser.sortFavoritesFirstTooltip', { state: on ? 'on' : 'off' });
  }

  async function toggleSortFavorites() {
    await setNoteSortFavoritesFirst(!State.settings.noteSortFavoritesFirst);
    render();
  }

  async function toggleSort() {
    await setNoteSortOrder(State.settings.noteSortOrder === 'modified' ? 'name' : 'modified');
    render();
  }

  // Bascule "Ce dépôt" / "Tous les dépôts" (round 27a) — visible seulement
  // s'il y a plus d'un dépôt (rien à choisir sinon, même condition
  // qu'Android : `viewModel.repositoryNames.size > 1`).
  function updateSearchScopeButton() {
    const btn = el('browser-search-scope-btn');
    btn.hidden = State.repositories.length <= 1;
    if (btn.hidden) return;
    if (!btn.firstChild) btn.innerHTML = Icons.globe();
    btn.classList.toggle('active', _searchScope === 'all');
    btn.title = _searchScope === 'all'
      ? I18n.t('browser.searchScopeAllTooltip')
      : I18n.t('browser.searchScopeRepoTooltip');
  }

  // "x" de fermeture de la liste épinglée (round 32) — visible seulement en
  // mode épinglé (`body.sticky-workspace-active`), jamais en navigation
  // plein écran normale, où il n'y aurait rien de sensé à "fermer".
  function updateSidebarCloseButton() {
    el('browser-sidebar-close-btn').hidden = !document.body.classList.contains('sticky-workspace-active');
  }

  function toggleSearchScope() {
    _searchScope = _searchScope === 'all' ? 'repo' : 'all';
    if (_searchScope === 'all') reindexAllRepos(); // not awaited — see reindexAllRepos() comment
    render();
  }

  function syncRepoOptionsUI() {
    const repo = activeRepository();
    el('repo-options-include-extension').checked = !!(repo && repo.includeExtensionInLinks);
    el('repo-options-name-input').value = repo ? repo.name : '';
    updateRepairButtonLabel();
  }

  function openRepoOptions() {
    if (!activeRepository()) return;
    syncRepoOptionsUI();
    el('repo-options-dlg').showModal();
  }

  async function confirmRenameRepositoryFromOptions() {
    const repo = activeRepository();
    if (!repo) return;
    await renameRepository(repo, el('repo-options-name-input').value);
    el('repo-options-name-input').value = repo.name;
    render(); // le titre du navigateur (fil d'Ariane) reflète le nouveau nom
  }

  // "Couleur du dépôt"/"Retirer le dépôt" — round "inventaire d'UI comparable", demande
  // explicite de l'utilisateur : unifié avec android/desktop, jusqu'ici accessibles
  // seulement depuis l'écran liste des dépôts (`repositories.js`).

  function pickRepoColorFromOptions() {
    const repo = activeRepository();
    if (repo) Repositories.openColorPicker(repo);
  }

  async function removeRepositoryFromOptions() {
    const repo = activeRepository();
    if (!repo) return;
    if (!confirm(I18n.t('repo.removeConfirm', { name: repo.name }))) return;
    el('repo-options-dlg').close();
    // Même garde-fou "enregistrer avant de quitter" que `backOrUp` : une note ouverte (et non
    // enregistrée) de CE dépôt peut encore être dans le panneau épinglé.
    if (!(await Editor.requestClose())) return;
    await removeRepository(repo.id);
    Repositories.showList();
  }

  // --- Menu "⋮" du navigateur (Options du dépôt / Nouvelle note / Réglages) -
  // Consolide trois points d'entrée auparavant en icônes séparées dans la
  // barre — demande explicite : ne rien laisser en accès direct sans
  // libellé explicite, en particulier "Réparer les liens" (potentiellement
  // long/perturbateur), désormais une ligne texte DANS le dialogue "Options
  // du dépôt", jamais une icône cliquable isolée. Même mécanisme
  // ouvrir/fermer/clic-extérieur/Échap que `editor.js`'s `#editor-menu`.

  function openBrowserMenu() {
    syncRepoOptionsUI();
    el('browser-menu').hidden = false;
  }

  function closeBrowserMenu() {
    el('browser-menu').hidden = true;
  }

  function toggleBrowserMenu() {
    el('browser-menu').hidden ? openBrowserMenu() : closeBrowserMenu();
  }

  function runBrowserMenuAction(fn) {
    return () => { closeBrowserMenu(); fn(); };
  }

  // Back button goes up one folder first, like a normal file manager —
  // only leaves the repository entirely once already at its root (mirrors
  // Android's BrowserScreen: "navigateUp() renvoie false à la racine, seul
  // cas où l'écran se quitte réellement").
  async function backOrUp() {
    if (await dirUp()) { render(); return; }
    // Liste de fichiers épinglée (round 19) : une note ouverte (et non
    // enregistrée) dans le panneau peut encore être là au moment où on
    // quitte le dépôt depuis la racine — même garde-fou "enregistrer avant
    // de quitter" que partout ailleurs. No-op sûr hors mode épinglé (aucune
    // note n'est jamais ouverte à cet instant dans le mode historique).
    if (!(await Editor.requestClose())) return;
    Repositories.showList();
  }

  // Libellés construits avec une icône (pas couverts par le sweep
  // `data-i18n` générique, statique) — regroupés ici pour être rappelés à
  // la fois à l'init et sur l'évènement `i18n:apply` (changement de langue
  // en direct, voir i18n.js).
  function refreshI18nLabels() {
    el('note-actions-rename').innerHTML = `${Icons.edit()} ${I18n.t('common.rename')}`;
    el('note-actions-move').innerHTML = `${Icons.folder()} ${I18n.t('browser.moveTitle')}`;
    el('note-actions-duplicate').innerHTML = `${Icons.copy()} ${I18n.t('common.duplicate')}`;
    el('note-actions-new').innerHTML = `${Icons.filePlus()} ${I18n.t('browser.newNoteTitle')}`;
    el('note-actions-delete').innerHTML = `${Icons.trash()} ${I18n.t('common.delete')}`;
    el('note-rename-confirm').innerHTML = `${Icons.save()} ${I18n.t('common.rename')}`;
    el('browser-menu-images').textContent = '🖼 ' + I18n.t('imageManager.menuRepo');
    el('browser-menu-repo-options').innerHTML = `${Icons.edit()} ${I18n.t('browser.renameRepo')}`;
    el('repo-options-color').innerHTML = `${Icons.droplet()} ${I18n.t('repo.colorTooltip')}`;
    el('repo-options-remove').innerHTML = `${Icons.trash()} ${I18n.t('repo.removeTooltip')}`;
    el('browser-new-note-btn').innerHTML = Icons.filePlus();
    el('browser-menu-settings').innerHTML = `${Icons.gear()} ${I18n.t('common.settings')}`;
    el('repo-options-rename-save').innerHTML = Icons.save();
    updateRepairButtonLabel();
    updateSortButton();
    updateSortFavButton();
    el('browser-search-input').placeholder = searchPlaceholder(_searchMode);
  }

  // --- Redimensionnement du panneau de fichiers épinglé (round 19bis) ------
  // Pas de plancher lié au contenu (demande explicite : "même si c'est plus
  // petit que la longueur du titre de la plus longue note") — seules ces
  // bornes fixes s'appliquent. Live pendant le glisser (variable CSS mise à
  // jour à chaque `mousemove`, pas de re-render coûteux) ; persisté une
  // seule fois au relâchement (`setFileListSidebarWidth`), pas à chaque
  // pixel glissé.
  const FILE_LIST_SIDEBAR_MIN = 160;
  const FILE_LIST_SIDEBAR_MAX = 640;

  function wireSidebarResizer() {
    const handle = el('file-list-sidebar-resizer');
    let dragWidth = null;

    function clamp(px) {
      return Math.min(FILE_LIST_SIDEBAR_MAX, Math.max(FILE_LIST_SIDEBAR_MIN, px));
    }

    handle.addEventListener('mousedown', e => {
      dragWidth = State.settings.fileListSidebarWidth;
      handle.classList.add('resizing');
      document.body.style.userSelect = 'none'; // évite de sélectionner le texte en dessous pendant le glisser
      e.preventDefault();
    });

    document.addEventListener('mousemove', e => {
      if (dragWidth === null) return;
      const rect = el('browser-screen').getBoundingClientRect();
      dragWidth = clamp(e.clientX - rect.left);
      document.documentElement.style.setProperty('--file-list-sidebar-width', dragWidth + 'px');
      // Round 33 : rétrécir le panneau agrandit d'autant l'éditeur — sans
      // ce rappel, le plafond des marges du mode sans distraction
      // (calculé contre la largeur de #ed-main) resterait périmé jusqu'au
      // prochain déclencheur (redimensionnement de fenêtre, bascule du
      // mode) plutôt que de suivre le glisser en direct.
      applyEditorTypography();
    });

    document.addEventListener('mouseup', () => {
      if (dragWidth === null) return;
      handle.classList.remove('resizing');
      document.body.style.userSelect = '';
      setFileListSidebarWidth(dragWidth);
      dragWidth = null;
    });
  }

  function init() {
    document.addEventListener("agetint:change", () => render());
    el('browser-tags-btn').innerHTML = Icons.tag();
    wireSidebarResizer();
    refreshI18nLabels();
    document.addEventListener('i18n:apply', refreshI18nLabels);
    document.addEventListener('foldercounts:updated', updateFolderCounts);

    el('browser-back-btn').addEventListener('click', backOrUp);
    // Recherche affichée pendant l'indexation : elle se complète au fur et à mesure.
    document.addEventListener('index:progress', () => {
      const searching = el('browser-search-input').value.trim() || _searchMode === 'noid' || State.settings.noteSortFavoritesFirst;
      if (!el('browser-screen').hidden && searching) render();
    });
    el('browser-refresh-btn').addEventListener('click', async () => { await rescan(); reindexActive(); });
    el('browser-new-note-btn').addEventListener('click', openNewNoteDialog);
    el('browser-sort-btn').addEventListener('click', toggleSort);
    el('browser-sort-fav-btn').addEventListener('click', toggleSortFavorites);
    el('browser-search-scope-btn').addEventListener('click', toggleSearchScope);
    el('browser-sidebar-close-btn').addEventListener('click', () => Editor.hideFileListSidebar());

    el('browser-menu-btn').addEventListener('click', toggleBrowserMenu);
    el('browser-menu-repo-options').addEventListener('click', runBrowserMenuAction(openRepoOptions));
    el('browser-menu-images').addEventListener('click', runBrowserMenuAction(() => {
      const repo = activeRepository();
      if (repo) ImageManager.open({ repo, notePath: null, getText: () => '', onNoteImageDeleted: () => {}, onChanged: () => rescan() });
    }));
    el('browser-menu-settings').addEventListener('click', runBrowserMenuAction(() => Settings.open('browser-screen')));
    el('browser-menu-help').addEventListener('click', runBrowserMenuAction(() => {})); // ferme le menu (voir help.js)
    document.addEventListener('click', e => {
      if (el('browser-menu').hidden) return;
      if (e.target === el('browser-menu-btn') || el('browser-menu').contains(e.target)) return;
      closeBrowserMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !el('browser-menu').hidden) closeBrowserMenu();
    });

    el('new-note-cancel').addEventListener('click', () => el('new-note-dlg').close());
    el('new-note-create').addEventListener('click', confirmNewNote);
    el('new-note-input').addEventListener('keydown', e => { if (e.key === 'Enter') confirmNewNote(); });

    el('note-actions-close').addEventListener('click', closeNoteActions);
    el('note-actions-rename').addEventListener('click', openRenameFromActions);
    el('note-actions-move').addEventListener('click', () => { const f = _actionsFile; closeNoteActions(); if (f) openMoveDialog(f); });
    el('note-actions-duplicate').addEventListener('click', duplicateFromActions);
    el('note-actions-new').addEventListener('click', openNewNoteDialogFromActions);
    el('note-actions-delete').addEventListener('click', deleteFromActions);

    el('note-rename-cancel').addEventListener('click', () => el('note-rename-dlg').close());
    el('note-rename-confirm').addEventListener('click', confirmNoteRenameFromBrowser);

    el('note-move-close').addEventListener('click', () => el('note-move-dlg').close());
    el('note-move-cancel').addEventListener('click', () => el('note-move-dlg').close());
    el('note-move-confirm').addEventListener('click', performMove);
    el('note-move-repo-select').addEventListener('change', e => {
      _moveTargetRepo = State.repositories.find(r => r.id === e.target.value) || _moveTargetRepo;
      _movePath = [{ name: _moveTargetRepo.name, handle: _moveTargetRepo.dirHandle, path: '' }];
      renderMoveBreadcrumbAndList();
    });

    el('browser-search-input').addEventListener('input', scheduleRender);
    // Nom sans résultat : Entrée propose de créer la note (ouvrir ou créer).
    el('browser-search-input').addEventListener('keydown', e => {
      if (e.key !== 'Enter' || _searchMode !== 'name') return;
      const q = el('browser-search-input').value.trim();
      if (q && !el('browser-list').querySelector('.file-item')) {
        e.preventDefault();
        openNewNoteDialog(q);
      }
    });
    // Ctrl+Maj+O : recherche par nom, depuis n'importe quel écran de note ou de dépôt.
    document.addEventListener('keydown', async e => {
      if (!(e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'O' || e.key === 'o'))) return;
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (el('browser-screen').hidden) {
        if (el('editor-screen').hidden) return;
        if (!(await Editor.requestClose())) return;
        if (el('browser-screen').hidden) return;
      }
      document.querySelector('#browser-search-mode button[data-mode="name"]').click();
      const input = el('browser-search-input');
      input.focus();
      input.select();
    });
    el('browser-search-clear-btn').addEventListener('click', () => {
      el('browser-search-input').value = '';
      el('browser-search-input').focus();
      render(); // immédiat, pas de debounce à attendre pour un clic explicite
    });
    for (const btn of document.querySelectorAll('#browser-search-mode button')) {
      btn.addEventListener('click', () => {
        _searchMode = btn.dataset.mode;
        for (const b of document.querySelectorAll('#browser-search-mode button')) b.classList.toggle('active', b === btn);
        el('browser-search-input').placeholder = searchPlaceholder(_searchMode);
        // Le bouton "parcourir les tags" n'a de sens qu'en mode #Tag — même
        // condition qu'Android (`if (viewModel.mode == SearchMode.TAG)`).
        el('browser-tags-btn').hidden = _searchMode !== 'tag';
        render();
      });
    }
    el('browser-tags-btn').addEventListener('click', openTagBrowser);
    el('tag-browser-close').addEventListener('click', () => el('tag-browser-dlg').close());

    el('repo-options-close').addEventListener('click', () => el('repo-options-dlg').close());
    el('repo-options-rename-save').addEventListener('click', confirmRenameRepositoryFromOptions);
    el('repo-options-name-input').addEventListener('keydown', e => { if (e.key === 'Enter') confirmRenameRepositoryFromOptions(); });
    el('repo-options-repair').addEventListener('click', runBrowserMenuAction(repairAllLinks));
    el('repo-options-include-extension').addEventListener('change', async e => {
      const repo = activeRepository();
      if (!repo) return;
      await setIncludeExtensionInLinks(repo, e.target.checked);
    });
    el('repo-options-color').addEventListener('click', runBrowserMenuAction(pickRepoColorFromOptions));
    el('repo-options-remove').addEventListener('click', runBrowserMenuAction(removeRepositoryFromOptions));
    el('browser-menu-help').addEventListener('click', closeBrowserMenu);
  }

  // matchesQuery/renderFileRow/contentExcerpt/reindexAllRepos exportés pour
  // repositories.js (recherche depuis l'accueil, round 28) - réutilise le
  // même matching, rendu de ligne et déclenchement d'indexation plutôt que
  // de les dupliquer.
  return { init, render, rescan, openActive, matchesQuery, renderFileRow, contentExcerpt, searchHint, reindexAllRepos, openNewNoteDialogForPlugin };
})();

