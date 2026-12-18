'use strict';
// Editor screen — phase 2 (textarea+overlay technique from writhdeck-web,
// read/write via FileSystemFileHandle) + phase 3 (preview toggle rendering
// the real txt2tags AST to HTML) + phase 5 (Zettelkasten: insert ID/link,
// backlinks panel, clickable resolved ZkLinks in preview, link repair on
// open) + phase 6 (TOC, settings). Top bar and "⋮" overflow menu are a
// faithful port of zettelium-android's `EditorScreen.kt` top app bar: TOC,
// backlinks (badge count), preview/edit toggle, save always visible;
// insert ID/insert link (hidden while previewing), rename, create/restore
// backup, and settings live in the overflow menu — same order, same
// reasoning ("actions moins fréquentes que naviguer/prévisualiser/
// enregistrer").
const Editor = (() => {
  const ta  = () => document.getElementById('ed-input');
  const pre = () => document.getElementById('ed-highlight');
  const el  = id => document.getElementById(id);

  let _repo = null;   // active Repository at the time this note was opened
  let _file = null;   // NoteFile currently open (path, name, fileHandle, ...)
  let _zkId = null;    // this note's own Zettelkasten ID, if any (from the index or freshly detected)
  let _dirty = false;
  let _previewMode = false;
  // Mode sans distraction (round 24) — variable de session pure, comme
  // `_previewMode`/`_tocPinned` (retiré au round 12) : jamais persistée,
  // retombe à false à chaque fermeture de note (voir close()).
  let _distractionFree = false;
  let _baselineMtime = null; // mtime last seen/written on disk — see checkExternalChange()
  let _checkingExternal = false; // reentrancy guard (focus + save can race)
  let _autosaveTimer = null; // pending debounced autosave, if any — see scheduleAutosave()

  // Point de départ d'un glisser-sélection réel (mousedown -> mousemove ->
  // mouseup), round 27 — voir le listener 'mousedown'/'mousemove' plus bas
  // et le commentaire de `correctedOffsetAt` : round 20bis n'avait corrigé
  // que le clic simple, laissant explicitement le glisser à la résolution
  // native (même cause racine, jamais traitée pour ce cas précis).
  //
  // Round 29 (retour utilisateur : décalage croissant avec un texte long) —
  // `_dragAnchorOffset` (pas `_dragAnchorClientX/Y`) : un OFFSET DE TEXTE
  // résolu immédiatement au `mousedown`, pas des coordonnées écran
  // mémorisées pour être réinterprétées plus tard au `mouseup`. Nécessaire
  // parce qu'un glisser assez long pour approcher le bord de la zone
  // visible déclenche l'auto-scroll natif du textarea PENDANT le glisser —
  // si on avait stocké de simples coordonnées client (comme avant ce
  // round), les réinterpréter à la fin (après que le contenu a défilé
  // sous ce point fixe de l'écran) désignerait un tout autre texte que
  // celui qui s'y trouvait au moment du clic. Résoudre l'ancre tout de
  // suite (avant tout défilement) élimine le problème à la racine ; seul le
  // point de RELÂCHEMENT (`mouseup`) a besoin d'être résolu "en direct",
  // puisqu'il reflète déjà l'état actuel (post-défilement) du contenu.
  let _dragAnchorOffset = null;
  let _didDragSelect = false;

  // Liste de fichiers épinglée masquée par l'utilisateur (round 32, "x" tout
  // à droite de la liste — même principe que `#toc-panel-close-btn`) —
  // variable de session pure, comme `_tocPinned` (retiré round 12) : jamais
  // persistée, ne modifie PAS `State.settings.fileListSidebarMode` lui-même
  // (qui reste actif), juste "cachée pour l'instant". `open()` la respecte
  // en changeant de note (ne réaffiche pas la liste tant qu'elle est
  // masquée), `close()` la réinitialise (rouvrir la liste quand plus aucune
  // note n'est affichée, pour ne pas coincer l'utilisateur sans aucun moyen
  // de choisir une autre note).
  let _fileListSidebarHiddenByUser = false;

  // Throttle de l'aperçu visuel du glisser (round 31) — voir le listener
  // 'mousemove' plus bas.
  let _lastDragPreviewTime = 0;

  // Recherche dans le texte en cours d'édition (Ctrl+F / menu ⋮) — voir la
  // section "Find in note" plus bas.
  let _searchTerm = '';
  let _matches    = [];
  let _matchIdx   = -1;

  // Notes chiffrées façon QOwnNotes (`qon-crypto: 2`, voir crypto.js — port de
  // zettelium-android round 27/38, `NoteCrypto`/`EditorViewModel`). Le contenu affiché/
  // édité (`ta().value`) reste TOUJOURS le texte en clair quand `_cryptoPassword` est
  // connu (édition/undo/recherche/TOC portent dessus sans changement) ; seule l'écriture
  // sur disque (voir `toDiskContent`) rechiffre à la volée avec un nouveau salt/nonce à
  // chaque fois. Le mot de passe n'est JAMAIS persisté (SharedPreferences/localStorage) —
  // vit seulement dans cette variable de module, perdu à la fermeture de la note/de
  // l'onglet, redemandé à chaque ouverture (même choix explicite qu'Android).
  let _isEncrypted = false;
  let _cryptoPassword = null;
  // Contexte de la demande de mot de passe en cours (`promptForPassword`), `null` sinon.
  let _passwordPromptCtx = null;

  // Sauvegarde automatique (round 10) — porté d'`EditorViewModel
  // .scheduleAutosave`/`AUTOSAVE_DELAY_MS` : vrai debounce (2s d'inactivité
  // de frappe, pas un intervalle fixe — chaque frappe repousse le
  // déclenchement), appelé à chaque frappe (onInput), et qui appelle
  // exactement le même `save()` que le bouton manuel (donc soumis aux mêmes
  // vérifications de modification externe) — pas de chemin simplifié.
  const AUTOSAVE_DELAY_MS = 2000;

  function scheduleAutosave() {
    if (_autosaveTimer) { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
    if (!State.settings.autosaveEnabled) return;
    _autosaveTimer = setTimeout(() => { _autosaveTimer = null; save(); }, AUTOSAVE_DELAY_MS);
  }

  function cancelAutosave() {
    if (_autosaveTimer) { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
  }

  // Clé de stockage du curseur — équivalent de NoteCursorStore.kt (offset de
  // caractère par identité de document ; ici `${repositoryId}::${path}` fait
  // office d'identité stable, pas besoin d'un URI).
  function cursorKey(repo, file) {
    return `${repo.id}::${file.path}`;
  }

  // Sauvegarde la position du curseur de la note ACTUELLEMENT affichée avant
  // de la quitter (fermeture, ou changement de note via openOther) — même
  // déclenchement qu'Android (`onDispose`), best-effort.
  async function saveCursorPosition() {
    if (!_repo || !_file) return;
    try {
      await Storage.setCursor(cursorKey(_repo, _file), ta().selectionStart);
    } catch (e) {
      console.error('Échec de la sauvegarde de la position du curseur', e);
    }
  }

  // Dernière note ouverte, rouverte au prochain lancement (voir Repositories.restoreLastNote).
  function rememberLastNote() {
    if (!_repo || !_file) return;
    Storage.setMeta('lastNote', { repoId: _repo.id, path: _file.path }).catch(() => {});
    Storage.setMeta('lastRepo', _repo.id).catch(() => {});
  }

  // Le curseur n'était enregistré qu'à la fermeture de la note : fermer l'onglet le perdait.
  // Enregistrement différé à chaque déplacement, plus un enregistrement immédiat quand la
  // page passe en arrière-plan.
  let _cursorSaveTimer = null;
  function scheduleCursorSave() {
    if (!_file) return;
    clearTimeout(_cursorSaveTimer);
    _cursorSaveTimer = setTimeout(saveCursorPosition, 1000);
  }

  async function open(file, options = {}) {
    await saveCursorPosition(); // de la note précédente, si l'éditeur était déjà ouvert sur une autre
    const prevPath = _file ? _file.path : null;
    const prevRepoId = _repo ? _repo.id : null; // pour Tabs : un suivi de lien remplace l'onglet de cette note

    // Garde-fou : ni image ni autre binaire dans l'éditeur.
    if (Attachments.isImageName(file.name)) {
      alert(I18n.t('editor.notText', { name: file.name }));
      return;
    }
    let rawContent;
    try {
      rawContent = await FSA.readFileText(file.fileHandle);
    } catch (e) {
      alert(I18n.t('editor.openFailed', { name: file.name, error: e.message }));
      return;
    }

    if (Attachments.looksBinary(rawContent)) {
      alert(I18n.t('editor.notText', { name: file.name }));
      return;
    }

    _repo = activeRepository();
    _file = file;
    _dirty = false;
    _previewMode = false;
    _isEncrypted = false;
    _cryptoPassword = null;
    try {
      _baselineMtime = (await FSA.statFile(file.fileHandle, true)).lastModified;
    } catch (e) {
      _baselineMtime = file.lastModified;
    }

    // Détecte un bloc chiffré façon QOwnNotes (`qon-crypto: 2`, voir crypto.js) — s'il y en
    // a un, demande le mot de passe (annuler affiche le contenu brut tel quel, éditable
    // autour du bloc chiffré sans le déchiffrer — round 38 Android, porté ici dès le
    // départ). Met à jour `_isEncrypted`/`_cryptoPassword`.
    const content = await resolveDisplayContent(rawContent);
    _zkId = detectZkId(file, content);

    // Liste de fichiers épinglée (round 19) : ne cache pas le navigateur,
    // et une fois entré dans ce mode, `sticky-workspace-active` reste posée
    // même après fermeture de la note (voir `close()`) — seule la sortie du
    // dépôt (`Repositories.showList()`) ou l'ouverture des réglages
    // (`Settings.open`) la retire.
    const sticky = State.settings.fileListSidebarMode;
    document.body.classList.toggle('sticky-workspace-active', sticky);
    // Round 32 : si l'utilisateur a masqué la liste via le "x" pendant
    // cette session, elle reste masquée en changeant de note — même
    // principe que le panneau TOC, qui ne se rouvre jamais tout seul non
    // plus une fois fermé explicitement.
    el('browser-screen').hidden = sticky ? _fileListSidebarHiddenByUser : true;
    el('editor-screen').hidden = false;
    el('editor-note-view').hidden = false;
    el('editor-empty-state').hidden = true;
    el('ed-wrap').hidden = false;
    el('ed-preview').hidden = true;
    el('editor-preview-btn').innerHTML = Icons.eye();
    el('editor-preview-btn').title = I18n.t('editor.previewTooltip');

    // Recherche de la note précédente (le cas échéant) : fermée sans
    // animation avant de charger le nouveau texte — ses `_matches` sont des
    // offsets dans l'ancien contenu, invalides ici. Rouverte plus bas si
    // `options.searchTerm` est fourni (clic sur un résultat de recherche de
    // contenu depuis le navigateur).
    el('ed-search-bar').hidden = true;
    _searchTerm = ''; _matches = []; _matchIdx = -1;
    el('ed-search-count').textContent = '';

    const input = ta();
    input.value = content;
    // Remet le pre au même défilement (0) que le textarea, tout juste
    // réinitialisé par l'assignation de `.value` ci-dessus — sinon `pre()`
    // peut garder le `scrollTop` de la note PRÉCÉDENTE un court instant, ce
    // qui fausserait `pixelTopForOffset` (mesuré sur le rendu réel de
    // l'overlay, voir plus bas) juste après.
    syncScroll();
    rehighlight();
    updateTitle();
    updateBacklinksBadge();
    input.focus();

    // Si le panneau TOC latéral était déjà affiché (note précédente dans la
    // même session éditeur), le rafraîchir pour la note nouvellement
    // ouverte plutôt que de laisser des titres périmés visibles.
    if (State.settings.tocSidebarMode && !_tocHidden) openTocSidebar();
    else hideTocSidebar();

    // Restaure la position du curseur sauvegardée, sinon retombe sur la fin
    // du contenu (comportement historique conservé, même repli qu'Android :
    // "retombe sur la fin du contenu si aucune position connue").
    let offset = content.length;
    if (_repo) {
      try {
        const stored = await Storage.getCursor(cursorKey(_repo, file));
        if (stored !== undefined && stored >= 0 && stored <= content.length) offset = stored;
      } catch (e) {
        console.error('Échec de la lecture de la position du curseur', e);
      }
    }
    input.setSelectionRange(offset, offset);
    rememberLastNote();
    if (_repo) Tabs.noteOpened(_repo.id, file, options.tabMode, prevPath, prevRepoId);
    const top = pixelTopForOffset(offset);
    input.scrollTop = Math.max(0, top - input.clientHeight / 3);
    // Synchronise `pre()` immédiatement plutôt que d'attendre l'évènement
    // 'scroll' (asynchrone) — sinon une mesure faite juste après (ex. le
    // clic corrigé, `correctedOffsetAt`) verrait encore l'ancien défilement.
    syncScroll();

    // Recherche de contenu depuis le navigateur (browser.js) : on saute
    // directement à la première occurrence du terme cherché, en écrasant le
    // positionnement du curseur ci-dessus (l'intention explicite ici, c'est
    // de retrouver ce passage-là, pas de reprendre où on s'était arrêté).
    if (options.searchTerm) searchOpenWithTerm(options.searchTerm);

    // Rattrape un renommage fait hors de l'app depuis la dernière fois
    // (round 5 Android, "garantie de résistance au renommage") — best-effort,
    // ne bloque jamais l'ouverture si ça échoue.
    if (_repo && _zkId) {
      const target = ZettelkastenLinks.linkTarget(file.name, _repo.includeExtensionInLinks, noteExtensionsList());
      Index.repairBacklinksFor(_repo.id, _zkId, target, file.path).catch(e =>
        console.error('Échec de la réparation des liens à l\'ouverture', e));
    }

    // Rafraîchit le surlignage de la note active dans le panneau épinglé
    // (`Browser.render()` redessine la liste, `renderFileRow` compare
    // `Editor.currentPath()` à chaque ligne) — inutile hors mode épinglé.
    if (sticky) Browser.render();
  }

  // Préfère l'entrée déjà indexée (évite de reparser) ; retombe sur une
  // détection directe si l'index n'a pas encore fini de tourner en arrière-
  // plan (Browser.reindexActive() n'est pas attendu avant que l'utilisateur
  // puisse cliquer un fichier).
  function detectZkId(file, content) {
    const indexed = _repo ? Index.findByPath(_repo.id, file.path) : undefined;
    if (indexed) return indexed.zkId;
    const idRegex = ZettelkastenLinks.compileIdRegex(State.settings.idPattern);
    return ZettelkastenLinks.extractId(file.name, content, idRegex);
  }

  // --- Notes chiffrées façon QOwnNotes (crypto.js) ----------------------------

  // Résout le contenu à AFFICHER/ÉDITER pour `rawContent` (le texte tel qu'il est
  // réellement sur le disque) : si aucun bloc chiffré n'y est détecté, le renvoie tel
  // quel. Sinon, réutilise le mot de passe de session s'il fonctionne encore (cas d'un
  // rechargement — `reloadFromDisk` — pendant que la note est déjà déverrouillée), sinon
  // demande le mot de passe (`promptForPassword`). Annuler la demande N'EXCLUT PAS de la
  // note (round 38 Android, porté ici dès le départ) : `_isEncrypted` reste vrai (la note
  // EST toujours chiffrée sur le disque) mais `_cryptoPassword` reste `null` — le texte
  // brut (titre en clair + bloc chiffré intact) est affiché tel quel, éditable AUTOUR du
  // bloc chiffré sans jamais le déchiffrer ; `toDiskContent` (voir `save()`) réécrira ce
  // texte tel quel puisqu'aucun mot de passe n'est connu pour le rechiffrer.
  async function resolveDisplayContent(rawContent) {
    const block = NoteCrypto.findEncryptedBlock(rawContent);
    if (!block || !block.envelope) {
      _isEncrypted = false;
      _cryptoPassword = null;
      return rawContent;
    }
    if (_cryptoPassword) {
      const cached = await NoteCrypto.decrypt(block.envelope, _cryptoPassword);
      if (cached !== null) {
        _isEncrypted = true;
        return NoteCrypto.buildDecryptedText(rawContent, block, cached);
      }
    }
    const result = await promptForPassword(block.envelope);
    if (!result) {
      _isEncrypted = true;
      _cryptoPassword = null;
      return rawContent;
    }
    _isEncrypted = true;
    _cryptoPassword = result.password;
    return NoteCrypto.buildDecryptedText(rawContent, block, result.plaintext);
  }

  // Affiche `#note-password-dlg` et résout une fois la saisie tranchée — `{ password,
  // plaintext }` si le mot de passe est correct, `null` si l'utilisateur annule. Le
  // déchiffrement est tenté DANS le gestionnaire du bouton "Déverrouiller" (pas ici) pour
  // pouvoir réafficher une erreur et laisser le dialogue ouvert sur un mauvais mot de
  // passe, sans effacer ce que l'utilisateur a tapé.
  function promptForPassword(envelope) {
    el('note-password-input').value = '';
    el('note-password-error').hidden = true;
    el('note-password-hide-toggle').checked = true;
    applyPasswordVisibility('note-password-input', true);
    el('note-password-dlg').showModal();
    el('note-password-input').focus();
    return new Promise(resolve => { _passwordPromptCtx = { resolve, envelope }; });
  }

  function cancelPasswordPrompt() {
    const ctx = _passwordPromptCtx;
    if (!ctx) return;
    _passwordPromptCtx = null;
    el('note-password-dlg').close();
    ctx.resolve(null);
  }

  async function confirmPasswordPrompt() {
    const ctx = _passwordPromptCtx;
    if (!ctx) return;
    const password = el('note-password-input').value;
    if (!password) return;
    el('note-password-confirm').disabled = true;
    const plaintext = await NoteCrypto.decrypt(ctx.envelope, password);
    el('note-password-confirm').disabled = false;
    if (plaintext === null) {
      el('note-password-error').hidden = false;
      return; // dialogue reste ouvert, mot de passe déjà tapé conservé
    }
    _passwordPromptCtx = null;
    el('note-password-dlg').close();
    ctx.resolve({ password, plaintext });
  }

  // Bascule le champ entre `type="password"` (masqué) et `type="text"` (en clair) — coche
  // "Masquer le mot de passe" partagée par les dialogues de mot de passe, cochée par
  // défaut (comportement historique inchangé).
  function applyPasswordVisibility(inputId, hidden) {
    el(inputId).type = hidden ? 'password' : 'text';
  }

  // Le contenu tel qu'il doit être écrit sur le disque — rechiffré à la volée (nouveaux
  // salt/nonce à chaque appel, jamais réutilisés, comme QOwnNotes) si la note est
  // actuellement chiffrée ET qu'un mot de passe de session est connu ; identique à
  // `content` sinon (note en clair, ou note chiffrée jamais déverrouillée cette session —
  // voir `resolveDisplayContent`, le bloc chiffré traverse alors intact).
  async function toDiskContent(content) {
    if (!_isEncrypted || !_cryptoPassword) return content;
    return NoteCrypto.encryptNoteText(content, _cryptoPassword, NoteCrypto.DEFAULT_ITERATIONS);
  }

  function openEncryptDialog() {
    el('encrypt-note-password').value = '';
    el('encrypt-note-confirm-password').value = '';
    el('encrypt-note-mismatch').hidden = true;
    el('encrypt-note-hide-toggle').checked = true;
    applyPasswordVisibility('encrypt-note-password', true);
    applyPasswordVisibility('encrypt-note-confirm-password', true);
    el('encrypt-note-dlg').showModal();
    el('encrypt-note-password').focus();
  }

  function confirmEncrypt() {
    const password = el('encrypt-note-password').value;
    const confirmPassword = el('encrypt-note-confirm-password').value;
    if (!password || password !== confirmPassword) {
      el('encrypt-note-mismatch').hidden = password === confirmPassword;
      return;
    }
    el('encrypt-note-dlg').close();
    _isEncrypted = true;
    _cryptoPassword = password;
    _dirty = true;
    updateTitle();
    updateEditorMenuVisibility();
    scheduleAutosave();
  }

  function confirmDecrypt() {
    el('decrypt-note-dlg').close();
    _isEncrypted = false;
    _cryptoPassword = null;
    _dirty = true;
    updateTitle();
    updateEditorMenuVisibility();
    scheduleAutosave();
  }

  function updateTitle() {
    el('editor-title').textContent = _file ? (_file.name + (_dirty ? ' •' : '')) : '';
    el('editor-save-btn').disabled = !_dirty;
    el('editor-encrypted-icon').hidden = !_isEncrypted;
  }

  function updateBacklinksBadge() {
    const badge = el('editor-backlinks-badge');
    const count = (_repo && _zkId) ? Index.backlinksFor(_repo.id, _zkId, _file.path).length : 0;
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }

  function markDirty() {
    if (_dirty) return;
    _dirty = true;
    updateTitle();
  }

  function isMarkdown() {
    return State.settings.markupPreference === 'markdown';
  }

  function rehighlight() {
    const searchVisible = !el('ed-search-bar').hidden;
    pre().innerHTML = Highlight.highlight(ta().value, searchVisible ? _searchTerm : '', isMarkdown());
    syncOverlayMetrics();
    updateSelectionHighlight();
    updateCaretIndicator();
    scheduleTocRefresh();
  }

  // Trouve le (nœud texte, offset local) du pre #ed-highlight correspondant
  // à un offset de caractère dans le texte BRUT (celui de ta().value). Les
  // nœuds texte du pre, parcourus dans l'ordre du document, reconstruisent
  // exactement ce texte brut caractère pour caractère (Highlight.highlight()
  // enveloppe des sous-chaînes dans des <span>, il n'ajoute/ne retire jamais
  // de caractère à l'intérieur d'une ligne — le seul surplus est un '\n'
  // final artificiel après la dernière ligne, hors de portée des offsets de
  // sélection réels puisque toujours <= ta().value.length).
  function domPositionForOffset(offset) {
    return domPositionWithin(pre(), offset);
  }

  // Comme ci-dessus, mais cherche seulement dans `root` (un sous-arbre du
  // pre, ex. le `<span class="hl-line">` d'une seule ligne) — utilisé pour
  // localiser le caret DANS sa ligne (voir `lineElementForOffset` plus bas).
  function domPositionWithin(root, offset) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remaining = offset;
    let node, last = null;
    while ((node = walker.nextNode())) {
      last = node;
      const len = node.textContent.length;
      if (remaining <= len) return { node, offset: remaining };
      remaining -= len;
    }
    return last ? { node: last, offset: last.textContent.length } : null;
  }

  // Localise le `<span class="hl-line">` correspondant à un offset de
  // caractère global, plus l'offset LOCAL à l'intérieur de cette ligne —
  // en comptant les '\n' comme `Highlight.highlight()` (une ligne par
  // `\n`, y compris vide). Nécessaire pour le caret sur une ligne VIDE :
  // `Highlight.highlight()` rend une ligne vide comme `<span
  // class="hl-line"></span>` SANS aucun nœud texte à l'intérieur — la
  // position s'y trouvant n'existe qu'au travers du '\n' séparateur
  // partagé avec la ligne précédente, une position AMBIGÜE pour un `Range`
  // collé dessus (juste avant vs juste après le retour à la ligne, deux
  // rendus visuels différents) que certains navigateurs résolvent en un
  // rect vide — d'où le caret qui disparaissait sur une ligne vide.
  // Localiser la LIGNE d'abord élimine l'ambiguïté : chaque `.hl-line` a
  // sa propre géométrie (`min-height: 1lh` en CSS), même vide.
  function lineElementForOffset(offset) {
    const text = ta().value;
    let lineStart = 0;
    let lineIndex = 0;
    for (let i = 0; i < offset && i < text.length; i++) {
      if (text[i] === '\n') { lineStart = i + 1; lineIndex++; }
    }
    const lines = pre().querySelectorAll(':scope > span.hl-line');
    const span = lines[lineIndex];
    return span ? { span, localOffset: offset - lineStart } : null;
  }

  // Range (ou, à défaut, l'élément lui-même) collé sur le texte réel d'UNE
  // ligne, jamais sur le '\n' séparateur ambigu entre deux lignes — utilisé
  // par `updateCaretIndicator`. Renvoie soit un `Range` collé sur un vrai
  // nœud texte, soit directement le `<span class="hl-line">` pour une
  // ligne VIDE (aucun nœud texte à l'intérieur) : **vérifié empiriquement**
  // qu'un `Range` construit via `selectNodeContents(élément); collapse()`
  // renvoie un rect systématiquement VIDE dans Chromium (`getClientRects()`
  // longueur 0 ET `getBoundingClientRect()` tout à zéro) dès que le
  // conteneur est un ÉLÉMENT sans nœud texte — y compris pour une ligne
  // NON vide, d'où l'usage de `domPositionWithin` même pour un
  // `localOffset` de 0. `Element.getClientRects()`/
  // `getBoundingClientRect()` existent aussi et ont la même signature que
  // `Range` : l'appelant peut traiter les deux valeurs de retour de façon
  // uniforme sans distinguer leur type.
  function lineRangeForOffset(offset) {
    const lineInfo = lineElementForOffset(offset);
    if (!lineInfo) return null;
    const pos = domPositionWithin(lineInfo.span, lineInfo.localOffset);
    if (!pos) return lineInfo.span; // ligne vide — géométrie de l'élément lui-même (son bord gauche = début de ligne)
    const range = new Range();
    range.setStart(pos.node, pos.offset);
    range.collapse(true);
    return range;
  }

  // Inverse de `domPositionForOffset` : (nœud texte, offset local) du pre -> offset dans le texte brut.
  function offsetForDomPosition(node, nodeOffset) {
    const walker = document.createTreeWalker(pre(), NodeFilter.SHOW_TEXT);
    let total = 0;
    let n;
    while ((n = walker.nextNode())) {
      if (n === node) return total + nodeOffset;
      total += n.textContent.length;
    }
    return total;
  }

  // Inverse de `lineElementForOffset` : offset GLOBAL de texte brut du
  // DÉBUT d'un `<span class="hl-line">` donné (round 30) — compte les '\n'
  // de `ta().value` jusqu'à atteindre l'index de cette ligne parmi ses
  // sœurs, même logique de comptage que `lineElementForOffset` mais dans
  // l'autre sens (élément -> offset plutôt qu'offset -> élément).
  function globalOffsetOfLineStart(lineSpan) {
    const lines = pre().querySelectorAll(':scope > span.hl-line');
    let lineIndex = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] === lineSpan) { lineIndex = i; break; }
    }
    if (lineIndex < 0) return null;
    const text = ta().value;
    let offset = 0, currentLine = 0;
    for (let i = 0; i < text.length && currentLine < lineIndex; i++) {
      if (text[i] === '\n') { currentLine++; offset = i + 1; }
    }
    return currentLine === lineIndex ? offset : text.length;
  }

  // Un clic natif sur le vrai textarea résout sa position selon SES PROPRES
  // métriques UNIFORMES (une seule taille de police pour toutes les lignes)
  // — alors que l'overlay, lui, agrandit les lignes de titre
  // (`.hl-h1`..`.hl-h4`), donc pousse tout ce qui suit plus bas. Sur une
  // note avec plusieurs titres, ce décalage s'accumule au point qu'un clic
  // visuellement posé sur une ligne donnée de l'overlay peut atterrir,
  // selon la résolution native (uniforme) du textarea, sur une AUTRE ligne
  // — retrouvé par mesure directe (headless + clic réel simulé) : avec 15
  // titres, cliquer sur la dernière ligne visible plaçait le curseur en
  // toute fin de note. Corrigé en retrouvant la VRAIE position cliquée
  // dans le rendu de l'overlay via `caretRangeFromPoint` — qui fait son
  // propre hit-test (comme `elementFromPoint`) et ignore normalement le
  // pre (`pointer-events: none`, purement décoratif) au profit du textarea
  // par-dessus (`z-index:1`) : bascule temporaire des deux (le pre devient
  // hit-testable, le textarea non) pendant la seule durée de la mesure,
  // restaurée aussitôt (synchrone, aucun effet visible) — vérifié par
  // mesure directe que `caretRangeFromPoint` retrouve alors bien le texte
  // réel du pre plutôt qu'une position vide dans `#ed-wrap`.
  //
  // Round 30 (retour utilisateur : sélection encore décalée sur un texte
  // long, "toujours décalé du même espace qu'auparavant" malgré le round
  // 29) — root-causé par une reproduction CDP (mousedown/mousemove/mouseup
  // réels + auto-scroll natif du navigateur pendant un glisser maintenu
  // près du bord, comparé à un calcul de référence indépendant) : ce
  // n'était PAS un problème d'auto-scroll/timing (round 29 avait bien
  // corrigé ce point-là) mais un cas que `caretRangeFromPoint` renvoie
  // TRÈS souvent — pas un cas rare — un point tombant sur une LIGNE VIDE
  // (fréquentes entre deux paragraphes, voir capture d'écran de
  // l'utilisateur) renvoie un `Range` dont `startContainer` est le `<span
  // class="hl-line">` lui-même (pas de nœud texte à l'intérieur, rien à
  // sélectionner) — l'ancien garde-fou `startContainer.nodeType !==
  // Node.TEXT_NODE` rejetait ce cas en renvoyant `null`, laissant tomber la
  // correction ENTIÈREMENT et retombant sur la résolution native buguée en
  // silence. Un glisser assez long pour déclencher l'auto-scroll traverse
  // presque toujours au moins une ligne vide (paragraphes séparés par des
  // lignes blanches), ce qui explique le côté systématique du décalage.
  // Traité maintenant comme un cas normal (pas une erreur) : la seule
  // position possible sur une ligne vide est son propre début.
  function correctedOffsetAt(clientX, clientY) {
    if (!document.caretRangeFromPoint) return null;
    const input = ta();
    const overlay = pre();
    input.style.pointerEvents = 'none';
    overlay.style.pointerEvents = 'auto';
    let range;
    try {
      range = document.caretRangeFromPoint(clientX, clientY);
    } finally {
      input.style.pointerEvents = '';
      overlay.style.pointerEvents = '';
    }
    if (!range || !overlay.contains(range.startContainer)) return null;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      return offsetForDomPosition(range.startContainer, range.startOffset);
    }
    const lineSpan = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer.closest('span.hl-line') : null;
    return lineSpan ? globalOffsetOfLineStart(lineSpan) : null;
  }

  // Peint la sélection comme un `Highlight` (CSS Custom Highlight API) sur
  // le texte du pre plutôt que de compter sur `::selection` du vrai
  // textarea — voir le commentaire de `#ed-input::selection` dans
  // style.css pour le pourquoi (alignement + contraste du texte
  // sélectionné). Sur un navigateur sans l'API, ne fait rien : le repli CSS
  // (fond de sélection natif translucide) prend le relais tout seul.
  //
  // `overrideStart`/`overrideEnd` (round 31) : par défaut, lit la vraie
  // sélection native (`ta().selectionStart/End`) — mais pendant un glisser
  // (voir le listener 'mousemove'), le natif reste temporairement décalé
  // jusqu'au `mouseup` (round 20bis n'a jamais eu vocation à corriger la
  // sélection native ELLE-MÊME, seulement ce qui est affiché) ; passer un
  // intervalle explicite permet de peindre un APERÇU corrigé sans toucher
  // à `ta().selectionStart/End`, laissée à son propre suivi natif jusqu'à
  // ce que le `mouseup` la remplace pour de bon.
  function updateSelectionHighlight(overrideStart, overrideEnd) {
    if (!window.CSS || !CSS.highlights) return;
    const input = ta();
    const start = overrideStart !== undefined ? overrideStart : input.selectionStart;
    const end = overrideEnd !== undefined ? overrideEnd : input.selectionEnd;
    if (start === end) { CSS.highlights.delete('ed-selection'); return; }
    const from = domPositionForOffset(start);
    const to = domPositionForOffset(end);
    if (!from || !to) { CSS.highlights.delete('ed-selection'); return; }
    const range = new Range();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    // `window.Highlight` explicitement : le module de coloration syntaxique
    // de ce fichier déclare déjà un `const Highlight` de plus haut niveau
    // (voir highlight.js) qui masque, dans ce scope global partagé (pas de
    // modules ES — voir build.py), le constructeur natif `Highlight` de la
    // CSS Custom Highlight API — `new Highlight(...)` résoudrait sur l'objet
    // module (pas une classe) et lèverait "Highlight is not a constructor".
    CSS.highlights.set('ed-selection', new window.Highlight(range));
  }

  // Faux caret peint sur l'overlay, à la place du vrai caret natif du
  // textarea (`caret-color`, voir style.css) — même cause racine que le
  // décalage de sélection déjà corrigé au round 13 : le vrai textarea ne
  // peut avoir qu'une seule taille de police uniforme, donc son caret
  // natif se positionne selon des métriques de ligne qui divergent de
  // l'overlay dès qu'un titre plus haut dans le texte (agrandi via
  // `.hl-h1`..`.hl-h4`) précède la ligne courante. Mesuré ici directement
  // sur le texte RÉEL du pre (même `Range`/`domPositionForOffset` que la
  // sélection ci-dessus), donc toujours aligné avec ce qui est
  // visuellement affiché, quel que soit le nombre de titres traversés.
  // Seulement quand il n'y a PAS de sélection active (start === end) — une
  // sélection non vide est déjà rendue par `updateSelectionHighlight`.
  let _lastCaretOffset = null; // évite de forcer un reflow (redémarrage du clignotement) quand seul le défilement a changé, pas la position — voir plus bas

  // Aperçu flottant (réglage editorImagePreview) : la ligne du curseur est un lien d'image.
  // Le textarea n'a qu'une hauteur de ligne par ligne de texte : l'image flotte sous la ligne.
  let _hintToken = 0, _hintUrl = null, _hintPath = null;
  function hideImageHint() {
    _hintToken++;
    el('ed-image-hint').hidden = true;
    _hintPath = null;
  }
  async function updateImageHint(offset, bottom) {
    const box = el('ed-image-hint');
    if (!State.settings.editorImagePreview || !_repo || !_file || _previewMode) { hideImageHint(); return; }
    const value = ta().value;
    const start = value.lastIndexOf('\n', offset - 1) + 1;
    let end = value.indexOf('\n', offset);
    if (end < 0) end = value.length;
    const ref = Attachments.imageRefs(value.slice(start, end))[0];
    const path = ref && Attachments.resolve(Attachments.folderOf(_file.path), ref.path);
    if (!path) { hideImageHint(); return; }
    box.style.top = (bottom + 4) + 'px';
    if (path === _hintPath && !box.hidden) return;
    const token = ++_hintToken;
    const file = await Images.fileAt(_repo.dirHandle, path).catch(() => null);
    if (token !== _hintToken) return;
    if (!file) { box.hidden = true; _hintPath = null; return; }
    if (_hintUrl) URL.revokeObjectURL(_hintUrl);
    _hintUrl = URL.createObjectURL(file);
    box.firstElementChild.src = _hintUrl;
    box.onmousedown = e => { e.preventDefault(); Images.zoomView(file, file.name); };
    _hintPath = path;
    box.hidden = false;
  }

  function updateCaretIndicator() {
    updateTocCurrent();
    const indicator = el('ed-caret');
    const input = ta();
    if (document.activeElement !== input || input.selectionStart !== input.selectionEnd) {
      indicator.hidden = true;
      _lastCaretOffset = null;
      if (input.selectionStart !== input.selectionEnd) hideImageHint();
      return;
    }
    const offset = input.selectionStart;
    let rect = null;
    if (input.value.length === 0) {
      // Note vide : aucune ligne à mesurer dans le pre — repli sur le
      // coin haut-gauche de la zone de texte (aucun titre au-dessus pour
      // décaler quoi que ce soit dans ce cas précis).
      const wrapRect = el('ed-wrap').getBoundingClientRect();
      const style = getComputedStyle(input);
      rect = {
        left: wrapRect.left + parseFloat(style.paddingLeft || '0'),
        top: wrapRect.top + parseFloat(style.paddingTop || '0'),
        height: parseFloat(style.lineHeight) || input.clientHeight
      };
    } else {
      // `lineRangeForOffset` (pas domPositionForOffset+Range directement) :
      // localise d'abord la LIGNE puis, si elle est vide (ou curseur en
      // tout début de ligne), utilise la géométrie du `<span
      // class="hl-line">` lui-même plutôt qu'une position ambiguë sur le
      // '\n' séparateur — sinon le caret disparaissait sur une ligne vide.
      const range = lineRangeForOffset(offset);
      if (range) rect = range.getClientRects()[0] || range.getBoundingClientRect();
    }
    if (!rect || (!rect.width && !rect.height)) {
      indicator.hidden = true;
      _lastCaretOffset = null;
      return;
    }
    const wrapRect = el('ed-wrap').getBoundingClientRect();
    updateImageHint(offset, rect.top + rect.height - wrapRect.top);
    indicator.hidden = false;
    indicator.style.left = (rect.left - wrapRect.left) + 'px';
    indicator.style.top = (rect.top - wrapRect.top) + 'px';
    indicator.style.height = rect.height + 'px';
    // Redémarre le cycle de clignotement (reste plein pendant qu'on tape/
    // déplace le curseur, comme un vrai caret natif) SEULEMENT quand la
    // position a réellement changé — cette fonction est aussi appelée à
    // chaque évènement 'scroll' (`syncScroll`), potentiellement très
    // fréquent pendant un défilement ; le forçage de reflow
    // (`void indicator.offsetHeight`) nécessaire pour relancer l'animation
    // n'a de sens que sur un vrai déplacement, pas à chaque pixel défilé —
    // sinon coût perceptible ("tout est moins réactif", retour utilisateur
    // round 20bis) pour un simple repositionnement visuel.
    if (offset !== _lastCaretOffset) {
      indicator.style.animation = 'none';
      void indicator.offsetHeight;
      indicator.style.animation = '';
      _lastCaretOffset = offset;
    }
  }

  // Compensates for the textarea's scrollbar width so both elements wrap
  // text at the same width — ported from writhdeck-web's syncGutter().
  // Sets an INLINE `paddingRight` on `pre()`, which then permanently beats
  // the CSS custom-property-driven `padding: var(--ed-margin-y)
  // var(--ed-margin-x)` shorthand rule (inline style always wins over any
  // stylesheet rule, regardless of what the rule references) — so this
  // must be re-run any time `--ed-margin-x` changes, not just on input/
  // resize, or the inline value goes stale (round 34: toggling
  // distraction-free mode changed the CSS var but nothing re-ran this,
  // leaving `pre()`'s right margin stuck at the pre-toggle value + gutter
  // — see `syncOverlayMetrics()` below, the single call site now
  // responsible for re-running this after every margin-affecting change).
  function syncGutter() {
    const input = ta();
    const hl = pre();
    const gutter = input.offsetWidth - input.clientWidth;
    const baseRight = parseFloat(getComputedStyle(input).paddingRight) || 0;
    hl.style.paddingRight = (baseRight + gutter) + 'px';
  }

  // Compense le déficit de hauteur entre le vrai `<textarea>` (métriques de
  // police UNIFORMES, ne peut pas avoir de ligne plus haute qu'une autre) et
  // l'overlay `#ed-highlight` (lignes de titre agrandies quand
  // `headingSizesEnabled`) — round 34, retour utilisateur : "les marges
  // verticales sont ignorées... si on scrolle cela ne 'sort' pas avant
  // d'atteindre le haut". Sans compensation, `ta().scrollHeight` (calculé
  // par le navigateur à partir des métriques uniformes du textarea) peut
  // être RÉELLEMENT plus petit que `pre().scrollHeight` (qui, lui, reflète
  // les titres agrandis) — or c'est `ta().scrollTop`/`scrollHeight` qui
  // pilote tout le défilement (`pre()` ne fait que suivre via
  // `syncScroll()`), donc la fin du document (et la marge basse qui
  // devrait apparaître en dessous) devient purement et simplement
  // inatteignable en défilant, pas seulement visuellement décalée. Vérifié
  // par mesure directe (headless + CDP) : sur une note de test à 40 titres,
  // le déficit mesurait 128px, et la dernière ligne restait à moitié hors
  // champ même en défilant au maximum.
  // Le correctif tire parti d'un comportement DÉJÀ correct et vérifié
  // empiriquement : `padding-bottom` sur un `<textarea>` scrollable EST
  // bien inclus dans son `scrollHeight` par ce Chromium (testé sur une note
  // sans titre : le vide sous la dernière ligne au défilement max
  // correspondait exactement à `--ed-margin-y`, aucun bug générique de
  // troncature de padding-bottom ici) — on ajoute donc simplement le
  // déficit manquant comme padding-bottom SUPPLÉMENTAIRE sur `ta()`
  // (invisible de toute façon, `color: transparent`), pour que son
  // `scrollHeight` rattrape celui, réel, de `pre()`. Réinitialise le style
  // inline avant de mesurer `baseBottom` — sinon le déficit d'un appel
  // précédent serait inclus dans la mesure et s'accumulerait à chaque appel
  // au lieu de rester stable.
  // Limite assumée, non traitée ici : ceci corrige la PLAGE totale de
  // défilement atteignable (et donc la marge basse) mais pas la dérive
  // progressive de position VISUELLE à mi-document quand plusieurs titres
  // se sont déjà accumulés avant le point courant (le texte affiché à une
  // position de défilement donnée peut être légèrement "en retard" par
  // rapport à ce à quoi on s'attendrait) — limite déjà documentée comme
  // inhérente à l'architecture (textarea à métriques uniformes + overlay à
  // tailles variables), avec `headingSizesEnabled` comme échappatoire
  // existante pour l'éliminer entièrement à la source si besoin.
  function syncVerticalCompensation() {
    const input = ta();
    const hl = pre();
    input.style.paddingBottom = '';
    const baseBottom = parseFloat(getComputedStyle(input).paddingBottom) || 0;
    const deficit = Math.max(0, hl.scrollHeight - input.scrollHeight);
    input.style.paddingBottom = (baseBottom + deficit) + 'px';
  }

  // Point d'entrée unique pour tout ce qui doit être recalculé après un
  // changement de contenu OU de typographie (police/taille/marges/mode sans
  // distraction) — appelé depuis `rehighlight()` (à chaque frappe) et
  // depuis `applyEditorTypography()` (app.js, à chaque changement de
  // réglage affectant les marges). Un seul point d'appel exporté plutôt que
  // deux fonctions séparées à synchroniser manuellement à chaque site
  // d'appel (piège déjà rencontré une fois ce round : le listener de
  // redimensionnement n'appelait que `syncGutter()`, jamais la compensation
  // verticale).
  function syncOverlayMetrics() {
    syncGutter();
    syncVerticalCompensation();
  }

  function syncScroll() {
    pre().scrollTop = ta().scrollTop;
    pre().scrollLeft = ta().scrollLeft;
    updateCaretIndicator();
  }

  function onInput() {
    rehighlight();
    markDirty();
    scheduleAutosave();
  }

  // Continuation automatique du marqueur de liste à l'Entrée (round 32
  // Android) — `inputType === 'insertLineBreak'` est l'équivalent web du
  // `TextWatcher.onTextChanged`'s `before == 0 && count == 1` : ne se
  // déclenche que pour une frappe Entrée ISOLÉE dans le textarea, jamais un
  // collage multi-lignes (`insertFromPaste`) ni une insertion programmatique
  // (`insertText`, dont celle-ci elle-même via `applyFormattingResult` juste
  // en dessous — la réentrance qui en résulte retombe sur ce même chemin
  // `onInput`, mais `inputType` n'est alors plus 'insertLineBreak', donc pas
  // de boucle).
  function onEditorInput(e) {
    onInput();
    if (e && e.inputType === 'insertLineBreak') handleListContinuation();
  }

  function handleListContinuation() {
    const input = ta();
    const result = EditorFormatting.continueListOnNewline(input.value, input.selectionStart);
    if (result) applyFormattingResult(result);
  }

  // Directly assigning `input.value` (as this used to do) clears the
  // browser's native undo history for the textarea — reported bug: Ctrl+Z
  // stopped working after using "Insérer un ID"/"Insérer un lien", because
  // that reset the undo stack on every insertion. `execCommand('insertText')`
  // instead makes the browser treat the insertion like real typing (proper
  // `beforeinput`/`input` events, integrated into undo/redo) — refocusing
  // the textarea first is required (the button that was clicked stole
  // focus), but that alone doesn't touch `selectionStart`/`selectionEnd`,
  // so the insertion still lands at the right spot.
  function insertAtCursor(text) {
    const input = ta();
    input.focus();
    const usedNativeInsert = !!(document.execCommand && document.execCommand('insertText', false, text));
    if (!usedNativeInsert) {
      // Fallback for a browser without execCommand('insertText') support —
      // functionally correct, just loses undo history for this one edit.
      const start = input.selectionStart;
      const end = input.selectionEnd;
      const value = input.value;
      input.value = value.slice(0, start) + text + value.slice(end);
      const caret = start + text.length;
      input.setSelectionRange(caret, caret);
      onInput(); // the execCommand path already triggers our 'input' listener natively
    }
  }

  // Même technique que insertAtCursor (undo-safe) mais remplace tout le
  // contenu — utilisée par la restauration de sauvegarde : sélectionne tout
  // puis "tape" le nouveau texte par-dessus.
  function replaceAllContent(text) {
    const input = ta();
    input.focus();
    input.setSelectionRange(0, input.value.length);
    const used = !!(document.execCommand && document.execCommand('insertText', false, text));
    if (!used) {
      input.value = text;
      onInput();
    }
  }

  function insertId() {
    insertAtCursor(ZettelkastenLinks.generateId(new Date(), State.settings.idGenerationFormat));
  }

  async function save() {
    cancelAutosave(); // toute sauvegarde (manuelle ou auto) invalide un debounce déjà en vol
    if (!_file || !_dirty) return;
    const outcome = await checkExternalChange();
    if (outcome === 'cancel' || outcome === 'reloaded') return; // 'reloaded' : plus rien de local à enregistrer

    const content = ta().value;
    const diskContent = await toDiskContent(content);
    try {
      const writable = await _file.fileHandle.createWritable();
      await writable.write(diskContent);
      await writable.close();
    } catch (e) {
      alert(I18n.t('editor.saveFailed', { error: e.message }));
      return;
    }
    _dirty = false;
    updateTitle();
    try {
      _baselineMtime = (await FSA.statFile(_file.fileHandle, true)).lastModified;
    } catch (e) {
      // best-effort — une divergence ici ne fait qu'un futur faux-positif
    }
    if (_repo) {
      try {
        // Indexe le contenu réellement écrit sur le disque (`diskContent`, pas le texte en
        // clair) — cohérent avec l'indexation passive d'un dépôt entier (`Index.
        // indexRepository`), qui ne voit jamais que les octets bruts du fichier et n'a de
        // toute façon aucun mot de passe pour les déchiffrer. Sans effet sur le titre/zkId
        // détectés (toujours dans les 1-2 premières lignes, restées en clair).
        await Index.indexNote(_repo.id, _file, diskContent);
        const reindexed = Index.findByPath(_repo.id, _file.path);
        _zkId = reindexed ? reindexed.zkId : _zkId;
        updateBacklinksBadge();
      } catch (e) {
        console.error('Échec de la réindexation après enregistrement', e);
      }
    }
  }

  // --- Détection de modification externe --------------------------------------
  // Porté d'Android (`EditorState.Loaded.baselineMtime` /
  // `EditorViewModel.checkForExternalChanges`, round 5) : avant, aucune
  // sauvegarde ne vérifiait si le fichier avait changé sur le disque depuis
  // l'ouverture — un autre outil/processus pouvait voir son travail écrasé
  // silencieusement. Sans modification locale non enregistrée, un
  // changement externe est rechargé silencieusement (rien à perdre) ; avec
  // des modifications en cours, un dialogue à trois choix laisse la main à
  // l'utilisateur (Écraser / Recharger / Annuler).

  async function reloadFromDisk(file) {
    const rawContent = await file.text();
    // Même résolution qu'à l'ouverture (`resolveDisplayContent`) : réutilise le mot de
    // passe déjà connu s'il fonctionne encore, sinon (re)demande — annuler affiche le
    // texte brut tel quel, comme à l'ouverture.
    const content = await resolveDisplayContent(rawContent);
    ta().value = content;
    _baselineMtime = file.lastModified;
    _dirty = false;
    updateTitle();
    updateEditorMenuVisibility();
    rehighlight();
    if (_repo) {
      try {
        await Index.indexNote(_repo.id, _file, rawContent);
        updateBacklinksBadge();
      } catch (e) {
        console.error('Échec de la réindexation après rechargement externe', e);
      }
    }
  }

  // Retourne 'unchanged' | 'reloaded' | 'overwrite' | 'cancel'.
  async function checkExternalChange() {
    if (!_file) return 'unchanged';
    let file;
    try {
      // stat d'abord : sur WebDAV, évite de retélécharger la note à chaque retour de focus
      if ((await FSA.statFile(_file.fileHandle, true)).lastModified === _baselineMtime) return 'unchanged';
      file = await _file.fileHandle.getFile();
    } catch (e) {
      return 'unchanged'; // ne bloque jamais sur un échec de lecture du mtime
    }
    if (file.lastModified === _baselineMtime) return 'unchanged';

    if (!_dirty) {
      await reloadFromDisk(file);
      return 'reloaded';
    }
    const choice = await confirmExternalConflict();
    if (choice === 'reload') {
      await reloadFromDisk(file);
      return 'reloaded';
    }
    if (choice === 'overwrite') return 'overwrite';
    return 'cancel';
  }

  let _externalConflictResolve = null;
  function confirmExternalConflict() {
    el('external-conflict-msg').textContent = I18n.t('editor.conflictMsg', { name: _file.name });
    el('external-conflict-dlg').showModal();
    return new Promise(resolve => { _externalConflictResolve = resolve; });
  }

  // Vérifie au retour sur l'onglet/la fenêtre (équivalent de
  // `LifecycleEventEffect(ON_RESUME)` côté Android) — protégé par
  // `_checkingExternal` contre un double déclenchement (focus + save
  // pourraient sinon se chevaucher).
  async function checkExternalChangeOnResume() {
    if (_checkingExternal || !_file || el('editor-screen').hidden) return;
    _checkingExternal = true;
    try {
      await checkExternalChange();
    } finally {
      _checkingExternal = false;
    }
  }

  // Yes/No/Cancel confirmation (Yes = save & close, No = discard & close,
  // Cancel = stay open) via the #close-confirm-dlg <dialog> — a native
  // confirm() only offers two buttons, which would force "Cancel" to mean
  // "discard", with no way to abort closing altogether (same reasoning as
  // writhdeck-web's confirmSaveBeforeClose, ported here in simplified form).
  let _closeConfirmResolve = null;
  function confirmSaveBeforeClose(name) {
    el('close-confirm-msg').textContent = I18n.t('editor.saveConfirmMsg', { name });
    el('close-confirm-dlg').showModal();
    return new Promise(resolve => { _closeConfirmResolve = resolve; });
  }

  // Vrai si on peut effectivement quitter la note (enregistrée si besoin, ou
  // abandon explicite) — faux si l'utilisateur annule. Généralisé à TOUTE
  // sortie de la note (fermeture, suivre un lien/backlink), pas seulement au
  // bouton retour : Android avait initialement ce garde-fou seulement sur le
  // retour, et perdait silencieusement les modifications en suivant un lien
  // (round 19) — corrigé dès le départ ici plutôt que redécouvert plus tard.
  async function requestLeave() {
    if (_dirty) {
      const choice = await confirmSaveBeforeClose(_file.name);
      if (choice === 'cancel') return false;
      if (choice === 'yes') await save();
    }
    return true;
  }

  async function requestClose() {
    if (!(await requestLeave())) return false;
    await close();
    return true;
  }

  // Ouvre une autre note en remplaçant celle affichée, avec le garde-fou
  // "enregistrer avant de quitter" — depuis l'éditeur lui-même (backlink,
  // ZkLink cliqué en aperçu) mais aussi, depuis le round 19 (liste de
  // fichiers épinglée), depuis le navigateur : cliquer une autre note ou en
  // créer une nouvelle pendant qu'une note dirty est déjà ouverte dans le
  // panneau doit demander confirmation, pas écraser silencieusement — un
  // cas qui ne pouvait pas se produire avant ce panneau (les deux écrans
  // étaient mutuellement exclusifs, jamais cliquables en même temps).
  async function openOther(file, options) {
    if (!(await requestLeave())) return;
    await open(file, options); // open() sauvegarde lui-même la position du curseur de la note quittée
  }

  async function close() {
    if (!_file) return; // rien d'ouvert — no-op sûr (ex. Editor.requestClose() appelé sans note active)
    cancelAutosave();
    await saveCursorPosition();
    Tabs.noteClosed();
    _repo = null;
    _file = null;
    _zkId = null;
    _dirty = false;
    _previewMode = false;
    _baselineMtime = null;
    _isEncrypted = false;
    _cryptoPassword = null;
    if (window.CSS && CSS.highlights) CSS.highlights.delete('ed-selection');
    hideTocSidebar();
    _distractionFree = false;
    applyDistractionFree();
    // Liste de fichiers épinglée (round 19) : le panneau reste étroit et
    // `editor-screen` reste visible — seul son CONTENU bascule vers
    // l'état vide, contrairement au mode normal qui referme l'écran entier
    // (demande explicite : fermer une note ne doit pas réagrandir le
    // navigateur tant qu'on ne quitte pas le dépôt).
    if (document.body.classList.contains('sticky-workspace-active')) {
      el('editor-note-view').hidden = true;
      el('editor-empty-state').hidden = false;
      // Round 32 : si la liste était masquée par l'utilisateur (le "x"),
      // la réafficher maintenant — plus aucune note n'est ouverte, la
      // laisser masquée coincerait l'utilisateur sans aucun moyen d'en
      // choisir une autre.
      _fileListSidebarHiddenByUser = false;
      el('browser-screen').hidden = false;
      Browser.render(); // efface le surlignage de la note qui vient de fermer
    } else {
      el('editor-screen').hidden = true;
      el('browser-screen').hidden = false;
    }
    Browser.rescan();
  }

  // Recalcule et réécrit l'aperçu depuis le texte courant du textarea —
  // factorisé pour être rappelé après une bascule de case à cocher
  // (`toggleChecklistItem`) sans repasser par `togglePreview` (qui bascule
  // aussi le mode édition/aperçu, non souhaité ici).
  function renderPreview() {
    const markdown = isMarkdown();
    const ast = Txt2TagsParser.parse(ta().value, { keepBlankLines: true, markdown });
    const resolveZkLink = _repo ? (zkId => Index.findByZkId(_repo.id, zkId)) : undefined;
    const checklistIndices = Txt2TagsChecklist.assignIndices(ast);
    const linkTitle = _repo && State.settings.previewLinkTitles ? zkId => {
      const entry = Index.findByZkId(_repo.id, zkId);
      return entry ? Txt2TagsSummary.levelOneTitle(entry.content, markdown) : null;
    } : undefined;
    el('ed-preview').innerHTML = Txt2TagsRender.renderAstToHtml(ast, { resolveZkLink, linkTitle, checklistIndices });
    if (_repo) {
      Images.hydrate(el('ed-preview'), _repo.dirHandle, Attachments.folderOf(_file.path))
        .catch(e => console.error('Échec de l\'affichage des images', e));
    }
  }

  function togglePreview() {
    _previewMode = !_previewMode;
    if (_previewMode) {
      if (!el('ed-search-bar').hidden) searchClose(); // opère sur #ed-input, caché en aperçu
      renderPreview();
      el('ed-wrap').hidden = true;
      el('ed-preview').hidden = false;
      el('editor-preview-btn').innerHTML = Icons.eyeOff();
      el('editor-preview-btn').title = I18n.t('editor.editTooltip');
    } else {
      el('ed-wrap').hidden = false;
      el('ed-preview').hidden = true;
      el('editor-preview-btn').innerHTML = Icons.eye();
      el('editor-preview-btn').title = I18n.t('editor.previewTooltip');
      rehighlight();
    }
    updateEditorMenuVisibility();
    updateTocCurrent();
  }

  // Mode sans distraction (round 24, demande explicite) — masque uniquement
  // #ed-header (le bandeau : titre, TOC, backlinks, aperçu, enregistrer,
  // menu ⋮), laisse le reste (recherche en note, panneau TOC latéral)
  // inchangé — ce sont des outils explicitement invoqués par l'utilisateur,
  // pas du chrome permanent au sens de la demande. Une fois le bandeau
  // masqué, le bouton "⋮" qui héberge cette même action disparaît avec lui
  // — deux façons d'en sortir : le bouton flottant #ed-distraction-exit-btn
  // (toujours visible, discret) et Échap (voir le listener keydown global).
  function applyDistractionFree() {
    el('editor-note-view').classList.toggle('distraction-free', _distractionFree);
    el('ed-distraction-exit-btn').hidden = !_distractionFree;
    // Le bandeau est masqué : le minuteur de greffon passe en haut de la zone de texte.
    const timer = el('editor-timer');
    if (_distractionFree) el('ed-main').appendChild(timer);
    else el('ed-header').insertBefore(timer, el('ed-actions'));
    timer.classList.toggle('floating', _distractionFree);
    // Recalcule --ed-margin-x/y : `applyEditorTypography()` (app.js) lit
    // `_distractionFree` via `isDistractionFree()` pour appliquer (ou
    // retirer) le facteur de grossissement round 25 — point d'entrée
    // unique, pas de logique de marge dupliquée ici.
    applyEditorTypography();
  }

  function isDistractionFree() {
    return _distractionFree;
  }

  function toggleDistractionFree() {
    _distractionFree = !_distractionFree;
    applyDistractionFree();
  }

  // Clic sur un ZkLink résolu (<a data-zk-path>) dans l'aperçu — délégation
  // d'événement sur #ed-preview, posée une seule fois à l'init (le contenu
  // de #ed-preview est réécrit à chaque bascule aperçu/édition).
  function onPreviewClick(e) {
    const image = e.target.closest('img.t2t-image');
    if (image) {
      fetch(image.src).then(r => r.blob()).then(blob => Images.zoomView(blob, Attachments.decode(image.alt).split('/').pop()));
      return;
    }
    const link = e.target.closest('.zk-link[data-zk-path]');
    if (!link || !_repo) return;
    e.preventDefault();
    const entry = Index.findByPath(_repo.id, link.dataset.zkPath);
    if (!entry) return;
    openOther({ path: entry.path, name: entry.name, fileHandle: entry.fileHandle, lastModified: entry.lastModified }, { tabMode: 'replace' });
  }

  // Lien maintenu (~500 ms) dans l'aperçu : propose onglet courant / nouvel onglet.
  let _holdTimer = null;
  let _holdFired = false;
  let _holdEntry = null;
  function onPreviewMouseDown(e) {
    _holdFired = false;
    if (e.button !== 0 || !State.settings.tabsEnabled) return;
    const link = e.target.closest('.zk-link[data-zk-path]');
    if (!link || !_repo) return;
    const entry = Index.findByPath(_repo.id, link.dataset.zkPath);
    if (!entry) return;
    _holdFired = false;
    clearTimeout(_holdTimer);
    _holdTimer = setTimeout(() => {
      _holdFired = true;
      _holdEntry = { path: entry.path, name: entry.name, fileHandle: entry.fileHandle, lastModified: entry.lastModified };
      el('link-open-dlg').showModal();
    }, 500);
  }
  function cancelPreviewHold() { clearTimeout(_holdTimer); }
  function chooseLinkOpen(newTab) {
    el('link-open-dlg').close();
    const file = _holdEntry;
    _holdEntry = null;
    if (file) openOther(file, { tabMode: newTab ? 'activate' : 'replace' });
  }

  // Bascule d'une case à cocher tapée dans l'aperçu (round 32 Android) —
  // traitée comme une frappe normale (`replaceAllContent`, undo-safe) : le
  // texte SOURCE est la vérité, le glyphe visuel natif de <input
  // type="checkbox"> est de toute façon écrasé par le prochain
  // `renderPreview()` juste après. `change` (pas `click`) : fire une seule
  // fois par bascule utilisateur, après la mise à jour de `checked`.
  function onPreviewChange(e) {
    const cb = e.target.closest('input.t2t-checkbox[data-checkbox-index]');
    if (!cb) return;
    const idx = parseInt(cb.dataset.checkboxIndex, 10);
    if (Number.isNaN(idx)) return;
    const newContent = Txt2TagsChecklist.toggle(ta().value, idx);
    if (newContent === null) return;
    replaceAllContent(newContent);
    renderPreview();
  }

  // --- Menu contextuel (clic droit) de formatage --------------------------
  // Porté d'Android (EditorScreen.kt : ActionMode.Callback du long appui +
  // EditorFormatting.kt) — même liste, même ordre : "Suivre le lien" en
  // tête SEULEMENT si le curseur/la sélection chevauche un lien
  // [[cible|zkId]] (round 19 Android, "en haut" - demande explicite),
  // Titre 1/2/3, Gras, Italique, Souligné, Barré, Commentaire, Date.
  // Remplace le menu contextuel natif du navigateur (`preventDefault` sur
  // `contextmenu`) — clic droit seulement, pas d'équivalent tactile testé
  // ici (souris uniquement, comme le reste de cette version web).

  let _ctxLink = null; // lien [[cible|zkId]] sous le curseur/la sélection à l'ouverture du menu, s'il y en a un

  // --- Images ------------------------------------------------------------------

  const noteStem = () => _file.name.replace(/\.[^.]*$/, '');

  async function insertImage() {
    if (!_repo || !_file || _previewMode) return;
    const source = await Images.pickFile();
    if (!source || !Attachments.isImageName(source.name)) return;
    try {
      let blob = source;
      let ext = Attachments.extensionOf(source.name).replace('jpeg', 'jpg');
      const maxKb = State.settings.imageMaxKb;
      if (maxKb > 0 && source.size > maxKb * 1024) {
        const dims = ext === 'gif' ? null : await Images.dimensions(source);
        const choice = await Images.askTooBig(Math.round(source.size / 1024), maxKb, ext !== 'gif', dims);
        if (!choice) return;
        if (choice !== 'keep') {
          blob = await Images.shrink(source, ext === 'png', choice.maxKb * 1024, choice.maxSide);
          if (!blob) throw new Error('resize');
          if (ext !== 'png') ext = 'jpg';
        }
      }
      const idBase = State.settings.imageNaming === 'id' ? _zkId || noteStem() : null;
      const path = await Images.importImage(_repo.dirHandle, Attachments.folderOf(_file.path), blob,
        source.name.replace(/\.[^.]*$/, ''), ext, idBase);
      insertAtCursor(Attachments.syntax(path, isMarkdown()));
      Browser.rescan();
    } catch (e) {
      console.error('Échec de l\'insertion de l\'image', e);
      alert(I18n.t('image.insertFailed'));
    }
  }

  // Images citées dans la note et présentes sur le disque : Map chemin dépôt -> dossier listé.
  async function existingImages(paths) {
    const folders = new Map();
    const present = [];
    for (const path of new Set(paths)) {
      if (!path) continue;
      const folder = Attachments.folderOf(path);
      if (!folders.has(folder)) folders.set(folder, await Images.folderFiles(_repo.dirHandle, folder));
      if (folders.get(folder).has(Attachments.nameOf(path))) present.push(path);
    }
    return { present, folders };
  }

  // `shown` : chemins tels qu'écrits dans la note. `mode` nul : à choisir.
  async function renameImages(shown, mode, bulk) {
    if (!_repo || !_file) return;
    const noteFolder = Attachments.folderOf(_file.path);
    const { present, folders } = await existingImages(shown.map(p => Attachments.resolve(noteFolder, p)));
    if (!present.length) {
      alert(I18n.t('image.missing'));
      return;
    }
    const renames = await Images.askRename(present, mode, bulk, (subset, chosen, freeName, indexed) => {
      const base = chosen === 'note' ? noteStem() : chosen === 'id' ? _zkId || noteStem() : freeName;
      return Attachments.planRenames(subset, base, indexed, folder => folders.get(folder).keys());
    });
    if (!renames) return;
    const done = await Images.renameFiles(_repo.dirHandle, renames);
    if (done.size) {
      const input = ta();
      const text = Attachments.rewrite(input.value, noteFolder, done);
      if (text !== input.value) {
        const caret = Math.min(input.selectionStart, text.length);
        applyFormattingResult({ rangeStart: 0, rangeEnd: input.value.length, replacement: text, cursorStart: caret, cursorEnd: caret });
        await save();
      }
      await Images.repairLinks(_repo, done, _file.path);
      if (_previewMode) renderPreview();
      Browser.rescan();
    }
    alert(I18n.t('image.renamed', { count: done.size }));
  }

  let _ctxImage = null;

  function openContextMenu(x, y) {
    const input = ta();
    _ctxImage = Attachments.refAt(input.value, input.selectionStart, input.selectionEnd);
    el('ed-ctx-rename-image').hidden = !_ctxImage;
    _ctxLink = ZettelkastenLinks.linkAt(input.value, input.selectionStart, input.selectionEnd);
    el('ed-ctx-follow-link').hidden = !_ctxLink;
    el('ed-ctx-follow-link-tab').hidden = !_ctxLink || !State.settings.tabsEnabled;
    // "Évaluer" — visible seulement si la sélection courante n'est pas vide
    // (round 30 Android : évaluer une sélection vide n'a pas de sens,
    // contrairement aux autres actions de ce menu qui basculent la ligne ou
    // insèrent au curseur sans sélection).
    el('ed-ctx-eval').hidden = input.selectionStart === input.selectionEnd;

    const menu = el('ed-context-menu');
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.hidden = false;
    // Repositionné après un premier affichage non contraint (pour connaître
    // sa vraie taille) — évite de déborder hors de la fenêtre si le clic
    // droit a lieu près d'un bord.
    const rect = menu.getBoundingClientRect();
    const maxLeft = window.innerWidth - rect.width - 4;
    const maxTop = window.innerHeight - rect.height - 4;
    menu.style.left = Math.max(0, Math.min(x, maxLeft)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, maxTop)) + 'px';
  }

  function closeContextMenu() {
    el('ed-context-menu').hidden = true;
  }

  function runContextMenuAction(fn) {
    return () => { closeContextMenu(); fn(); };
  }

  // Remplace `text.slice(rangeStart, rangeEnd)` par `replacement` via
  // `execCommand` (préserve l'historique annuler/rétablir natif du textarea
  // — réassigner `.value` en entier l'efface, round 2 : "Ctrl+Z n'annulait
  // pas l'insertion d'un ID") puis place le curseur sur les positions
  // ABSOLUES déjà calculées par `EditorFormatting` (dans le texte final,
  // pas dans la sélection de remplacement).
  function applyFormattingResult(r) {
    const input = ta();
    input.focus();
    input.setSelectionRange(r.rangeStart, r.rangeEnd);
    const usedNativeInsert = !!(document.execCommand && document.execCommand('insertText', false, r.replacement));
    if (!usedNativeInsert) {
      const value = input.value;
      input.value = value.slice(0, r.rangeStart) + r.replacement + value.slice(r.rangeEnd);
      onInput(); // le chemin execCommand déclenche déjà notre écouteur 'input' nativement
    }
    input.setSelectionRange(r.cursorStart, r.cursorEnd);
  }

  function formatHeading(level) {
    const input = ta();
    applyFormattingResult(EditorFormatting.toggleHeading(input.value, input.selectionStart, input.selectionEnd, level, isMarkdown()));
  }

  function formatWrap(marker) {
    const input = ta();
    applyFormattingResult(EditorFormatting.wrapInline(input.value, input.selectionStart, input.selectionEnd, marker));
  }

  function formatItalic() {
    const input = ta();
    applyFormattingResult(EditorFormatting.toggleItalic(input.value, input.selectionStart, input.selectionEnd, isMarkdown()));
  }

  function formatComment() {
    const input = ta();
    applyFormattingResult(EditorFormatting.toggleComment(input.value, input.selectionStart, input.selectionEnd, isMarkdown()));
  }

  // "Liste"/"Case à cocher" (round 32 Android) — réutilisent tels quels
  // toggleLinePrefix (déjà utilisé pour "Commentaire"), aucune nouvelle
  // fonction de formatage nécessaire.
  function formatList() {
    const input = ta();
    applyFormattingResult(EditorFormatting.toggleLinePrefix(input.value, input.selectionStart, input.selectionEnd, '- '));
  }

  function formatChecklist() {
    const input = ta();
    applyFormattingResult(EditorFormatting.toggleLinePrefix(input.value, input.selectionStart, input.selectionEnd, '- [ ] '));
  }

  function formatIndentList() {
    const input = ta();
    applyFormattingResult(EditorFormatting.indentListLines(input.value, input.selectionStart, input.selectionEnd));
  }

  function formatDedentList() {
    const input = ta();
    applyFormattingResult(EditorFormatting.dedentListLines(input.value, input.selectionStart, input.selectionEnd));
  }

  function insertDate() {
    insertAtCursor(new Date().toISOString().slice(0, 10));
  }

  // "Évaluer" (round 30/31/33 Android) : remplace la sélection par
  // "<expression> <résultat>" (mise en forme différenciée par notation, voir
  // MathExprEval.formatResult) via execCommand('insertText', ...) — même
  // technique que les autres actions de ce menu (préserve l'historique
  // annuler/rétablir natif). Échec : alerte avec le message d'erreur, le
  // texte de l'éditeur reste inchangé (pas de modification silencieuse ou
  // partielle).
  function evalSelection() {
    const input = ta();
    const start = input.selectionStart, end = input.selectionEnd;
    if (start === end) return;
    const expression = input.value.slice(start, end);
    const result = MathExprEval.evaluate(expression);
    if (!result.ok) {
      alert(I18n.t('editor.ctxEvalFailed', { error: result.message }));
      return;
    }
    const replacement = MathExprEval.formatResult(expression, result);
    input.focus();
    input.setSelectionRange(start, end);
    const usedNativeInsert = !!(document.execCommand && document.execCommand('insertText', false, replacement));
    if (!usedNativeInsert) {
      const value = input.value;
      input.value = value.slice(0, start) + replacement + value.slice(end);
      onInput();
    }
    input.setSelectionRange(start + replacement.length, start + replacement.length);
  }

  // Même garde-fou "enregistrer avant de quitter" que le clic sur un ZkLink
  // résolu dans l'aperçu (`onPreviewClick`) — `openOther` s'en charge déjà.
  function followContextLink(newTab) {
    if (!_ctxLink || !_repo) return;
    const entry = Index.findByZkId(_repo.id, _ctxLink.zkId);
    if (!entry) {
      alert(I18n.t('editor.ctxLinkNotFound', { zkId: _ctxLink.zkId }));
      return;
    }
    openOther({ path: entry.path, name: entry.name, fileHandle: entry.fileHandle, lastModified: entry.lastModified },
      { tabMode: newTab ? 'activate' : 'replace' });
  }
  function followContextLinkNewTab() { followContextLink(true); }

  // --- Menu "⋮" (overflow) ----------------------------------------------------

  // Libellé/icône de l'entrée favori selon l'état courant de la note.
  function refreshFavoriteMenuItem() {
    if (!_repo || !_file) return;
    const fav = isFavorite(_repo.id, _file.path);
    el('editor-menu-favorite').innerHTML =
      `${Icons.star(18, fav)} ${I18n.t(fav ? 'browser.removeFavorite' : 'browser.addFavorite')}`;
  }

  // Pages du menu "⋮" : 'main', 'zk' ou 'maintenance'.
  function showMenuPage(page) {
    el('editor-menu-main').hidden = page !== 'main';
    el('editor-menu-zk-page').hidden = page !== 'zk';
    el('editor-menu-maintenance-page').hidden = page !== 'maintenance';
  }

  function openEditorMenu() {
    showMenuPage('main');
    refreshFavoriteMenuItem();
    updateEditorMenuVisibility();
    el('editor-menu').hidden = false;
  }

  function closeEditorMenu() {
    el('editor-menu').hidden = true;
  }

  function toggleEditorMenu() {
    el('editor-menu').hidden ? openEditorMenu() : closeEditorMenu();
  }

  // Insertion d'ID/lien/recherche masquées en mode aperçu (rien à éditer/
  // chercher dans le textarea, qui est caché) — même condition qu'Android
  // pour insert-id/insert-link (`if (!previewMode) { ... }` dans le
  // DropdownMenu) ; recherche alignée dessus par cohérence, pas d'équivalent
  // Android à porter (pas de recherche en note côté Android non plus).
  function updateEditorMenuVisibility() {
    el('editor-menu-zk').hidden = _previewMode;
    // Chiffrer/déchiffrer : mutuellement exclusifs, indépendants du mode aperçu (comme
    // Android — ces deux actions restent visibles en aperçu, contrairement à
    // insert-id/insert-link/goto-id/search qui n'ont rien à faire dans un textarea caché).
    el('editor-menu-encrypt').hidden = _isEncrypted;
    el('editor-menu-decrypt').hidden = !_isEncrypted;
  }

  function runMenuAction(fn) {
    return () => { closeEditorMenu(); fn(); };
  }

  // Localise l'ID Zettelkasten de la note DANS LE CORPS du texte (placer le
  // curseur + défiler dessus, même technique que `navigateToToc` —
  // `pixelTopForOffset`) — demande explicite : "et si l'id n'existe pas,
  // indique qu'il n'y en a pas". Même précédence que `detectZkId`/
  // `ZettelkastenLinks.extractId` partout ailleurs dans l'app : le nom de
  // fichier gagne outright, donc rien à localiser dans le texte dans ce cas.
  function goToId() {
    const idRegex = ZettelkastenLinks.compileIdRegex(State.settings.idPattern);
    if (idRegex.exec(_file.name)) {
      alert(I18n.t('editor.goToIdNotInBody'));
      return;
    }
    const occurrence = ZettelkastenLinks.findBodyIdOccurrence(ta().value, idRegex);
    if (!occurrence) {
      alert(I18n.t('editor.goToIdNone'));
      return;
    }
    const input = ta();
    input.focus();
    input.setSelectionRange(occurrence.start, occurrence.end);
    const top = pixelTopForOffset(occurrence.start);
    input.scrollTop = Math.max(0, top - input.clientHeight / 3);
    syncScroll();
  }

  // --- Insertion de lien Zettelkasten (sélecteur filtrable) -----------------

  function openLinkPicker() {
    if (!_repo) return;
    el('zklink-filter').value = '';
    renderLinkPicker('');
    el('zklink-picker-dlg').showModal();
    el('zklink-filter').focus();
  }

  // Élément de liste à deux lignes utilisé par le sélecteur de lien et le
  // panneau de backlinks : nom du fichier d'abord (identifiant stable et
  // toujours présent), puis le premier titre *détecté* dans la note s'il y
  // en a un — pas de repli sur le nom de fichier ou un paragraphe comme le
  // ferait `entry.title` (utilisé pour l'indexation/recherche, pas ici) :
  // demande explicite de l'utilisateur, pour ne jamais afficher deux fois
  // la même information.
  function renderNoteItem(entry) {
    const item = document.createElement('div');
    item.title = entry.zkId; // toujours utile en info-bulle, même sans l'afficher en clair

    const name = document.createElement('span');
    name.className = 'note-item-name';
    name.textContent = entry.name;
    item.appendChild(name);

    if (entry.heading) {
      const heading = document.createElement('span');
      heading.className = 'note-item-heading';
      heading.textContent = entry.heading;
      item.appendChild(heading);
    }
    return item;
  }

  function renderLinkPicker(query) {
    const q = query.trim().toLowerCase();
    const list = el('zklink-list');
    list.innerHTML = '';
    const candidates = Index.entries(_repo.id)
      .filter(e => e.zkId && (e.path !== (_file && _file.path)))
      .filter(e => !q || e.name.toLowerCase().includes(q) || e.title.toLowerCase().includes(q) || e.zkId.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of candidates) {
      const item = renderNoteItem(entry);
      item.className = 'zklink-item';
      item.addEventListener('click', () => {
        const target = ZettelkastenLinks.linkTarget(entry.name, _repo.includeExtensionInLinks, noteExtensionsList());
        insertAtCursor(ZettelkastenLinks.formatLink(target, entry.zkId));
        el('zklink-picker-dlg').close();
      });
      list.appendChild(item);
    }
    el('zklink-empty-hint').hidden = candidates.length > 0;
  }

  // --- Insertion d'un tag ----------------------------------------------------
  function openTagPicker() {
    if (!_repo) return;
    el('tag-picker-filter').value = '';
    renderTagPicker('');
    el('tag-picker-dlg').showModal();
    el('tag-picker-filter').focus();
  }

  function renderTagPicker(query) {
    const fold = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const counts = new Map();
    for (const entry of Index.entries(_repo.id)) {
      for (const tag of entry.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
    const wanted = fold(query.trim().replace(/^#+/, ''));
    const rows = [...counts]
      .filter(([tag]) => fold(tag).includes(wanted))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag, count]) => ({ tag, label: `#${tag} (${count})` }));
    const typed = EditorFormatting.cleanTagName(query);
    if (typed && !counts.has(typed)) rows.unshift({ tag: typed, label: I18n.t('editor.tagAdd', { tag: typed }) });

    const list = el('tag-picker-list');
    list.innerHTML = '';
    for (const { tag, label } of rows) {
      const item = document.createElement('div');
      item.className = 'tag-browser-item';
      item.textContent = label;
      item.addEventListener('click', () => {
        el('tag-picker-dlg').close();
        const input = ta();
        insertAtCursor(EditorFormatting.tagInsertion(input.value, input.selectionStart, input.selectionEnd, tag));
      });
      list.appendChild(item);
    }
    el('tag-picker-empty-hint').hidden = rows.length > 0;
  }

  // --- Graphe local des liens -------------------------------------------------

  function openGraph() {
    if (!_repo || !_file) return;
    GraphView.open({
      repo: _repo,
      centerPath: _file.path,
      onOpenNote: path => {
        const entry = Index.findByPath(_repo.id, path);
        if (entry) openOther({ path: entry.path, name: entry.name, fileHandle: entry.fileHandle, lastModified: entry.lastModified }, { tabMode: 'replace' });
      },
    });
  }

  // --- Panneau de backlinks --------------------------------------------------

  function openBacklinks() {
    if (!_repo || !_zkId) return;
    const list = el('backlinks-list');
    list.innerHTML = '';
    const backlinks = Index.backlinksFor(_repo.id, _zkId, _file.path)
      .sort((a, b) => a.name.localeCompare(b.name));

    el('backlinks-empty-hint').hidden = backlinks.length > 0;
    for (const entry of backlinks) {
      const item = renderNoteItem(entry);
      item.className = 'backlinks-item';
      item.addEventListener('click', () => {
        el('backlinks-dlg').close();
        openOther({ path: entry.path, name: entry.name, fileHandle: entry.fileHandle, lastModified: entry.lastModified }, { tabMode: 'replace' });
      });
      list.appendChild(item);
    }
    el('backlinks-dlg').showModal();
  }

  // --- Table des matières ----------------------------------------------------
  // Deux présentations possibles (réglage `State.settings.tocSidebarMode`,
  // round 11, sur le modèle de writhdeck-web's `toc.js`) : la fenêtre modale
  // `<dialog>` historique, ou un panneau latéral fixe qui rétrécit
  // réellement la colonne de l'éditeur (jamais une surimpression). Le
  // contenu (liste des titres) est construit une seule fois par
  // `renderTocList`, partagé entre les deux présentations.

  function openToc() {
    if (State.settings.tocSidebarMode) {
      toggleTocSidebar();
      return;
    }
    openTocDialog();
  }

  // Construit les lignes de titres dans `container` ; `onNavigate(entry,
  // index)` est appelé au clic — chaque présentation décide elle-même ce
  // qui doit se passer ensuite (fermer la modale, ou refermer le panneau
  // seulement si non épinglé). Retourne le nombre d'entrées.
  function renderTocList(container, onNavigate) {
    const entries = Txt2TagsToc.build(ta().value, isMarkdown());
    const scroll = container.scrollTop;
    container.innerHTML = '';
    entries.forEach((entry, index) => {
      const item = document.createElement('div');
      item.className = 'toc-item';
      item.style.paddingLeft = `${12 + (entry.level - 1) * 16}px`;
      item.textContent = entry.title || I18n.t('editor.tocUntitled');
      item.addEventListener('click', () => onNavigate(entry, index));
      container.appendChild(item);
    });
    container.scrollTop = scroll;
    if (container.id === 'toc-panel-list') _tocEntries = entries;
    return entries.length;
  }

  function openTocDialog() {
    const count = renderTocList(el('toc-list'), (entry, index) => {
      el('toc-dlg').close();
      navigateToToc(entry, index);
    });
    el('toc-empty-hint').hidden = count > 0;
    el('toc-dlg').showModal();
  }

  // --- Panneau TOC latéral -----------------------------------------------
  // Reste ouvert par défaut après un clic sur un titre (persistant tant
  // qu'on ne le referme pas explicitement) — pas de mode "épingle" séparé :
  // retiré à la demande de l'utilisateur ("ne sert à rien, on peut retirer
  // facilement en cliquant sur l'icône"), le bouton "✕"/la ré-bascule de
  // l'icône TOC de la barre d'outils suffisent à le fermer.

  // Masqué par le "✕" ou l'icône TOC : le reste d'une note à l'autre.
  let _tocHidden = false;
  let _tocTimer = 0;
  let _tocEntries = [];
  let _tocCurrent = -1;

  function toggleTocSidebar() {
    _tocHidden = !el('toc-panel').hidden;
    if (_tocHidden) hideTocSidebar();
    else openTocSidebar();
  }

  // Épingle : même réglage que "Table des matières en panneau latéral".
  async function setTocPinned(pinned) {
    _tocHidden = false;
    if (pinned) {
      el('toc-dlg').close();
      openTocSidebar();
    } else {
      hideTocSidebar();
    }
    await setTocSidebarMode(pinned);
  }

  // Les offsets des titres changent avec le texte.
  function scheduleTocRefresh() {
    if (el('toc-panel').hidden) return;
    clearTimeout(_tocTimer);
    _tocTimer = setTimeout(() => { if (!el('toc-panel').hidden) openTocSidebar(); }, 300);
  }

  function openTocSidebar() {
    const count = renderTocList(el('toc-panel-list'), (entry, index) => {
      navigateToToc(entry, index);
    });
    el('toc-panel-empty-hint').hidden = count > 0;
    const shown = el('toc-panel').hidden;
    el('toc-panel').hidden = false;
    if (shown) tocWidthChanged();
    updateTocCurrent();
  }

  function hideTocSidebar() {
    const shown = !el('toc-panel').hidden;
    el('toc-panel').hidden = true;
    if (shown) tocWidthChanged();
  }

  // La largeur de l'éditeur change : recaler le calque et le curseur dessiné.
  function tocWidthChanged() {
    if (el('editor-screen').hidden || _previewMode) return;
    syncOverlayMetrics();
    updateSelectionHighlight();
    updateCaretIndicator();
  }

  // Surligne le titre de la section en cours (curseur, ou haut de l'aperçu).
  function updateTocCurrent() {
    if (el('toc-panel').hidden) return;
    let current = -1;
    if (_previewMode) {
      const limit = el('ed-preview').getBoundingClientRect().top + 40;
      el('ed-preview').querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h, i) => {
        if (h.getBoundingClientRect().top <= limit) current = i;
      });
    } else {
      const caret = ta().selectionStart;
      _tocEntries.forEach((entry, i) => { if (entry.charOffset <= caret) current = i; });
    }
    const moved = current !== _tocCurrent;
    _tocCurrent = current;
    const items = el('toc-panel-list').children;
    for (let i = 0; i < items.length; i++) items[i].classList.toggle('current', i === current);
    if (moved && items[current]) items[current].scrollIntoView({ block: 'nearest' });
  }

  // Masque la liste de fichiers épinglée (round 32, "x" tout à droite de la
  // liste — bouton câblé côté browser.js, `#browser-sidebar-close-btn`,
  // visible seulement en mode épinglé) — voir le commentaire de
  // `_fileListSidebarHiddenByUser` plus haut : ne modifie jamais le réglage
  // `fileListSidebarMode` lui-même, juste "cachée pour l'instant".
  function hideFileListSidebar() {
    _fileListSidebarHiddenByUser = true;
    el('browser-screen').hidden = true;
  }

  // En édition : place le curseur et fait défiler jusqu'à la ligne de titre
  // (technique du "mirror div" de writhdeck-web — mesure la position pixel
  // réelle en tenant compte du retour à la ligne automatique). En aperçu :
  // les entrées de TOC correspondent 1 pour 1, dans l'ordre, aux titres
  // rendus (même détection que le parseur, voir toc.js) — on peut donc
  // simplement prendre le Nième titre du DOM.
  function navigateToToc(entry, index) {
    if (_previewMode) {
      const headings = el('ed-preview').querySelectorAll('h1, h2, h3, h4, h5, h6');
      const target = headings[index];
      if (target) target.scrollIntoView({ block: 'start' });
      return;
    }
    const input = ta();
    input.focus();
    input.setSelectionRange(entry.charOffset, entry.charOffset);
    const top = pixelTopForOffset(entry.charOffset);
    input.scrollTop = Math.max(0, top - input.clientHeight / 3);
    syncScroll();
  }

  // Mesure la position "top" (dans le même repère que `scrollTop` : la
  // distance depuis le début du contenu, indépendante du défilement
  // courant) du caractère à `offset`, pour calculer un nouveau `scrollTop`
  // qui l'amène en vue. **Round "curseur décalé"** : mesurait auparavant
  // sur un div miroir recevant les métriques UNIFORMES du textarea (même
  // technique que `linePixelTop()` de writhdeck-web) — donc, comme le clic
  // et le caret, ne tenait pas compte des lignes de titre agrandies
  // (`.hl-h1`..`.hl-h4`) de l'overlay, avec le même risque de scroller vers
  // une position qui laisse la cible réelle hors de la zone visible sur
  // une note à plusieurs titres. Mesure maintenant directement sur le
  // texte RÉEL du pre via un `Range` (même technique que le caret/la
  // sélection) : `rect.top - wrapRect.top` donne la position ACTUELLEMENT
  // affichée (dépend du défilement en cours), on y rajoute `ta().scrollTop`
  // pour revenir à la position absolue indépendante du défilement.
  //
  // Round 28 (retour utilisateur : TOC toujours décalée, parfois besoin de
  // scroller pour voir le curseur) : cette fonction construisait encore un
  // `Range` collé directement via `domPositionForOffset` + `.collapse(true)`
  // — exactement la technique dont le round 20ter avait pourtant démontré
  // qu'elle renvoie un rect systématiquement VIDE (`getClientRects()`
  // longueur 0 ET `getBoundingClientRect()` tout à zéro dans Chromium) à
  // certaines positions de frontière, en particulier en tout DÉBUT de ligne
  // — exactement la position d'une entrée de TOC (`entry.charOffset` pointe
  // le premier caractère du titre). Un rect à zéro donnait alors
  // `ta().scrollTop + (0 - wrapRect.top)`, une valeur sans rapport avec la
  // cible réelle (souvent négative, ramenée à 0 par le `Math.max` de
  // l'appelant — d'où le défilement vers le HAUT du document au lieu du
  // titre visé). Le round 20ter n'avait corrigé que `updateCaretIndicator`
  // (nouvelle fonction `lineRangeForOffset`), jamais cette fonction-ci,
  // pourtant touchée par exactement le même piège. Remplacé par
  // `lineRangeForOffset` (même technique, déjà robuste à cette position) —
  // le curseur RESTAIT correctement placé même avant ce correctif (`entry
  // .charOffset` passé tel quel à `setSelectionRange`, jamais concerné),
  // seul le calcul du DÉFILEMENT vers lui était faux.
  function pixelTopForOffset(offset) {
    const range = lineRangeForOffset(offset);
    if (!range) return 0;
    const rect = range.getClientRects()[0] || range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return 0;
    const wrapRect = el('ed-wrap').getBoundingClientRect();
    return ta().scrollTop + (rect.top - wrapRect.top);
  }

  // --- Recherche dans la note (Ctrl+F / menu ⋮) -------------------------------
  // Porte le mécanisme de writhdeck-web/src/editor.js (searchOpen/Update/Next/
  // Prev/selectMatch) : pas de remplacement (non demandé ici, "pour retrouver
  // des passages"), juste trouver/naviguer. Réutilise `pixelTopForOffset` pour
  // le défilement (même technique de mirror-div que le TOC ci-dessus).

  function searchOpen() {
    if (_previewMode) togglePreview(); // la recherche opère sur le textarea : repasse en édition
    const bar = el('ed-search-bar');
    if (!bar.hidden) { searchClose(); return; } // Ctrl+F alors que la barre est déjà ouverte -> la ferme
    bar.hidden = false;
    const input = el('ed-search-input');
    if (_searchTerm) input.value = _searchTerm;
    input.focus();
    input.select();
    searchUpdate();
  }

  // Ouvre la recherche déjà pré-remplie et saute directement à la première
  // occurrence — utilisé quand on clique un résultat de recherche de CONTENU
  // depuis le navigateur (browser.js) : la note s'ouvre avec le mot cherché
  // déjà sélectionné, au lieu de laisser l'utilisateur le retrouver à la
  // main. Ne vole pas le focus du textarea (déjà donné par open()) — l'accent
  // reste sur "voir le passage trouvé", pas sur retaper une recherche.
  function searchOpenWithTerm(term) {
    el('ed-search-bar').hidden = false;
    el('ed-search-input').value = term;
    searchUpdate();
  }

  function searchClose() {
    el('ed-search-bar').hidden = true;
    ta().focus();
    _matches = []; _matchIdx = -1;
    el('ed-search-count').textContent = '';
    rehighlight(); // retire les surlignages (barre cachée -> searchTerm ignoré)
  }

  function searchUpdate() {
    _searchTerm = el('ed-search-input').value;
    _matches = [];
    _matchIdx = -1;
    if (!_searchTerm) {
      el('ed-search-count').textContent = '';
      rehighlight();
      return;
    }
    const text  = ta().value;
    const lower = text.toLowerCase();
    const term  = _searchTerm.toLowerCase();
    let pos = 0;
    while ((pos = lower.indexOf(term, pos)) !== -1) {
      _matches.push(pos);
      pos += term.length;
    }
    el('ed-search-count').textContent = I18n.t('editor.searchMatchCount', { count: _matches.length });
    if (_matches.length) searchNext();
    rehighlight(); // applique les surlignages
  }

  function searchNext() {
    if (!_matches.length) return;
    _matchIdx = (_matchIdx + 1) % _matches.length;
    selectSearchMatch(_matches[_matchIdx]);
  }

  function searchPrev() {
    if (!_matches.length) return;
    _matchIdx = (_matchIdx - 1 + _matches.length) % _matches.length;
    selectSearchMatch(_matches[_matchIdx]);
  }

  function selectSearchMatch(pos) {
    const input = ta();
    // Ne pas appeler input.focus() : cela volerait le focus depuis le champ
    // de recherche pendant la frappe (même raisonnement que writhdeck-web).
    input.setSelectionRange(pos, pos + _searchTerm.length);
    const top = pixelTopForOffset(pos);
    input.scrollTop = Math.max(0, top - input.clientHeight / 3);
    syncScroll();
    // Appelé explicitement (pas seulement via le listener 'selectionchange'
    // filtré sur `document.activeElement === ta()`) : le focus peut être sur
    // #ed-search-input pendant qu'on navigue les résultats, la sélection du
    // match courant doit quand même se peindre dans l'overlay.
    updateSelectionHighlight();
    updateCaretIndicator();
  }

  // --- Renommer (menu ⋮) -------------------------------------------------------

  // Taille et dernière modification du fichier sur disque.
  async function showNoteInfo() {
    if (!_file) return;
    try {
      const f = await _file.fileHandle.getFile();
      const kb = f.size < 1024 ? `${f.size} o` : `${(f.size / 1024).toFixed(1)} Ko (${f.size} o)`;
      alert(`${_file.name}\n\n${I18n.t('editor.infoSize', { size: kb })}\n${I18n.t('editor.infoModified', { date: new Date(f.lastModified).toLocaleString() })}`);
    } catch (e) {
      alert(I18n.t('editor.infoFailed', { error: e.message }));
    }
  }

  // Supprime la note ouverte (confirmation), purge favori et index, ferme l'éditeur.
  async function deleteCurrentNote() {
    if (!_file || !_repo) return;
    if (!confirm(I18n.t('browser.deleteConfirm', { name: _file.name }))) return;
    const repo = _repo, file = _file;
    cancelAutosave();
    try {
      const parentDir = await FSA.getParentDirHandle(repo.dirHandle, file.path);
      await FSA.deleteFile(parentDir, file.name);
    } catch (e) {
      alert(I18n.t('browser.deleteFailed', { error: e.message }));
      return;
    }
    _dirty = false;
    await removeFavorite(repo.id, file.path);
    await close();
    try {
      await Index.indexRepository(repo, { forceFull: true });
    } catch (e) {
      console.error('Échec de la réindexation après suppression', e);
    }
    Browser.rescan();
  }

  function openRenameDialog() {
    if (!_file) return;
    el('rename-note-input').value = _file.name;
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
    if (!raw || !_repo || !_file || raw === _file.name) return;

    const extensions = noteExtensionsList();
    const hasRecognisedExt = extensions.some(ext => raw.toLowerCase().endsWith(ext));
    const newName = hasRecognisedExt ? raw : raw + (extensions[0] || '');

    // Annule un éventuel autosave en attente avant de renommer — sinon il
    // pourrait se déclencher pendant le renommage/reindex et écrire sur un
    // baselineMtime/chemin déjà périmé (même précaution qu'Android
    // `EditorViewModel.renameNote`).
    cancelAutosave();
    if (_dirty) await save();

    let newHandle;
    try {
      const parentDir = await FSA.getParentDirHandle(_repo.dirHandle, _file.path);
      newHandle = await FSA.renameFile(_file.fileHandle, parentDir, newName);
    } catch (e) {
      alert(I18n.t('common.renameFailed', { error: e.message }));
      return;
    }

    const slash = _file.path.lastIndexOf('/');
    const folderPrefix = slash >= 0 ? _file.path.slice(0, slash + 1) : '';
    const newFile = { path: folderPrefix + newName, name: newName, fileHandle: newHandle, lastModified: Date.now() };
    await rekeyFavorite(_repo.id, _file.path, _repo.id, newFile.path);

    try {
      await Index.indexRepository(_repo, { forceFull: true });
    } catch (e) {
      console.error('Échec de la réindexation après renommage', e);
    }
    await open(newFile, { tabMode: 'replace' });
  }

  // --- Sauvegardes (créer / restaurer) ----------------------------------------

  async function createBackupNow() {
    if (!_repo || !_file) return;
    const name = await Backup.create(_repo, _file.name, ta().value);
    alert(name ? I18n.t('editor.backupCreated', { name }) : I18n.t('editor.backupFailed'));
  }

  async function openBackupRestore() {
    if (!_repo || !_file) return;
    const backups = await Backup.list(_repo, _file.name);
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
        replaceAllContent(content);
      });
      list.appendChild(item);
    }
    el('backup-restore-dlg').showModal();
  }

  // --- Greffons JS (voir ~/src/zettelium/zettelium-plugins/CLAUDE.md, première version) ---

  // Fusionne les greffons du dépôt courant avec ceux du dépôt "source partagée" désigné
  // dans les réglages (`State.settings.globalPluginsRepositoryId`, voir settings.js) — évite
  // de dupliquer un greffon dans chaque dépôt, même mécanisme qu'Android
  // (`EditorViewModel.loadPlugins`). Dépôt courant prioritaire en cas de nom identique.
  // Boîte des greffons : celle de l'éditeur (dépôt courant + partagés) ou celle des réglages
  // (un seul dépôt, gestion seule).
  let _pluginCtx = null;

  async function collectPluginFiles() {
    const local = await Plugins.list(_repo);
    const globalId = State.settings.globalPluginsRepositoryId;
    if (!globalId || globalId === _repo.id) return local;
    const globalRepo = State.repositories.find(r => r.id === globalId);
    if (!globalRepo) return local;
    const remote = await Plugins.list(globalRepo);
    const localNames = new Set(local.map(p => p.name));
    return [...local, ...remote.filter(p => !localNames.has(p.name))].sort((a, b) => a.name.localeCompare(b.name));
  }

  // Demande à l'utilisateur de choisir parmi `choices` ; résout l'id choisi, ou `null` si le
  // dialogue est fermé sans choix.
  function askPluginChoice(title, choices) {
    return new Promise(resolve => {
      const dlg = el('plugin-choice-dlg');
      el('plugin-choice-title').textContent = title;
      const list = el('plugin-choice-list');
      list.innerHTML = '';
      let chosen = null;
      for (const choice of choices) {
        const item = document.createElement('div');
        item.className = 'plugins-item';
        item.textContent = choice.label;
        item.addEventListener('click', () => {
          chosen = choice.id;
          dlg.close();
        });
        list.appendChild(item);
      }
      dlg.addEventListener('close', () => resolve(chosen), { once: true });
      dlg.showModal();
    });
  }

  // Un clic sur l'image la passe en plein écran (nouveau clic : retour à la taille normale).
  function showPluginDisplay(display) {
    const dlg = el('plugin-display-dlg');
    const canvas = el('plugin-display-canvas');
    el('plugin-display-title').textContent = display.title;
    Plugins.drawDisplay(canvas, display);
    dlg.classList.remove('fullscreen');
    // Plein écran : le canvas est redessiné à la taille de la fenêtre (et à chaque rotation).
    const layout = () => {
      if (!dlg.classList.contains('fullscreen')) return;
      Plugins.drawDisplay(canvas, display, { width: window.innerWidth - 32, height: window.innerHeight - 32 });
    };
    window.removeEventListener('resize', showPluginDisplay.onResize);
    showPluginDisplay.onResize = layout;
    window.addEventListener('resize', layout);
    canvas.onclick = () => {
      const full = dlg.classList.toggle('fullscreen');
      if (full) layout();
      else Plugins.drawDisplay(canvas, display);
    };
    el('plugin-display-caption').textContent = display.caption;
    el('plugin-display-dlg').showModal();
  }

  // Page HTML d'un greffon (ex. partition ABC) dans une iframe isolée (`sandbox="allow-scripts"`,
  // CSP sans réseau, voir `Plugins.htmlDocument`). Icône plein écran : le dialogue occupe toute
  // la fenêtre. Fermer vide l'iframe pour couper le son éventuel.
  function showPluginHtml(page) {
    const dlg = el('plugin-html-dlg');
    el('plugin-html-title').textContent = page.title;
    dlg.classList.remove('fullscreen');
    el('plugin-html-frame').srcdoc = Plugins.htmlDocument(page.html);
    dlg.showModal();
  }

  // Exécute un greffon sur le contenu ACTUEL de la note (à partir de la position du curseur)
  // dans un Worker isolé (voir `Plugins.runAction`), puis applique le résultat comme une
  // frappe normale (`applyFormattingResult` : marque `dirty`, ne sauvegarde pas directement -
  // même choix qu'Android, `EditorViewModel.runPlugin`) : l'utilisateur garde la main via
  // "Enregistrer" et les garde-fous existants. Le résultat brut peut porter
  // `Plugins.CURSOR_MARKER` pour repositionner le curseur avec précision. Un greffon qui
  // déclare `Plugin.choices` demande d'abord le choix (`askPluginChoice`, 4e paramètre) ; sa
  // sélection est le 3e. Le résultat peut être un texte de remplacement, un message, une image
  // (`display`) ou une page `html` - seul le texte modifie la note.
  async function runPlugin(plugin) {
    el('plugins-dlg').close();
    const input = ta();
    const cursor = input.selectionStart;
    let selection = input.value.slice(input.selectionStart, input.selectionEnd);
    // Plugin.clipboardFallback: true -> sélection vide remplacée par le presse-papiers.
    if (!selection && /clipboardFallback\s*:\s*true/.test(plugin.source)) {
      selection = await navigator.clipboard.readText().catch(() => '');
    }
    const rangeEnd = input.value.length;
    let choice = '';
    if (plugin.choices.length > 0) {
      choice = await askPluginChoice(plugin.displayName, plugin.choices);
      if (choice === null) return;
    }
    const result = await Plugins.runAction(plugin.source, input.value, cursor, selection, choice, I18n.effectiveLanguage(),
      _file.name.replace(/\.[^.]*$/, ''));
    if (result === null) {
      alert(I18n.t('editor.pluginFailed'));
      return;
    }
    if (result.kind === 'renameImages') {
      // Le greffon ne fait que demander : images de la note, noms et confirmation à l'hôte.
      await renameImages(Attachments.imageRefs(input.value).map(r => r.path), result.mode, true);
      return;
    }
    if (result.kind === 'newNote') {
      await Browser.openNewNoteDialogForPlugin(_file.path, result.name, result.selectStart);
      return;
    }
    if (result.kind === 'message') {
      alert(result.text);
      return;
    }
    if (result.kind === 'timer') {
      PluginTimer.start(result);
      return;
    }
    if (result.kind === 'display') {
      showPluginDisplay(result);
      return;
    }
    if (result.kind === 'html') {
      showPluginHtml(result);
      return;
    }
    const { text, cursor: newCursor } = Plugins.stripCursorMarker(result.text, cursor);
    const clamped = Math.min(Math.max(newCursor, 0), text.length);
    applyFormattingResult({
      rangeStart: 0,
      rangeEnd,
      replacement: text,
      cursorStart: clamped,
      cursorEnd: clamped,
    });
  }

  // Liste des greffons ; en mode "gérer" (icône réglage), une case à cocher par greffon l'active
  // ou le désactive (`State.settings.disabledPlugins`) au lieu de le lancer.
  function renderPluginsList(plugins, manage) {
    const list = el('plugins-list');
    list.innerHTML = '';
    const disabled = new Set(State.settings.disabledPlugins);
    const order = State.settings.pluginOrder;
    const rank = p => { const i = order.indexOf(p.name); return i < 0 ? order.length : i; };
    plugins.sort((a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName));
    const visible = manage ? plugins : plugins.filter(p => !disabled.has(p.name));
    el('plugins-title').textContent = I18n.t(manage ? 'editor.pluginsManageTitle' : 'editor.pluginsTitle');
    el('plugins-manage-btn').innerHTML = manage ? I18n.t('editor.pluginsManageDone') : Icons.gear();
    el('plugins-manage-btn').title = I18n.t('editor.pluginsManage');
    el('plugins-manage-btn').hidden = plugins.length === 0 || _pluginCtx.manageOnly;
    el('plugins-subtitle').hidden = !_pluginCtx.subtitle;
    el('plugins-subtitle').textContent = _pluginCtx.subtitle || '';
    el('plugins-online-btn').hidden = !(manage || plugins.length === 0);
    el('plugins-empty-hint').hidden = plugins.length > 0;
    el('plugins-all-disabled-hint').hidden = !(plugins.length > 0 && visible.length === 0);

    for (const plugin of visible) {
      const item = document.createElement('div');
      item.className = 'plugins-item';
      const colorHex = State.settings.pluginColors[plugin.name];
      const dot = document.createElement('span');
      dot.className = 'plugins-item-dot';
      if (colorHex) dot.style.background = colorHex;
      else if (!manage) dot.style.visibility = 'hidden';
      item.appendChild(dot);
      const label = document.createElement('span');
      label.className = 'plugins-item-name';
      label.textContent = plugin.displayName;
      item.appendChild(label);
      if (manage) {
        const file = document.createElement('span');
        file.className = 'plugins-item-file';
        file.textContent = plugin.name;
        item.appendChild(file);
        // Puce : un clic passe à la couleur suivante (aucune -> 8 teintes -> aucune).
        dot.classList.add('plugins-item-dot-edit');
        dot.title = I18n.t('editor.pluginsColor');
        dot.addEventListener('click', async e => {
          e.stopPropagation();
          const i = colorHex ? REPOSITORY_COLOR_SWATCHES.indexOf(colorHex) : -1;
          await setPluginColor(plugin.name, REPOSITORY_COLOR_SWATCHES[i + 1] || null);
          renderPluginsList(plugins, manage);
        });
        for (const [delta, glyph, key] of [[-1, '↑', 'editor.pluginsMoveUp'], [1, '↓', 'editor.pluginsMoveDown']]) {
          const btn = document.createElement('button');
          btn.className = 'icon-btn';
          btn.textContent = glyph;
          btn.title = I18n.t(key);
          btn.addEventListener('click', async e => {
            e.stopPropagation();
            const names = plugins.map(p => p.name);
            const from = names.indexOf(plugin.name);
            const to = from + delta;
            if (to < 0 || to >= names.length) return;
            [names[from], names[to]] = [names[to], names[from]];
            await setPluginOrder(names);
            renderPluginsList(plugins, manage);
          });
          item.appendChild(btn);
        }
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = !disabled.has(plugin.name);
        box.addEventListener('click', e => e.stopPropagation());
        box.addEventListener('change', () => setPluginDisabled(plugin.name, !box.checked));
        item.appendChild(box);
        const remove = document.createElement('button');
        remove.className = 'icon-btn';
        remove.innerHTML = Icons.trash();
        remove.title = I18n.t('editor.pluginsRemove');
        remove.addEventListener('click', async e => {
          e.stopPropagation();
          if (!confirm(I18n.t('editor.pluginsRemoveConfirm', { name: plugin.displayName, file: plugin.name }))) return;
          try {
            if (await FSA.requestPermission(plugin.dirHandle) !== 'granted') throw new Error('permission');
            await plugin.dirHandle.removeEntry(plugin.name);
            await forgetPlugin(plugin.name);
          } catch (err) {
            console.error(err);
            alert(I18n.t('editor.pluginsRemoveFailed'));
          }
          await showPluginsDialog(true);
        });
        item.appendChild(remove);
        item.addEventListener('click', () => box.click());
      } else {
        item.addEventListener('click', () => runPlugin(plugin));
      }
      list.appendChild(item);
    }
  }

  async function openPluginsDialog() {
    if (!_repo) return;
    const shared = State.repositories.find(r => r.id === State.settings.globalPluginsRepositoryId);
    _pluginCtx = { collect: collectPluginFiles, installRepo: shared || _repo, manageOnly: false, subtitle: null };
    await showPluginsDialog(false);
  }

  /** Réglages : greffons d'un seul dépôt, en mode gestion. À appeler pendant un geste (autorisation). */
  async function openPluginsManager(repo) {
    if (await FSA.requestPermission(repo.dirHandle) !== 'granted') return;
    _pluginCtx = { collect: () => Plugins.list(repo), installRepo: repo, manageOnly: true,
      subtitle: I18n.t('editor.pluginsRepository', { name: repo.name }) };
    await showPluginsDialog(true);
  }

  async function showPluginsDialog(startManaging) {
    const files = await _pluginCtx.collect();
    // `Plugin.name` et `Plugin.choices` (lus via `Plugins.readMetadata`, même sandbox Worker que
    // l'exécution) : le nom est affiché à la place du nom de fichier, repli sur celui-ci si
    // absent/invalide - même repli qu'Android (`PluginHost.readName`).
    const plugins = await Promise.all(files.map(async file => {
      const source = await FSA.readFileText(file.fileHandle);
      const { name, choices } = await Plugins.readMetadata(source, I18n.effectiveLanguage());
      return { ...file, source, choices, displayName: name || file.name };
    }));
    let manage = startManaging || _pluginCtx.manageOnly;
    renderPluginsList(plugins, manage);
    el('plugins-manage-btn').onclick = () => {
      manage = !manage;
      renderPluginsList(plugins, manage);
    };
    if (!el('plugins-dlg').open) el('plugins-dlg').showModal();
  }

  // Greffons publiés en ligne. Installation dans le dépôt des greffons partagés s'il est
  // désigné, sinon le dépôt courant ; un fichier existant n'est jamais remplacé.
  async function openOnlinePlugins() {
    el('plugins-dlg').close();
    const repo = _pluginCtx.installRepo;
    const list = el('plugin-online-list');
    const status = el('plugin-online-status');
    const say = key => {
      status.hidden = !key;
      status.textContent = key ? I18n.t(key) : '';
    };
    list.innerHTML = '';
    say('editor.pluginsOnlineLoading');
    el('plugin-online-dlg').showModal();

    let remote;
    const installed = new Map();   // nom de fichier -> { file, source }
    try {
      remote = await PluginCatalog.fetchAll(I18n.effectiveLanguage());
      for (const file of await _pluginCtx.collect()) installed.set(file.name, { file, source: await FSA.readFileText(file.fileHandle) });
    } catch (e) {
      console.error(e);
      say('editor.pluginsOnlineError');
      return;
    }
    say(null);
    list.innerHTML = '';
    for (const plugin of remote) {
      const item = document.createElement('div');
      item.className = 'plugin-online-item';
      const text = document.createElement('div');
      text.className = 'plugin-online-text';
      const name = document.createElement('span');
      name.textContent = plugin.name;
      const description = document.createElement('span');
      description.className = 'plugin-online-desc';
      description.textContent = plugin.description;
      const file = document.createElement('span');
      file.className = 'plugin-online-desc';
      file.textContent = [plugin.fileName, PluginCatalog.version(plugin.source)].filter(Boolean).join('  ');
      text.append(name, description, file);
      const button = document.createElement('button');
      const done = () => {
        button.textContent = I18n.t('editor.pluginsOnlineInstalled');
        button.disabled = true;
      };
      const local = installed.get(plugin.fileName);
      if (!local) {
        button.textContent = I18n.t('editor.pluginsOnlineInstall');
        button.addEventListener('click', async () => {
          say(null);
          try {
            // La demande d'autorisation exige le geste utilisateur : en premier.
            if (await FSA.requestPermission(repo.dirHandle) !== 'granted') throw new Error('permission');
            await PluginCatalog.install(repo, plugin.fileName, plugin.source);
            done();
          } catch (e) {
            console.error(e);
            say('editor.pluginsOnlineInstallFailed');
          }
        });
      } else if (PluginCatalog.updateAvailable(local.source, plugin.source)) {
        button.textContent = I18n.t('editor.pluginsOnlineUpdate');
        button.addEventListener('click', async () => {
          const v = PluginCatalog.version(plugin.source);
          if (!confirm(I18n.t('editor.pluginsUpdateConfirm', { file: plugin.fileName, version: v ? ` (${v})` : '' }))) return;
          say(null);
          try {
            if (await FSA.requestPermission(local.file.dirHandle) !== 'granted') throw new Error('permission');
            await PluginCatalog.update(local.file.fileHandle, plugin.source);
            done();
          } catch (e) {
            console.error(e);
            say('editor.pluginsOnlineInstallFailed');
          }
        });
      } else {
        done();
      }
      item.append(text, button);
      list.appendChild(item);
    }
  }

  // Libellés construits avec une icône — pas couverts par le sweep
  // `data-i18n` générique (statique) ; rappelés à l'init et sur
  // l'évènement `i18n:apply` (changement de langue en direct, voir i18n.js).
  function refreshI18nLabels() {
    el('editor-menu-distraction-free').innerHTML = `${Icons.maximize()} ${I18n.t('editor.distractionFree')}`;
    el('editor-menu-search').innerHTML = `${Icons.search()} ${I18n.t('editor.search')}`;
    el('editor-menu-graph').innerHTML = `${Icons.graph()} ${I18n.t('editor.graph')}`;
    el('editor-menu-insert-id').innerHTML = `${Icons.digits()} ${I18n.t('editor.insertId')}`;
    el('editor-menu-insert-tag').innerHTML = `${Icons.hash()} ${I18n.t('editor.insertTag')}`;
    el('editor-menu-zk').innerHTML = `${Icons.hash()} ${I18n.t('settings.sectionZettelkasten')} <span class="menu-arrow">▸</span>`;
    el('editor-menu-maintenance').innerHTML = `${Icons.sliders()} ${I18n.t('editor.maintenance')} <span class="menu-arrow">▸</span>`;
    el('editor-menu-zk-back').innerHTML = `← ${I18n.t('settings.sectionZettelkasten')}`;
    el('editor-menu-maintenance-back').innerHTML = `← ${I18n.t('editor.maintenance')}`;
    el('editor-menu-insert-link').innerHTML = `${Icons.link()} ${I18n.t('editor.insertLink')}`;
    el('editor-menu-goto-id').innerHTML = `${Icons.crosshair()} ${I18n.t('editor.goToId')}`;
    el('editor-menu-images').textContent = '🖼 ' + I18n.t('imageManager.menuNote');
    el('editor-menu-rename').innerHTML = `${Icons.edit()} ${I18n.t('common.rename')}`;
    el('editor-menu-info').innerHTML = `${Icons.sliders()} ${I18n.t('editor.noteInfo')}`;
    el('editor-menu-delete').innerHTML = `${Icons.trash()} ${I18n.t('editor.deleteNote')}`;
    el('editor-menu-backup-create').innerHTML = `${Icons.clock()} ${I18n.t('editor.createBackup')}`;
    el('editor-menu-backup-restore').innerHTML = `${Icons.restore()} ${I18n.t('editor.restoreBackup')}`;
    el('editor-menu-plugins').innerHTML = `${Icons.wrench()} ${I18n.t('editor.plugins')}`;
    el('plugin-html-fullscreen').innerHTML = el('plugin-html-dlg').classList.contains('fullscreen') ? Icons.minimize() : Icons.maximize();
    el('editor-menu-encrypt').innerHTML = `${Icons.lock()} ${I18n.t('editor.encryptNoteTitle')}`;
    el('editor-menu-decrypt').innerHTML = `${Icons.unlock()} ${I18n.t('editor.decryptNoteTitle')}`;
    el('editor-menu-settings').innerHTML = `${Icons.gear()} ${I18n.t('common.settings')}`;
    el('rename-note-confirm').innerHTML = `${Icons.save()} ${I18n.t('common.rename')}`;
    el('ed-ctx-follow-link').innerHTML = `${Icons.link()} ${I18n.t('editor.ctxFollowLink')}`;
    el('ed-ctx-follow-link-tab').innerHTML = `${Icons.link()} ${I18n.t('editor.ctxFollowLinkTab')}`;
    el('ed-ctx-h1').innerHTML = `<span class="ctx-glyph">H1</span> ${I18n.t('editor.ctxH1')}`;
    el('ed-ctx-h2').innerHTML = `<span class="ctx-glyph">H2</span> ${I18n.t('editor.ctxH2')}`;
    el('ed-ctx-h3').innerHTML = `<span class="ctx-glyph">H3</span> ${I18n.t('editor.ctxH3')}`;
    el('ed-ctx-bold').innerHTML = `<span class="ctx-glyph" style="font-weight:bold">B</span> ${I18n.t('editor.ctxBold')}`;
    el('ed-ctx-italic').innerHTML = `<span class="ctx-glyph" style="font-style:italic">I</span> ${I18n.t('editor.ctxItalic')}`;
    el('ed-ctx-underline').innerHTML = `<span class="ctx-glyph" style="text-decoration:underline">U</span> ${I18n.t('editor.ctxUnderline')}`;
    el('ed-ctx-strike').innerHTML = `<span class="ctx-glyph" style="text-decoration:line-through">S</span> ${I18n.t('editor.ctxStrike')}`;
    el('ed-ctx-comment').innerHTML = `<span class="ctx-glyph">%</span> ${I18n.t('editor.ctxComment')}`;
    el('ed-ctx-list').innerHTML = `${Icons.list()} ${I18n.t('editor.ctxList')}`;
    el('ed-ctx-checkbox').innerHTML = `${Icons.checkSquare()} ${I18n.t('editor.ctxCheckbox')}`;
    el('ed-ctx-indent').innerHTML = `<span class="ctx-glyph">→</span> ${I18n.t('editor.ctxIndent')}`;
    el('ed-ctx-dedent').innerHTML = `<span class="ctx-glyph">←</span> ${I18n.t('editor.ctxDedent')}`;
    el('ed-ctx-date').innerHTML = `${Icons.clock()} ${I18n.t('editor.ctxDate')}`;
    el('ed-ctx-rename-image').textContent = I18n.t('editor.renameImage');
    el('ed-ctx-insert-image').textContent = I18n.t('editor.insertImage');
    el('editor-menu-image').textContent = I18n.t('editor.insertImage');
    el('ed-ctx-eval').innerHTML = `<span class="ctx-glyph">=</span> ${I18n.t('editor.ctxEval')}`;
    // Le titre de la bascule aperçu/édition dépend du mode courant, pas
    // seulement de la langue — resynchronisé depuis l'état actuel.
    el('editor-preview-btn').title = _previewMode ? I18n.t('editor.editTooltip') : I18n.t('editor.previewTooltip');
  }

  function init() {
    ta().addEventListener('keyup', scheduleCursorSave);
    ta().addEventListener('click', scheduleCursorSave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { clearTimeout(_cursorSaveTimer); saveCursorPosition(); }
    });
    el('editor-toc-btn').innerHTML = Icons.toc();
    el('editor-backlinks-icon').innerHTML = Icons.link();
    el('editor-preview-btn').innerHTML = Icons.eye();
    el('editor-save-btn').innerHTML = Icons.save();
    el('editor-encrypted-icon').innerHTML = Icons.lock();
    el('ed-distraction-exit-btn').innerHTML = Icons.minimize();
    refreshI18nLabels();
    document.addEventListener('i18n:apply', refreshI18nLabels);

    el('editor-back-btn').addEventListener('click', requestClose);
    el('editor-save-btn').addEventListener('click', save);
    el('editor-preview-btn').addEventListener('click', togglePreview);
    el('editor-backlinks-btn').addEventListener('click', openBacklinks);
    el('editor-toc-btn').addEventListener('click', openToc);
    el('toc-panel-close-btn').addEventListener('click', toggleTocSidebar);
    el('toc-pin-btn').innerHTML = Icons.pin();
    el('toc-pin-btn').addEventListener('click', () => setTocPinned(true));
    el('toc-panel-unpin-btn').innerHTML = Icons.pin(18, true);
    el('toc-panel-unpin-btn').addEventListener('click', () => setTocPinned(false));
    el('ed-distraction-exit-btn').addEventListener('click', toggleDistractionFree);

    el('editor-menu-btn').addEventListener('click', toggleEditorMenu);
    for (const [id, page] of [['editor-menu-zk', 'zk'], ['editor-menu-maintenance', 'maintenance'],
      ['editor-menu-zk-back', 'main'], ['editor-menu-maintenance-back', 'main']]) {
      el(id).addEventListener('click', () => showMenuPage(page));
    }
    el('editor-menu-insert-tag').addEventListener('click', runMenuAction(openTagPicker));
    el('tag-picker-close').addEventListener('click', () => el('tag-picker-dlg').close());
    el('tag-picker-filter').addEventListener('input', e => renderTagPicker(e.target.value));
    el('tag-picker-filter').addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const first = el('tag-picker-list').firstElementChild;
      if (first) first.click();
    });
    el('plugins-online-btn').addEventListener('click', openOnlinePlugins);
    el('plugin-online-close').addEventListener('click', () => el('plugin-online-dlg').close());
    el('plugin-online-back').addEventListener('click', () => {
      el('plugin-online-dlg').close();
      showPluginsDialog(true);
    });
    document.addEventListener('markup:change', () => {
      if (!_file) return;
      if (_previewMode) renderPreview();
      else rehighlight();
    });
    el('editor-menu-distraction-free').addEventListener('click', runMenuAction(toggleDistractionFree));
    el('editor-menu-search').addEventListener('click', runMenuAction(searchOpen));
    el('editor-menu-graph').addEventListener('click', runMenuAction(openGraph));
    GraphView.init();
    el('editor-menu-insert-id').addEventListener('click', runMenuAction(insertId));
    el('editor-menu-insert-link').addEventListener('click', runMenuAction(openLinkPicker));
    el('editor-menu-goto-id').addEventListener('click', runMenuAction(goToId));
    el('editor-menu-favorite').addEventListener('click', runMenuAction(() => {
      if (_repo && _file) toggleFavorite(_repo.id, _file.path);
    }));
    el('editor-menu-rename').addEventListener('click', runMenuAction(openRenameDialog));
    el('editor-menu-info').addEventListener('click', runMenuAction(showNoteInfo));
    el('editor-menu-delete').addEventListener('click', runMenuAction(deleteCurrentNote));
    el('editor-menu-images').addEventListener('click', runMenuAction(() => {
      if (!_repo || !_file) return;
      const folder = Attachments.folderOf(_file.path);
      ImageManager.open({
        repo: _repo,
        notePath: _file.path,
        getText: () => ta().value,
        onNoteImageDeleted: path => {
          const input = ta();
          const text = Attachments.removeImageLines(input.value, folder, path);
          if (text === input.value) return;
          const caret = Math.min(input.selectionStart, text.length);
          applyFormattingResult({ rangeStart: 0, rangeEnd: input.value.length, replacement: text, cursorStart: caret, cursorEnd: caret });
          if (_previewMode) renderPreview();
        },
        onChanged: () => Browser.rescan(),
      });
    }));
    el('editor-menu-backup-create').addEventListener('click', runMenuAction(createBackupNow));
    el('editor-menu-backup-restore').addEventListener('click', runMenuAction(openBackupRestore));
    el('editor-menu-plugins').addEventListener('click', runMenuAction(openPluginsDialog));
    el('editor-menu-image').addEventListener('click', runMenuAction(insertImage));
    el('editor-menu-encrypt').addEventListener('click', runMenuAction(openEncryptDialog));
    el('editor-menu-decrypt').addEventListener('click', runMenuAction(() => el('decrypt-note-dlg').showModal()));
    el('editor-menu-settings').addEventListener('click', runMenuAction(() => Settings.open('editor-screen')));
    el('editor-menu-help').addEventListener('click', runMenuAction(() => {})); // ferme le menu (voir help.js)

    document.addEventListener('click', e => {
      if (el('editor-menu').hidden) return;
      if (e.target === el('editor-menu-btn') || el('editor-menu').contains(e.target)) return;
      closeEditorMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !el('editor-menu').hidden) closeEditorMenu();
      // Ferme la recherche sur Échap même si le focus est ailleurs (textarea,
      // p. ex.) — quand le focus est dans #ed-search-input, son propre
      // listener ci-dessous a déjà refermé la barre avant que cet écouteur
      // (posé sur document, donc après en ordre de bulle) ne s'exécute.
      else if (e.key === 'Escape' && !el('ed-search-bar').hidden) searchClose();
      // Seul autre moyen de sortir du mode sans distraction que le bouton
      // flottant, une fois le bandeau (et son bouton "⋮") masqué.
      else if (e.key === 'Escape' && _distractionFree) toggleDistractionFree();
    });

    ta().addEventListener('input', onEditorInput);
    el('ed-preview').addEventListener('scroll', updateTocCurrent);
    ta().addEventListener('scroll', syncScroll);
    ta().addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        save();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchOpen();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g' && !e.shiftKey) {
        // Ctrl+G : menu Greffons (masque le "suivant" natif du navigateur dans l'éditeur seulement).
        e.preventDefault();
        openPluginsDialog();
      }
    });
    // `applyEditorTypography()` (round 33) : replafonne les marges du mode
    // sans distraction à la taille actuelle de `#ed-main` à chaque
    // redimensionnement de la fenêtre — sinon un plafond calculé une seule
    // fois (à l'activation) resterait périmé si la fenêtre change de taille
    // ensuite. Elle appelle elle-même `syncOverlayMetrics()` en fin de
    // course (round 34) — pas besoin de l'appeler ici en plus.
    window.addEventListener('resize', () => { applyEditorTypography(); });

    el('ed-search-input').addEventListener('input', searchUpdate);
    el('ed-search-prev').addEventListener('click', searchPrev);
    el('ed-search-next').addEventListener('click', searchNext);
    el('ed-search-close').addEventListener('click', searchClose);
    el('ed-search-input').addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.shiftKey) searchPrev();
      else if (e.key === 'Enter')          searchNext();
      else if (e.key === 'Escape')         searchClose();
    });
    // `selectionchange` couvre tous les cas (glisser-déposer, clavier avec
    // Maj, sélectionner tout, ...) en un seul listener — filtré à quand le
    // textarea a le focus pour ne pas répondre aux sélections ailleurs dans
    // l'appli (ex. un champ de recherche).
    document.addEventListener('selectionchange', () => {
      if (document.activeElement !== ta()) return;
      // Round 31 : pendant un glisser actif, l'aperçu corrigé est déjà
      // repeint par le listener 'mousemove' (`updateSelectionHighlight(lo,
      // hi)`) — ce listener-ci réagit au suivi NATIF (non corrigé) de la
      // sélection en cours ; le laisser repeindre aussi ferait clignoter
      // entre l'aperçu corrigé et la valeur native décalée entre deux
      // `mousemove`.
      if (!(_dragAnchorOffset !== null && _didDragSelect)) updateSelectionHighlight();
      updateCaretIndicator();
    });
    ta().addEventListener('blur', () => {
      if (window.CSS && CSS.highlights) CSS.highlights.delete('ed-selection');
      el('ed-caret').hidden = true;
    });
    el('ed-preview').addEventListener('mousedown', onPreviewMouseDown);
    el('ed-preview').addEventListener('mouseup', cancelPreviewHold);
    el('ed-preview').addEventListener('mouseleave', cancelPreviewHold);
    // Un clic qui suit un maintien déjà traité par le dialogue ne doit pas suivre le lien.
    el('ed-preview').addEventListener('click', e => {
      if (_holdFired) { _holdFired = false; e.preventDefault(); return; }
      onPreviewClick(e);
    });
    el('ed-preview').addEventListener('change', onPreviewChange);

    // Résout et mémorise l'ANCRE du glisser en offset de texte DÈS le
    // mousedown (round 29 — voir le commentaire de `_dragAnchorOffset` plus
    // haut : pas de coordonnées écran gardées pour plus tard, un glisser
    // assez long pour déclencher l'auto-scroll natif du textarea les
    // rendrait fausses au moment du mouseup). `_didDragSelect` distingue le
    // glisser d'un simple clic/double-clic/triple-clic (qui ne bougent pas
    // la souris entre down et up) : ces derniers restent volontairement
    // laissés à la résolution native (sélection par mot/ligne entière,
    // round 20bis) pour ne pas casser leur alignement sur les frontières de
    // mot.
    ta().addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      _dragAnchorOffset = correctedOffsetAt(e.clientX, e.clientY);
      _didDragSelect = false;
      _lastDragPreviewTime = 0;
      // Double/triple-clic : la sélection native de mot/ligne se résout avec les
      // métriques uniformes du textarea, donc tombe sur un AUTRE mot dès que des
      // titres agrandis décalent l'overlay (même cause que le clic simple, round
      // 20bis). On la calcule ici sur la position corrigée, et on empêche la
      // sélection native.
      if (e.detail >= 2 && _dragAnchorOffset !== null) {
        const text = ta().value;
        const [lo, hi] = e.detail === 2
          ? EditorFormatting.wordRangeAt(text, _dragAnchorOffset)
          : EditorFormatting.lineRangeAt(text, _dragAnchorOffset);
        e.preventDefault();
        ta().focus();
        ta().setSelectionRange(lo, hi);
        updateSelectionHighlight();
        updateCaretIndicator();
        _dragAnchorOffset = null;
      }
    });
    // Round 31 (retour utilisateur : "la sélection finale est correcte,
    // mais pendant qu'on sélectionne c'est toujours décalé — juste
    // visuel") : round 27-30 ne corrigeaient la sélection RÉELLE
    // (`ta().selectionStart/End`) qu'au relâchement — pendant le glisser
    // lui-même, la sélection native (non corrigée) continue son propre
    // suivi, et c'est CE surlignage décalé que l'utilisateur voyait
    // pendant le geste, avant qu'il ne "saute" à la bonne position au
    // relâchement. Repeint maintenant un APERÇU corrigé à chaque
    // déplacement, via `updateSelectionHighlight(lo, hi)` — SANS toucher à
    // `ta().selectionStart/End` elle-même (laissée à son suivi natif
    // jusqu'au `mouseup`, qui la remplace pour de bon comme avant) : lui
    // écrire directement ici risquerait d'interférer avec le suivi natif
    // du glisser en cours (ancre interne du navigateur, distincte de la
    // nôtre). Throttlé (~60fps, `performance.now()`) — `correctedOffsetAt`
    // fait un hit-test DOM complet, coûteux à répéter à chaque `mousemove`
    // (peut être très fréquent pendant un glisser).
    ta().addEventListener('mousemove', e => {
      if (_dragAnchorOffset === null || !(e.buttons & 1)) return;
      _didDragSelect = true;
      const now = performance.now();
      if (now - _lastDragPreviewTime < 16) return;
      _lastDragPreviewTime = now;
      const focusOffset = correctedOffsetAt(e.clientX, e.clientY);
      if (focusOffset === null) return;
      updateSelectionHighlight(Math.min(_dragAnchorOffset, focusOffset), Math.max(_dragAnchorOffset, focusOffset));
    });

    // Corrige la position du curseur après un simple clic ET après un
    // glisser-sélection réel — round 20bis n'avait corrigé que le premier
    // cas, laissant explicitement le second à la résolution native (voir
    // `correctedOffsetAt`) : un glisser sur une note à plusieurs titres
    // atterrit alors sur du texte plus bas que ce qui a été visuellement
    // sélectionné, la MÊME cause racine (métriques uniformes du textarea vs.
    // titres agrandis de l'overlay) que le clic simple, jamais traitée pour
    // ce cas précis avant le round 27 (round 29 en corrige la variante à
    // longue distance, voir `_dragAnchorOffset`). Seul le point de
    // RELÂCHEMENT (`e.clientX/Y`) est résolu ICI, en direct — il reflète
    // déjà l'état actuel (post-défilement éventuel) du contenu.
    ta().addEventListener('mouseup', e => {
      if (e.button !== 0) return;
      // Glisser testé EN PREMIER : avec des titres agrandis, la résolution
      // native peut laisser une sélection VIDE à la fin d'un vrai glisser
      // (Firefox) ; l'ancien ordre la prenait alors pour un simple clic et
      // réduisait la sélection au point de relâchement.
      if (_didDragSelect && _dragAnchorOffset !== null) {
        const focusOffset = correctedOffsetAt(e.clientX, e.clientY);
        if (focusOffset !== null) {
          const lo = Math.min(_dragAnchorOffset, focusOffset);
          const hi = Math.max(_dragAnchorOffset, focusOffset);
          ta().setSelectionRange(lo, hi, _dragAnchorOffset <= focusOffset ? 'forward' : 'backward');
          updateSelectionHighlight();
          updateCaretIndicator();
        }
      } else if (ta().selectionStart === ta().selectionEnd) {
        const corrected = correctedOffsetAt(e.clientX, e.clientY);
        if (corrected !== null && corrected !== ta().selectionStart) {
          ta().setSelectionRange(corrected, corrected);
          updateCaretIndicator();
        }
      }
      _dragAnchorOffset = null;
      _didDragSelect = false;
    });

    ta().addEventListener('contextmenu', e => {
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY);
    });
    el('ed-ctx-follow-link').addEventListener('click', runContextMenuAction(() => followContextLink(false)));
    el('ed-ctx-follow-link-tab').addEventListener('click', runContextMenuAction(followContextLinkNewTab));
    el('link-open-current').addEventListener('click', () => chooseLinkOpen(false));
    el('link-open-new').addEventListener('click', () => chooseLinkOpen(true));
    el('link-open-cancel').addEventListener('click', () => { _holdEntry = null; el('link-open-dlg').close(); });
    el('ed-ctx-h1').addEventListener('click', runContextMenuAction(() => formatHeading(1)));
    el('ed-ctx-h2').addEventListener('click', runContextMenuAction(() => formatHeading(2)));
    el('ed-ctx-h3').addEventListener('click', runContextMenuAction(() => formatHeading(3)));
    el('ed-ctx-bold').addEventListener('click', runContextMenuAction(() => formatWrap(CustomSyntax.bold())));
    el('ed-ctx-italic').addEventListener('click', runContextMenuAction(formatItalic));
    el('ed-ctx-underline').addEventListener('click', runContextMenuAction(() => formatWrap(CustomSyntax.underline())));
    el('ed-ctx-strike').addEventListener('click', runContextMenuAction(() => formatWrap(CustomSyntax.strike(isMarkdown()))));
    el('ed-ctx-comment').addEventListener('click', runContextMenuAction(formatComment));
    el('ed-ctx-list').addEventListener('click', runContextMenuAction(formatList));
    el('ed-ctx-checkbox').addEventListener('click', runContextMenuAction(formatChecklist));
    el('ed-ctx-indent').addEventListener('click', runContextMenuAction(formatIndentList));
    el('ed-ctx-dedent').addEventListener('click', runContextMenuAction(formatDedentList));
    el('ed-ctx-date').addEventListener('click', runContextMenuAction(insertDate));
    el('ed-ctx-insert-image').addEventListener('click', runContextMenuAction(insertImage));
    el('ed-ctx-rename-image').addEventListener('click',
      runContextMenuAction(() => renameImages([_ctxImage.path], null, false)));
    el('ed-ctx-eval').addEventListener('click', runContextMenuAction(evalSelection));
    document.addEventListener('click', e => {
      if (el('ed-context-menu').hidden) return;
      if (el('ed-context-menu').contains(e.target)) return;
      closeContextMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !el('ed-context-menu').hidden) closeContextMenu();
    });

    el('zklink-filter').addEventListener('input', e => renderLinkPicker(e.target.value));
    el('zklink-picker-close').addEventListener('click', () => el('zklink-picker-dlg').close());
    el('backlinks-close').addEventListener('click', () => el('backlinks-dlg').close());
    el('toc-close').addEventListener('click', () => el('toc-dlg').close());

    el('rename-note-cancel').addEventListener('click', () => el('rename-note-dlg').close());
    el('rename-note-confirm').addEventListener('click', confirmRename);
    el('backup-restore-close').addEventListener('click', () => el('backup-restore-dlg').close());
    el('plugins-close').addEventListener('click', () => el('plugins-dlg').close());
    el('plugin-choice-close').addEventListener('click', () => el('plugin-choice-dlg').close());
    el('plugin-display-close').addEventListener('click', () => el('plugin-display-dlg').close());
    el('plugin-html-close').addEventListener('click', () => el('plugin-html-dlg').close());
    el('plugin-html-dlg').addEventListener('close', () => { el('plugin-html-frame').srcdoc = ''; });
    el('plugin-html-fullscreen').addEventListener('click', () => {
      const full = el('plugin-html-dlg').classList.toggle('fullscreen');
      el('plugin-html-fullscreen').innerHTML = full ? Icons.minimize() : Icons.maximize();
      el('plugin-html-fullscreen').title = I18n.t(full ? 'editor.pluginFullscreenExit' : 'editor.pluginFullscreen');
    });

    el('note-password-cancel').addEventListener('click', cancelPasswordPrompt);
    el('note-password-confirm').addEventListener('click', confirmPasswordPrompt);
    el('note-password-dlg').addEventListener('cancel', e => { e.preventDefault(); cancelPasswordPrompt(); }); // Esc
    el('note-password-hide-toggle').addEventListener('change', e => applyPasswordVisibility('note-password-input', e.target.checked));
    el('note-password-input').addEventListener('keydown', e => { if (e.key === 'Enter') confirmPasswordPrompt(); });

    el('encrypt-note-cancel').addEventListener('click', () => el('encrypt-note-dlg').close());
    el('encrypt-note-confirm').addEventListener('click', confirmEncrypt);
    el('encrypt-note-hide-toggle').addEventListener('change', e => {
      applyPasswordVisibility('encrypt-note-password', e.target.checked);
      applyPasswordVisibility('encrypt-note-confirm-password', e.target.checked);
    });

    el('decrypt-note-cancel').addEventListener('click', () => el('decrypt-note-dlg').close());
    el('decrypt-note-confirm').addEventListener('click', confirmDecrypt);

    const respond = val => {
      const resolve = _closeConfirmResolve;
      _closeConfirmResolve = null;
      el('close-confirm-dlg').close();
      if (resolve) resolve(val);
    };
    el('close-confirm-yes').addEventListener('click', () => respond('yes'));
    el('close-confirm-no').addEventListener('click', () => respond('no'));
    el('close-confirm-cancel').addEventListener('click', () => respond('cancel'));
    el('close-confirm-dlg').addEventListener('cancel', e => { e.preventDefault(); respond('cancel'); }); // Esc

    const respondExternal = val => {
      const resolve = _externalConflictResolve;
      _externalConflictResolve = null;
      el('external-conflict-dlg').close();
      if (resolve) resolve(val);
    };
    el('external-conflict-overwrite').addEventListener('click', () => respondExternal('overwrite'));
    el('external-conflict-reload').addEventListener('click', () => respondExternal('reload'));
    el('external-conflict-cancel').addEventListener('click', () => respondExternal('cancel'));
    el('external-conflict-dlg').addEventListener('cancel', e => { e.preventDefault(); respondExternal('cancel'); }); // Esc

    // Équivalent web de `LifecycleEventEffect(ON_RESUME)` — pas de notion de
    // "reprise d'app" dans un navigateur, le signal le plus proche est le
    // retour au focus de l'onglet/fenêtre.
    window.addEventListener('focus', checkExternalChangeOnResume);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkExternalChangeOnResume();
    });
  }

  // `requestClose`/`currentPath` exposés pour browser.js : quitter un dépôt
  // depuis le panneau épinglé doit respecter le même garde-fou "enregistrer
  // avant de quitter" que partout ailleurs (round 19), et chaque ligne de la
  // liste doit pouvoir savoir si elle correspond à la note actuellement
  // ouverte pour se surligner.
  function currentPath() {
    return _file ? _file.path : null;
  }

  /** Insère au curseur de la note ouverte (pas en aperçu). */
  function insertText(text) {
    if (!_previewMode && currentPath()) insertAtCursor(text);
  }

  return { init, open, openOther, requestClose, currentPath, isDistractionFree, hideFileListSidebar, syncOverlayMetrics, insertText, openPluginsManager };
})();
