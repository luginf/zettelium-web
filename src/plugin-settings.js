'use strict';
// Réglages des greffons stockés dans `zettelium.json` (clé `plugins`) du dépôt "maison" des
// greffons : le dépôt de greffons partagés s'il est désigné, sinon le dépôt courant. Ils
// suivent ainsi le dépôt d'une plateforme à l'autre.
//
//   "plugins": {
//     "startup":  ["a.js"],                        // lancés au démarrage de l'appli
//     "onCreate": ["reference-template.js"],       // appliqués à la création d'une note
//     "options":  {"reference-template.js": {"active": "txt2tags"}}
//   }
const PluginSettings = (() => {
  const KEY = 'plugins';

  const strings = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

  /** Dépôt qui porte les réglages pour un travail dans `repo` (ou pour le démarrage : `null`
   *  -> dernier dépôt). */
  function homeRepo(repo) {
    const shared = State.repositories.find(r => r.id === State.settings.globalPluginsRepositoryId);
    return shared || repo;
  }

  function normalize(raw) {
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const options = {};
    if (data.options && typeof data.options === 'object' && !Array.isArray(data.options)) {
      for (const [file, values] of Object.entries(data.options)) {
        if (values && typeof values === 'object' && !Array.isArray(values)) options[file] = values;
      }
    }
    return { startup: strings(data.startup), onCreate: strings(data.onCreate), options };
  }

  /** Réglages du dépôt maison de `repo` ; valeurs vides si fichier absent ou illisible. */
  async function read(repo) {
    const home = homeRepo(repo);
    if (!home || !home.dirHandle) return normalize(null);
    const file = await readRepoSettingsFile(home);
    return normalize(file && file[KEY]);
  }

  /** Enregistre `settings` dans le dépôt maison de `repo` ; `false` en cas d'échec. */
  async function write(repo, settings) {
    const home = homeRepo(repo);
    if (!home || !home.dirHandle) return false;
    const clean = normalize(settings);
    for (const f of Object.keys(clean.options)) if (!Object.keys(clean.options[f]).length) delete clean.options[f];
    return writeRepoSettingsKey(home, KEY, clean);
  }

  /** Retire `fileName` de toutes les listes et options (greffon supprimé). */
  async function forget(repo, fileName) {
    const s = await read(repo);
    const touched = s.startup.includes(fileName) || s.onCreate.includes(fileName) || fileName in s.options;
    if (!touched) return;
    s.startup = s.startup.filter(n => n !== fileName);
    s.onCreate = s.onCreate.filter(n => n !== fileName);
    delete s.options[fileName];
    await write(repo, s);
  }

  return { homeRepo, read, write, forget, normalize };
})();
