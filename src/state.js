'use strict';
// In-memory application state (phase 1 scope — see PLAN.md section 8).
const State = {
  // Repositories registry, loaded from Storage at startup.
  repositories: [],        // [{id, name, dirHandle, webdav?, order, colorTag, permission}]
  activeRepositoryId: null,
  folderCounts: {},        // repositoryId -> Map(chemin 'a/b/' ('' = racine) -> nombre de notes, sous-dossiers compris)
  folderCountsAt: {},      // repositoryId -> date du dernier calcul (ms)

  // Active repository's *currently browsed folder* — root when dirStack has
  // one entry, a subfolder when deeper (phase 6 subfolder navigation,
  // generalizing writhdeck-web's dirStack/scanDir pattern to "whichever
  // repository is active" instead of a single optional watched folder).
  dirStack: [],            // [{name, handle, path}] root..current (path: '' at root, else 'sub/sub2/')
  dirSubdirs: [],          // [{name, handle, path}] subfolders of the current folder
  repoFiles: [],           // NoteFile[] of the current folder — {path, name, fileHandle, lastModified, size}

  // Favoris par note (round 28 Android) — Set<string> de clés
  // `${repositoryId}::${path}`, chargée depuis Storage au démarrage (voir
  // loadState ci-dessous). Globale (tous dépôts confondus), comme côté
  // Android.
  favorites: new Set(),

  settings: {
    // Comma/space-separated suffixes, same convention and default as
    // zettelium-android's AppSettings.noteExtensions (round 21).
    noteExtensions: 'txt, t2t, md',
    noteExtensionsFilterDisabled: false,

    // Zettelkasten (phase 5) — detection pattern (regex) vs. generation
    // format (token string) are deliberately distinct settings, same
    // reasoning as AppSettings.idPattern/idGenerationFormat: a regex isn't
    // reversible into a generator in general (see zettelkasten.js).
    idPattern: ZettelkastenLinks.DEFAULT_ID_REGEX.source,
    idGenerationFormat: ZettelkastenLinks.DEFAULT_ID_FORMAT,

    // Sort order for the file browser — 'name' | 'modified', same choice
    // and persistence as AppSettings.noteSortOrder (Android round 3).
    noteSortOrder: 'name',
    // Favoris en tête de la liste, quel que soit l'ordre ci-dessus (même réglage qu'Android).
    noteSortFavoritesFirst: false,

    // Theme (phase 6/9) — scheme name from schemes.js (SCHEMES/customSchemes)
    // + a tri-state mode ('system'|'light'|'dark', matching Android's
    // `ThemeMode` enum — round 9 unification, replaces the earlier plain
    // boolean `darkMode`), applied via applyTheme() in app.js.
    scheme: 'default',
    themeMode: 'system',

    // Langue de l'interface ('system'|'fr'|'en') — round 9, port de
    // `AppLanguage` (Android round 6). Appliquée par `I18n.apply()`
    // (i18n.js) ; 'system' résout la langue du navigateur au démarrage et à
    // chaque changement (`navigator.language`), retombant sur le français
    // si la langue système n'est pas supportée.
    language: 'system',
    // Au lancement : 'last_note' | 'last_repo' | 'home'.
    startupMode: 'last_note',
    // Onglets de notes ; désactivés, une seule note est retenue (tabs.js).
    tabsEnabled: true,
    // Images jointes (voir attachments.js), mêmes clés que les autres ports.
    listImages: false,
    imageLocation: 'note',
    imageNaming: 'original',
    imageMaxKb: 0,
    editorImagePreview: false,
    // Teinte des notes anciennes : interrupteur et seuils en jours.
    ageTint: true,
    ageDay1: 7,
    ageDay2: 30,
    ageDay3: 180,
    // 'txt2tags' ou 'markdown' : syntaxe écrite par le menu et interprétée à l'aperçu.
    markupPreference: 'txt2tags',
    // Table du balisage `custom` (voir txt2tags/custom.js) ; '' = valeurs par défaut.
    customSyntax: '',
    // Titre de la note liée devant un lien Zettelkasten, dans l'aperçu.
    previewLinkTitles: true,

    // Editor typography (phase 6, "sur le modèle de zettelium-android" —
    // SettingsScreen.kt's "Éditeur" section: font family/size, margins,
    // line spacing). Applied via applyEditorTypography() in app.js. Font
    // family values are real CSS stacks (see settings.js's EDITOR_FONTS) —
    // Android's own list is generic *Android* type-face aliases
    // ("sans-serif-condensed" etc.), which don't mean anything in CSS, so
    // adapted rather than copied verbatim.
    editorFontFamily: 'monospace',
    editorFontSize: 16,
    editorMarginX: 40,
    editorMarginY: 24,
    editorLineSpacing: 1.5,

    // Facteur de grossissement des marges en mode sans distraction (round
    // 25, demande explicite : "un champ où on indique facteur n
    // grossissement de la marge") — multiplie `editorMarginX`/`editorMarginY`
    // UNIQUEMENT pendant que `Editor._distractionFree` est actif (voir
    // `applyEditorTypography()` dans app.js, seul endroit qui lit ce
    // réglage) ; les marges normales de l'éditeur restent inchangées en
    // dehors de ce mode. 1 = pas de grossissement (comportement historique).
    distractionFreeMarginFactor: 1,

    // Sauvegarde automatique (round 10) — porté d'`AppSettings
    // .autosaveEnabled` : désactivée par défaut ("cela sauvegarde
    // régulièrement... n'est pas souhaité", décision explicite Android
    // round 3), reste un réglage disponible pour qui la veut. Voir
    // editor.js `scheduleAutosave()` pour le mécanisme (debounce 2s, même
    // durée qu'Android).
    autosaveEnabled: false,

    // Table des matières en panneau latéral (round 11), sur le modèle de
    // writhdeck-web (`toc.js`) — désactivé par défaut, conserve le
    // comportement historique (fenêtre modale `<dialog>`) tant qu'on ne
    // l'active pas explicitement. Le panneau reste ouvert après un clic
    // sur un titre (persistant), jusqu'à fermeture explicite (round 12 :
    // le mode "épingle" a été retiré, jugé redondant avec le bouton "✕").
    tocSidebarMode: false,

    // Liste des fichiers épinglée à gauche de l'éditeur (round 19), sur le
    // même principe que tocSidebarMode ci-dessus — désactivé par défaut.
    // Contrairement au panneau TOC, ne s'active qu'à l'ouverture d'une
    // note (voir editor.js `open()`/`close()` et la classe body
    // `sticky-workspace-active`), pas dès l'entrée dans un dépôt.
    fileListSidebarMode: false,
    // Largeur du panneau ci-dessus (round 19bis, retour utilisateur :
    // "pouvoir modifier la taille... même si c'est plus petit que la
    // longueur du titre de la plus longue note") — glissée à la souris via
    // #file-list-sidebar-resizer, pas de plancher lié au contenu
    // (`.file-item-name`/`.file-item-meta` tronquent déjà avec une
    // ellipse). Bornes en dur dans browser.js (FILE_LIST_SIDEBAR_MIN/MAX),
    // pas de champ Réglages dédié — le glisser-déposer suffit.
    fileListSidebarWidth: 320,

    // Titres agrandis dans l'éditeur (round 20bis, retour utilisateur) —
    // activé par défaut (comportement historique inchangé), réglage
    // permettant de désactiver l'agrandissement (`.hl-h1`..`.hl-h4`, voir
    // style.css `.heading-sizes`) tout en gardant la couleur des titres
    // (`.hl-heading`, jamais conditionnée par ce réglage). Cause racine
    // des bugs de curseur/sélection décalés (rounds 13/20/20bis) : un
    // agrandissement désactivé les élimine à la source plutôt que de
    // continuer à les corriger un par un à chaque nouvelle manifestation.
    headingSizesEnabled: true,

    // CSS de la prévisualisation (#ed-preview), éditable depuis Réglages >
    // Aperçu (round 25, demande explicite : "expose également le CSS
    // utilisé pour la prévisualisation et permet de l'éditer à sa guise").
    // Chaîne vide = pas de personnalisation, on retombe sur
    // `PreviewStyle.DEFAULT_CSS` (voir app.js `applyPreviewCss()`) — jamais
    // les deux mélangés (l'un OU l'autre est injecté, pas une fusion).
    // Volontairement absent de l'export durable `zettelium.ini` (voir
    // ini.js) : du CSS multi-lignes ne survivrait pas au format `clé =
    // valeur`, même raisonnement que `favorites`/`cursors`/`colorTag`
    // (IndexedDB seul).
    previewCustomCss: '',

    // Dépôt dont le sous-dossier `plugins/` est proposé en plus de celui du
    // dépôt courant (`Editor.openPluginsDialog`) — évite de dupliquer un
    // greffon dans chaque dépôt, même réglage que zettelium-android
    // (`AppSettings.globalPluginsRepositoryId`). `null` = aucun dépôt
    // désigné. Un `id` de dépôt est un UUID généré à l'ajout
    // (`crypto.randomUUID()`, `addRepository`) qui ne survivrait pas à une
    // purge/ré-ajout — volontairement absent de l'export durable
    // `zettelium.ini`, IndexedDB seul, même raisonnement que `colorTag`.
    globalPluginsRepositoryId: null,

    // Noms de fichier (`.js`) des greffons désactivés : restent installés mais disparaissent
    // du menu "Greffons" (voir `Editor.openPluginsDialog`) - même réglage qu'Android
    // (`AppSettings.disabledPlugins`). Par nom de fichier, donc valable pour tous les dépôts ;
    // IndexedDB seul, hors de l'export `zettelium.ini`.
    disabledPlugins: [],

    // Ordre choisi des greffons (noms de fichier) et puce de couleur par greffon (nom de fichier -> hex) ;
    // IndexedDB seul. Un greffon absent de la liste d'ordre vient après les autres, par nom.
    pluginOrder: [],
    pluginColors: {},
    // Greffons (noms de fichier) appliqués au contenu d'une nouvelle note ; IndexedDB seul.

    // Recherche (nom/contenu/tag) sensible à la casse ET aux accents si `true` — par
    // défaut `false` (insensible : "depart" trouve "départ"), voir `Browser.foldForSearch`.
    searchAccentSensitive: false
  }
};

// Fichier de config durable (phase 6) — écrit dans le dépôt *primaire*
// (le premier par ordre d'affichage), pour survivre à une purge des
// données du navigateur qui viderait IndexedDB : les permissions File
// System Access sont de toute façon TOUJOURS révoquées dans ce cas
// (contrainte de la plateforme, non contournable, même limite qu'Android)
// — mais le fichier lui-même reste sur le disque réel de l'utilisateur, et
// peut donc être retrouvé et proposé en restauration dès que ce même
// dossier est ré-ajouté comme dépôt (voir maybeRestoreDurableConfig, appelé
// depuis repositories.js). Ne recrée jamais de dépôt automatiquement à
// partir de la liste "known" qu'il contient : un nom retrouvé sans
// permission FSA valide serait inutilisable, c'est purement informatif.
const DURABLE_CONFIG_FILENAME = 'zettelium.ini';
let _durableExportTimer = null;

function primaryRepository() {
  return State.repositories.length ? State.repositories[0] : null; // déjà trié par `order`
}

// Débounce 500 ms : plusieurs réglages peuvent changer coup sur coup (ex.
// frappe dans un champ Réglages) — même raisonnement qu'Android
// (AppSettings.scheduleDurableExport), qui a dû corriger un bug réel de
// fichiers dupliqués (`zettelium (1).ini`, etc.) causé par plusieurs
// écritures concurrentes sans debounce ni verrou.
function scheduleDurableExport() {
  if (_durableExportTimer) clearTimeout(_durableExportTimer);
  _durableExportTimer = setTimeout(writeDurableConfig, 500);
}

async function writeDurableConfig() {
  const repo = primaryRepository();
  if (!repo) return;
  const text = INI.stringify(State.settings, State.repositories.map(r => r.name));
  try {
    const handle = await repo.dirHandle.getFileHandle(DURABLE_CONFIG_FILENAME, { create: true });
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
  } catch (e) {
    console.error('Échec de l\'écriture de la config durable', e);
  }
}

// Appelé après l'ajout d'un nouveau dépôt (repositories.js) : si ce dossier
// contient déjà un `zettelium.ini` (typiquement une reconnexion après une
// purge des données du navigateur), propose de restaurer les réglages.
async function maybeRestoreDurableConfig(repo) {
  let handle;
  try {
    handle = await repo.dirHandle.getFileHandle(DURABLE_CONFIG_FILENAME);
  } catch (_) {
    return; // pas de fichier de config ici, rien à faire
  }
  let text;
  try {
    text = await (await handle.getFile()).text();
  } catch (e) {
    console.error('Échec de lecture de la config durable', e);
    return;
  }
  const { settings, knownRepositories } = INI.parse(text);
  if (!Object.keys(settings).length) return;

  const knownHint = knownRepositories.length
    ? I18n.t('repo.restoreConfigKnownHint', { names: knownRepositories.join(', ') })
    : '';
  const restore = confirm(I18n.t('repo.restoreConfigFound') + knownHint);
  if (!restore) return;

  Object.assign(State.settings, settings);
  await Promise.all([
    setNoteExtensions(State.settings.noteExtensions),
    setNoteExtensionsFilterDisabled(State.settings.noteExtensionsFilterDisabled),
    setNoteSortOrder(State.settings.noteSortOrder),
    setNoteSortFavoritesFirst(State.settings.noteSortFavoritesFirst),
    setIdPattern(State.settings.idPattern),
    setIdGenerationFormat(State.settings.idGenerationFormat),
    setScheme(State.settings.scheme),
    setThemeMode(State.settings.themeMode),
    setLanguage(State.settings.language),
    setStartupMode(State.settings.startupMode),
    setTabsEnabled(State.settings.tabsEnabled),
    ...['listImages', 'imageLocation', 'imageNaming', 'imageMaxKb', 'editorImagePreview', 'ageTint', 'ageDay1', 'ageDay2', 'ageDay3'].map(k => setImageSetting(k, State.settings[k])),
    setMarkupPreference(State.settings.markupPreference),
    setCustomSyntax(State.settings.customSyntax),
    setPreviewLinkTitles(State.settings.previewLinkTitles),
    setEditorFontFamily(State.settings.editorFontFamily),
    setEditorFontSize(State.settings.editorFontSize),
    setEditorMarginX(State.settings.editorMarginX),
    setEditorMarginY(State.settings.editorMarginY),
    setEditorLineSpacing(State.settings.editorLineSpacing),
    setAutosaveEnabled(State.settings.autosaveEnabled),
    setTocSidebarMode(State.settings.tocSidebarMode),
    setFileListSidebarMode(State.settings.fileListSidebarMode),
    setFileListSidebarWidth(State.settings.fileListSidebarWidth),
    setHeadingSizesEnabled(State.settings.headingSizesEnabled),
    setDistractionFreeMarginFactor(State.settings.distractionFreeMarginFactor),
    setSearchAccentSensitive(State.settings.searchAccentSensitive)
  ]);
}

function noteExtensionsList() {
  const raw = State.settings.noteExtensions || '';
  const list = raw.split(/[,\s]+/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)
    .map(ext => ext.startsWith('.') ? ext : '.' + ext);
  // Never filter out every file silently if the user empties the field by
  // mistake — same guard as the Android port.
  return list.length ? list : ['.txt', '.t2t', '.md'];
}

function activeRepository() {
  return State.repositories.find(r => r.id === State.activeRepositoryId) || null;
}

async function loadState() {
  const [repos, noteExtensions, filterDisabled, idPattern, idGenerationFormat, noteSortOrder, scheme, themeMode,
    language, editorFontFamily, editorFontSize, editorMarginX, editorMarginY, editorLineSpacing, autosaveEnabled,
    tocSidebarMode, fileListSidebarMode, fileListSidebarWidth, headingSizesEnabled, distractionFreeMarginFactor,
    previewCustomCss, globalPluginsRepositoryId, searchAccentSensitive, disabledPlugins, pluginOrder, pluginColors] = await Promise.all([
    Storage.getAllRepositories(),
    Storage.getMeta('noteExtensions'),
    Storage.getMeta('noteExtensionsFilterDisabled'),
    Storage.getMeta('idPattern'),
    Storage.getMeta('idGenerationFormat'),
    Storage.getMeta('noteSortOrder'),
    Storage.getMeta('scheme'),
    Storage.getMeta('themeMode'),
    Storage.getMeta('language'),
    Storage.getMeta('editorFontFamily'),
    Storage.getMeta('editorFontSize'),
    Storage.getMeta('editorMarginX'),
    Storage.getMeta('editorMarginY'),
    Storage.getMeta('editorLineSpacing'),
    Storage.getMeta('autosaveEnabled'),
    Storage.getMeta('tocSidebarMode'),
    Storage.getMeta('fileListSidebarMode'),
    Storage.getMeta('fileListSidebarWidth'),
    Storage.getMeta('headingSizesEnabled'),
    Storage.getMeta('distractionFreeMarginFactor'),
    Storage.getMeta('previewCustomCss'),
    Storage.getMeta('globalPluginsRepositoryId'),
    Storage.getMeta('searchAccentSensitive'),
    Storage.getMeta('disabledPlugins'),
    Storage.getMeta('pluginOrder'),
    Storage.getMeta('pluginColors')
  ]);
  State.repositories = (repos || []).sort((a, b) => a.order - b.order);
  for (const repo of State.repositories) {
    if (repo.webdav) repo.dirHandle = WebDav.createRootHandle(repo.webdav);
  }
  State.favorites = new Set(await Storage.getAllFavorites());
  State.settings.noteSortFavoritesFirst = (await Storage.getMeta('noteSortFavoritesFirst')) === true;
  State.settings.startupMode = (await Storage.getMeta('startupMode')) || 'last_note';
  State.settings.tabsEnabled = (await Storage.getMeta('tabsEnabled')) !== false;
  State.settings.listImages = (await Storage.getMeta('listImages')) === true;
  State.settings.imageLocation = (await Storage.getMeta('imageLocation')) || 'note';
  State.settings.imageNaming = (await Storage.getMeta('imageNaming')) || 'original';
  State.settings.imageMaxKb = (await Storage.getMeta('imageMaxKb')) || 0;
  State.settings.ageTint = (await Storage.getMeta('ageTint')) !== false;
  for (const [k, d] of [['ageDay1', 7], ['ageDay2', 30], ['ageDay3', 180]]) {
    const v = await Storage.getMeta(k);
    State.settings[k] = Number.isInteger(v) && v >= 0 ? v : d;
  }
  State.settings.editorImagePreview = (await Storage.getMeta('editorImagePreview')) === true;
  State.settings.markupPreference = (await Storage.getMeta('markupPreference')) || 'txt2tags';
  State.settings.customSyntax = (await Storage.getMeta('customSyntax')) || '';
  applyCustomSyntax();
  State.settings.previewLinkTitles = (await Storage.getMeta('previewLinkTitles')) !== false;
  if (noteExtensions !== undefined) State.settings.noteExtensions = noteExtensions;
  if (filterDisabled !== undefined) State.settings.noteExtensionsFilterDisabled = filterDisabled;
  // .trim() on load (not just on write) — a leading/trailing space in a
  // mobile-style text field is invisible but makes the pattern silently
  // match nothing (real bug already hit on Android, round 12ter).
  if (idPattern !== undefined) State.settings.idPattern = idPattern.trim();
  if (idGenerationFormat !== undefined) State.settings.idGenerationFormat = idGenerationFormat.trim();
  if (noteSortOrder !== undefined) State.settings.noteSortOrder = noteSortOrder;
  if (scheme !== undefined) State.settings.scheme = scheme;
  if (themeMode !== undefined) State.settings.themeMode = themeMode;
  if (language !== undefined) State.settings.language = language;
  if (editorFontFamily !== undefined) State.settings.editorFontFamily = editorFontFamily;
  if (editorFontSize !== undefined) State.settings.editorFontSize = editorFontSize;
  if (editorMarginX !== undefined) State.settings.editorMarginX = editorMarginX;
  if (editorMarginY !== undefined) State.settings.editorMarginY = editorMarginY;
  if (editorLineSpacing !== undefined) State.settings.editorLineSpacing = editorLineSpacing;
  if (autosaveEnabled !== undefined) State.settings.autosaveEnabled = autosaveEnabled;
  if (tocSidebarMode !== undefined) State.settings.tocSidebarMode = tocSidebarMode;
  if (fileListSidebarMode !== undefined) State.settings.fileListSidebarMode = fileListSidebarMode;
  if (fileListSidebarWidth !== undefined) State.settings.fileListSidebarWidth = fileListSidebarWidth;
  if (headingSizesEnabled !== undefined) State.settings.headingSizesEnabled = headingSizesEnabled;
  if (distractionFreeMarginFactor !== undefined) State.settings.distractionFreeMarginFactor = distractionFreeMarginFactor;
  if (previewCustomCss !== undefined) State.settings.previewCustomCss = previewCustomCss;
  if (globalPluginsRepositoryId !== undefined) State.settings.globalPluginsRepositoryId = globalPluginsRepositoryId;
  if (searchAccentSensitive !== undefined) State.settings.searchAccentSensitive = searchAccentSensitive;
  if (Array.isArray(disabledPlugins)) State.settings.disabledPlugins = disabledPlugins;
  if (Array.isArray(pluginOrder)) State.settings.pluginOrder = pluginOrder;
  if (pluginColors && typeof pluginColors === 'object') State.settings.pluginColors = pluginColors;

  // Re-verify permission on every repository without prompting — a prompt
  // requires a user gesture, done on demand via reauthorizeRepository().
  await Promise.all(State.repositories.map(async repo => {
    repo.permission = await FSA.queryPermission(repo.dirHandle);
  }));
}

// `webdav` ({baseUrl, user, folder}) pour un dépôt Nextcloud, absent sinon.
async function addRepository(dirHandle, webdav) {
  const repo = {
    id: crypto.randomUUID(),
    name: dirHandle.name,
    dirHandle,
    ...(webdav ? { webdav } : {}),
    order: State.repositories.length,
    colorTag: null,
    includeExtensionInLinks: false, // Repository.includeExtensionInLinks (Android) — per-repo, see zettelkasten.js
    permission: 'granted' // just picked, permission was just granted by the browser
  };
  State.repositories.push(repo);
  await Storage.putRepository(repo);
  scheduleDurableExport(); // the "known repositories" list changed
  return repo;
}

async function setIncludeExtensionInLinks(repo, value) {
  repo.includeExtensionInLinks = value;
  await Storage.putRepository(repo);
}

// Couleur d'identification par dépôt (round 22, port de
// zettelium-android's RepositoryColorTag.kt) — palette fixe (pas de
// sélecteur RVB complet), mêmes 8 teintes que la version Android pour une
// identité visuelle cohérente entre les deux plateformes. `colorTag` (hex
// ou `null`) déjà présent dans le modèle `Repository` depuis la phase 1
// (`addRepository`), jamais exposé à l'utilisateur jusqu'ici.
const REPOSITORY_COLOR_SWATCHES = [
  '#E57373', '#F0A868', '#DBC257', '#81C784',
  '#4FC3F7', '#7986CB', '#BA68C8', '#A1887F',
];

// Noir ou blanc selon la luminance relative (sRGB) de `hex` — reste lisible
// sur une couleur de dépôt arbitraire (port de RepositoryColorTag.kt's
// `readableTextColor`, même formule que Compose's `Color.luminance()`).
function readableTextColor(hex) {
  const channel = i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.5 ? '#000000' : '#ffffff';
}

// Pas de `scheduleDurableExport()` ici — `colorTag`, comme le reste du
// modèle `Repository`, vit uniquement en IndexedDB (même choix qu'Android :
// un champ Room, jamais exporté dans `zettelium_state.json`/`zettelium.ini`).
async function setColorTag(repo, colorTag) {
  repo.colorTag = colorTag;
  await Storage.putRepository(repo);
}

// Renomme un dépôt (juste son nom d'affichage, `dirHandle` inchangé) — porté
// de BrowserViewModel.renameRepository (Android, round 4 côté web /
// "Options du dépôt"). `State.dirStack[0].name` est capturé une seule fois
// au moment du scan (`scanActiveRepo`), pas relu dynamiquement depuis
// `repo.name` — sans cette mise à jour, le fil d'Ariane du navigateur
// afficherait l'ancien nom jusqu'au prochain changement de dossier.
async function renameRepository(repo, newName) {
  const trimmed = newName.trim();
  if (!trimmed || trimmed === repo.name) return;
  repo.name = trimmed;
  await Storage.putRepository(repo);
  if (State.dirStack.length) State.dirStack[0].name = trimmed;
  scheduleDurableExport();
}

async function removeRepository(id) {
  State.repositories = State.repositories.filter(r => r.id !== id);
  await Storage.deleteRepository(id);
  if (State.activeRepositoryId === id) State.activeRepositoryId = null;
  scheduleDurableExport(); // the "known repositories" list changed (and possibly the primary repo itself)
}

async function reauthorizeRepository(repo) {
  repo.permission = await FSA.requestPermission(repo.dirHandle);
  return repo.permission;
}

async function moveRepository(id, direction) {
  const idx = State.repositories.findIndex(r => r.id === id);
  const swapIdx = idx + direction;
  if (idx < 0 || swapIdx < 0 || swapIdx >= State.repositories.length) return;
  [State.repositories[idx], State.repositories[swapIdx]] =
    [State.repositories[swapIdx], State.repositories[idx]];
  State.repositories.forEach((r, i) => { r.order = i; });
  await Promise.all(State.repositories.map(r => Storage.putRepository(r)));
  scheduleDurableExport(); // reordering can change which repository is "primary" (order 0)
}

function resetDirStack() {
  State.dirStack = [];
  State.dirSubdirs = [];
  State.repoFiles = [];
}

function currentDirHandle() {
  return State.dirStack.length ? State.dirStack[State.dirStack.length - 1].handle : null;
}

function currentDirPath() {
  return State.dirStack.length ? State.dirStack[State.dirStack.length - 1].path : '';
}

// Descends into a subfolder listed in `State.dirSubdirs` and rescans.
async function dirEnter(subdir) {
  State.dirStack.push(subdir);
  await scanActiveRepo();
}

// Goes up one folder (no-op at the root, returns false) and rescans.
async function dirUp() {
  if (State.dirStack.length <= 1) return false;
  State.dirStack.pop();
  await scanActiveRepo();
  return true;
}

// Recalcule en arrière-plan le nombre de notes par dossier d'un dépôt (voir
// FSA.countNotes). Un calcul à la fois par dépôt ; prévient les écrans via
// l'évènement `foldercounts:updated` pour qu'ils mettent leurs compteurs à jour.
const _folderCountsRunning = new Map();
function refreshFolderCounts(repo) {
  if (_folderCountsRunning.has(repo.id)) return _folderCountsRunning.get(repo.id);
  const job = (async () => {
    try {
      State.folderCounts[repo.id] = await FSA.countNotes(
        repo.dirHandle, noteExtensionsList(), State.settings.noteExtensionsFilterDisabled);
    } catch (e) {
      console.error('Échec du comptage des notes', e);
    } finally {
      State.folderCountsAt[repo.id] = Date.now(); // aussi en cas d'échec : pas de nouvel essai à chaque rendu
      _folderCountsRunning.delete(repo.id);
      document.dispatchEvent(new CustomEvent('foldercounts:updated'));
    }
  })();
  _folderCountsRunning.set(repo.id, job);
  return job;
}

// Nombre de notes sous `path` ('' = tout le dépôt), `undefined` tant que pas calculé.
function folderCount(repositoryId, path) {
  const counts = State.folderCounts[repositoryId];
  return counts ? counts.get(path) : undefined;
}

async function scanActiveRepo() {
  const repo = activeRepository();
  if (!repo) { resetDirStack(); return; }
  if (!State.dirStack.length) State.dirStack = [{ name: repo.name, handle: repo.dirHandle, path: '' }];
  const { files, subdirs, images } = await FSA.listChildren(
    currentDirHandle(), noteExtensionsList(), State.settings.noteExtensionsFilterDisabled, currentDirPath());
  State.repoFiles = files;
  State.dirSubdirs = subdirs;
  State.repoImages = images;
}

async function setNoteExtensions(value) {
  State.settings.noteExtensions = value;
  await Storage.setMeta('noteExtensions', value);
  scheduleDurableExport();
}

async function setNoteExtensionsFilterDisabled(value) {
  State.settings.noteExtensionsFilterDisabled = value;
  await Storage.setMeta('noteExtensionsFilterDisabled', value);
  scheduleDurableExport();
}

// Changing the detection pattern invalidates every repository's index (a
// note indexed under the old pattern may keep a stale/null zkId until its
// file happens to change) — Index.indexRepository() compares against the
// pattern it last indexed with and forces a full pass on mismatch, mirroring
// AppSettings.needsIdPatternReindex/markIdPatternIndexed (Android rounds
// 12/12bis). No explicit "force reindex" call needed here: it's a passive
// comparison the indexer makes on its own next run.
async function setIdPattern(value) {
  State.settings.idPattern = value.trim();
  await Storage.setMeta('idPattern', State.settings.idPattern);
  scheduleDurableExport();
}

async function setIdGenerationFormat(value) {
  State.settings.idGenerationFormat = value.trim();
  await Storage.setMeta('idGenerationFormat', State.settings.idGenerationFormat);
  scheduleDurableExport();
}

async function setNoteSortFavoritesFirst(value) {
  State.settings.noteSortFavoritesFirst = !!value;
  await Storage.setMeta('noteSortFavoritesFirst', State.settings.noteSortFavoritesFirst);
  scheduleDurableExport();
}

async function setNoteSortOrder(value) {
  State.settings.noteSortOrder = value;
  await Storage.setMeta('noteSortOrder', value);
  scheduleDurableExport();
}

async function setScheme(value) {
  State.settings.scheme = value;
  await Storage.setMeta('scheme', value);
  applyTheme(State.settings.scheme, State.settings.themeMode);
  scheduleDurableExport();
}

async function setThemeMode(value) {
  State.settings.themeMode = value;
  await Storage.setMeta('themeMode', value);
  applyTheme(State.settings.scheme, State.settings.themeMode);
  scheduleDurableExport();
}

async function setStartupMode(value) {
  State.settings.startupMode = value;
  await Storage.setMeta('startupMode', value);
  scheduleDurableExport();
}

function applyCustomSyntax() {
  CustomSyntax.set(State.settings.markupPreference === 'custom' ? CustomSyntax.decode(State.settings.customSyntax) : null);
}

async function setCustomSyntax(value) {
  State.settings.customSyntax = value;
  await Storage.setMeta('customSyntax', value);
  applyCustomSyntax();
  document.dispatchEvent(new Event('markup:change'));
  scheduleDurableExport();
}

async function setMarkupPreference(value) {
  State.settings.markupPreference = value;
  await Storage.setMeta('markupPreference', value);
  applyCustomSyntax();
  document.dispatchEvent(new Event('markup:change'));
  scheduleDurableExport();
}

async function setPreviewLinkTitles(value) {
  State.settings.previewLinkTitles = value;
  await Storage.setMeta('previewLinkTitles', value);
  document.dispatchEvent(new Event('markup:change'));
  scheduleDurableExport();
}

async function setImageSetting(key, value) {
  State.settings[key] = value;
  await Storage.setMeta(key, value);
  if (key.startsWith('age')) document.dispatchEvent(new Event('agetint:change'));
  scheduleDurableExport();
}

async function setTabsEnabled(value) {
  State.settings.tabsEnabled = value;
  await Storage.setMeta('tabsEnabled', value);
  document.dispatchEvent(new Event('tabs:change'));
  scheduleDurableExport();
}

async function setLanguage(value) {
  State.settings.language = value;
  await Storage.setMeta('language', value);
  I18n.apply();
  scheduleDurableExport();
}

async function setEditorFontFamily(value) {
  State.settings.editorFontFamily = value;
  await Storage.setMeta('editorFontFamily', value);
  applyEditorTypography();
  scheduleDurableExport();
}

async function setEditorFontSize(value) {
  State.settings.editorFontSize = value;
  await Storage.setMeta('editorFontSize', value);
  applyEditorTypography();
  scheduleDurableExport();
}

async function setEditorMarginX(value) {
  State.settings.editorMarginX = value;
  await Storage.setMeta('editorMarginX', value);
  applyEditorTypography();
  scheduleDurableExport();
}

async function setEditorMarginY(value) {
  State.settings.editorMarginY = value;
  await Storage.setMeta('editorMarginY', value);
  applyEditorTypography();
  scheduleDurableExport();
}

async function setEditorLineSpacing(value) {
  State.settings.editorLineSpacing = value;
  await Storage.setMeta('editorLineSpacing', value);
  applyEditorTypography();
  scheduleDurableExport();
}

async function setAutosaveEnabled(value) {
  State.settings.autosaveEnabled = value;
  await Storage.setMeta('autosaveEnabled', value);
  scheduleDurableExport();
}

async function setTocSidebarMode(value) {
  State.settings.tocSidebarMode = value;
  await Storage.setMeta('tocSidebarMode', value);
  scheduleDurableExport();
}

async function setFileListSidebarMode(value) {
  State.settings.fileListSidebarMode = value;
  await Storage.setMeta('fileListSidebarMode', value);
  scheduleDurableExport();
}

async function setFileListSidebarWidth(value) {
  State.settings.fileListSidebarWidth = value;
  await Storage.setMeta('fileListSidebarWidth', value);
  applyFileListSidebarWidth();
  scheduleDurableExport();
}

async function setHeadingSizesEnabled(value) {
  State.settings.headingSizesEnabled = value;
  await Storage.setMeta('headingSizesEnabled', value);
  document.documentElement.classList.toggle('heading-sizes', value);
  scheduleDurableExport();
}

async function setDistractionFreeMarginFactor(value) {
  State.settings.distractionFreeMarginFactor = value;
  await Storage.setMeta('distractionFreeMarginFactor', value);
  applyEditorTypography(); // no-op visuellement si le mode sans distraction n'est pas actif
  scheduleDurableExport();
}

// Pas de scheduleDurableExport() ici — voir le commentaire sur
// `previewCustomCss` plus haut, volontairement absent de l'export .ini.
async function setPreviewCustomCss(value) {
  State.settings.previewCustomCss = value;
  await Storage.setMeta('previewCustomCss', value);
  applyPreviewCss();
}

// Pas de scheduleDurableExport() ici — voir le commentaire sur
// `globalPluginsRepositoryId` plus haut, volontairement absent de l'export .ini.
async function setGlobalPluginsRepositoryId(value) {
  State.settings.globalPluginsRepositoryId = value;
  await Storage.setMeta('globalPluginsRepositoryId', value);
}

async function setPluginDisabled(fileName, disabled) {
  const current = new Set(State.settings.disabledPlugins);
  if (disabled) current.add(fileName); else current.delete(fileName);
  State.settings.disabledPlugins = [...current];
  await Storage.setMeta('disabledPlugins', State.settings.disabledPlugins);
}

async function setPluginOrder(order) {
  State.settings.pluginOrder = order;
  await Storage.setMeta('pluginOrder', order);
}

// `hex` null = pas de puce.
async function setPluginColor(fileName, hex) {
  const colors = { ...State.settings.pluginColors };
  if (hex) colors[fileName] = hex; else delete colors[fileName];
  State.settings.pluginColors = colors;
  await Storage.setMeta('pluginColors', colors);
}

// Greffon retiré : ses réglages aussi, une réinstallation repart à zéro.
async function forgetPlugin(fileName) {
  await setPluginDisabled(fileName, false);
  await setPluginOrder(State.settings.pluginOrder.filter(n => n !== fileName));
  await setPluginColor(fileName, null);
}

async function setSearchAccentSensitive(value) {
  State.settings.searchAccentSensitive = value;
  await Storage.setMeta('searchAccentSensitive', value);
  scheduleDurableExport();
}

// --- Favoris (round 28 Android) ---------------------------------------------

function favoriteKey(repositoryId, path) {
  return `${repositoryId}::${path}`;
}

function isFavorite(repositoryId, path) {
  return State.favorites.has(favoriteKey(repositoryId, path));
}

async function toggleFavorite(repositoryId, path) {
  await reloadFavorites(repositoryId);
  const key = favoriteKey(repositoryId, path);
  if (State.favorites.has(key)) {
    State.favorites.delete(key);
    await Storage.deleteFavorite(key);
  } else {
    State.favorites.add(key);
    await Storage.putFavorite(key);
  }
  await writeFavoritesFile(repositoryId);
}

// --- Favoris partagés : `zettelium.json` à la racine de chaque dépôt ------
// Source de vérité entre plateformes (chemins relatifs) ; IndexedDB n'en est
// que le cache. Les clés inconnues du fichier sont conservées à la réécriture.
const REPO_SETTINGS_FILENAME = 'zettelium.json';

async function readRepoSettingsFile(repo) {
  try {
    const handle = await repo.dirHandle.getFileHandle(REPO_SETTINGS_FILENAME);
    const data = JSON.parse(await (await handle.getFile()).text());
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch (_) {
    return null;
  }
}

async function reloadFavorites(repositoryId) {
  const repo = State.repositories.find(r => r.id === repositoryId);
  if (!repo || !repo.dirHandle) return;
  const data = await readRepoSettingsFile(repo);
  const prefix = `${repositoryId}::`;
  if (!data || !Array.isArray(data.favorites)) {
    if ([...State.favorites].some(k => k.startsWith(prefix))) await writeFavoritesFile(repositoryId);
    return;
  }
  const fromFile = new Set(data.favorites.filter(p => typeof p === 'string').map(p => prefix + p));
  for (const k of [...State.favorites]) {
    if (k.startsWith(prefix) && !fromFile.has(k)) {
      State.favorites.delete(k);
      await Storage.deleteFavorite(k);
    }
  }
  for (const k of fromFile) {
    if (!State.favorites.has(k)) {
      State.favorites.add(k);
      await Storage.putFavorite(k);
    }
  }
}

async function reloadAllFavorites() {
  for (const repo of State.repositories) await reloadFavorites(repo.id);
}

async function writeFavoritesFile(repositoryId) {
  const repo = State.repositories.find(r => r.id === repositoryId);
  if (!repo || !repo.dirHandle) return;
  const prefix = `${repositoryId}::`;
  const paths = [...State.favorites].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).sort();
  let existing = null;
  try {
    await repo.dirHandle.getFileHandle(REPO_SETTINGS_FILENAME);
    existing = await readRepoSettingsFile(repo);
    if (!existing) return; // fichier illisible : ne jamais l'écraser
  } catch (_) {
    if (!paths.length) return; // rien à écrire et pas de fichier
  }
  const data = Object.assign({}, existing || {}, { version: 1, favorites: paths });
  try {
    const handle = await repo.dirHandle.getFileHandle(REPO_SETTINGS_FILENAME, { create: true });
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify(data, null, 2) + '\n');
    await writable.close();
  } catch (e) {
    console.error('Échec de l\'écriture de zettelium.json', e);
  }
}

// Écrit une clé de `zettelium.json` (créé au besoin) en gardant les autres ; `false` si le
// fichier est illisible (jamais écrasé) ou si l'écriture échoue.
async function writeRepoSettingsKey(repo, key, value) {
  let existing = null;
  try {
    await repo.dirHandle.getFileHandle(REPO_SETTINGS_FILENAME);
    existing = await readRepoSettingsFile(repo);
    if (!existing) return false;
  } catch (_) { /* pas encore de fichier */ }
  const data = Object.assign({}, existing || {}, { version: 1, [key]: value });
  try {
    const handle = await repo.dirHandle.getFileHandle(REPO_SETTINGS_FILENAME, { create: true });
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify(data, null, 2) + '\n');
    await writable.close();
    return true;
  } catch (e) {
    console.error('Échec de l\'écriture de zettelium.json', e);
    return false;
  }
}

// L'URI (ici : la clé `repositoryId::path`) change au renommage/déplacement
// d'une note — même piège que les backlinks Zettelkasten (clés par chemin,
// pas par identité stable) : sans transfert explicite, un favori
// "disparaîtrait" silencieusement. Appelé aux points qui changent déjà le
// chemin d'une note existante (browser.js, editor.js) ; no-op si la note
// n'était pas favorite. Une note DUPLIQUÉE ne reprend pas le favori de
// l'originale (décision volontaire, même choix qu'Android) — pas de rekey
// pour une duplication, seulement pour un vrai renommage/déplacement.
async function rekeyFavorite(oldRepositoryId, oldPath, newRepositoryId, newPath) {
  Tabs.rekey(oldRepositoryId, oldPath, newRepositoryId, newPath);
  const oldKey = favoriteKey(oldRepositoryId, oldPath);
  if (!State.favorites.has(oldKey)) return;
  State.favorites.delete(oldKey);
  await Storage.deleteFavorite(oldKey);
  const newKey = favoriteKey(newRepositoryId, newPath);
  State.favorites.add(newKey);
  await Storage.putFavorite(newKey);
  await writeFavoritesFile(oldRepositoryId);
  if (newRepositoryId !== oldRepositoryId) await writeFavoritesFile(newRepositoryId);
}

async function removeFavorite(repositoryId, path) {
  Tabs.removePath(repositoryId, path);
  const key = favoriteKey(repositoryId, path);
  if (!State.favorites.has(key)) return;
  State.favorites.delete(key);
  await Storage.deleteFavorite(key);
  await writeFavoritesFile(repositoryId);
}
