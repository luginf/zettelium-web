'use strict';
// Greffons publiés sur GitHub (dépôt zettelium-plugins) : liste et téléchargement, porté de
// `PluginCatalog.kt` (Android/desktop). Rien n'est exécuté ici.
const PluginCatalog = (() => {
  const LIST_URL = 'https://api.github.com/repos/luginf/zettelium-plugins/contents/plugins';
  const RAW_PREFIX = 'https://raw.githubusercontent.com/luginf/zettelium-plugins/';
  const MAX_SIZE = 2 * 1024 * 1024;

  /** `[{fileName, url}]` d'après la réponse de l'API `contents`, limité aux `.js` de ce dépôt. */
  function scriptUrls(listing) {
    if (!Array.isArray(listing)) return [];
    return listing.map(item => item && item.download_url)
      .filter(url => typeof url === 'string' && url.startsWith(RAW_PREFIX))
      .map(url => ({ fileName: url.slice(url.lastIndexOf('/') + 1), url }))
      .filter(p => /^[A-Za-z0-9._-]+\.js$/.test(p.fileName));
  }

  async function get(url) {
    const response = await fetch(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_SIZE) throw new Error('too large');
    return text;
  }

  /** `[{fileName, source, name, description}]` ; rejette si la liste est inaccessible. */
  async function fetchAll(lang) {
    const scripts = scriptUrls(JSON.parse(await get(LIST_URL)));
    return Promise.all(scripts.map(async ({ fileName, url }) => {
      const source = await get(url);
      const { name, description } = await Plugins.readMetadata(source, lang);
      return { fileName, source, name: name || fileName, description: description || '' };
    }));
  }

  /** Écrit `plugins/<fileName>` dans `repo` sans jamais remplacer un fichier existant. */
  async function install(repo, fileName, source) {
    const dir = await repo.dirHandle.getDirectoryHandle(FSA.PLUGINS_DIR_NAME, { create: true });
    try {
      await dir.getFileHandle(fileName);
      return false;
    } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
    }
    await FSA.writeNewFile(dir, fileName, source);
    return true;
  }

  /** `version: "AAAA-MM-JJ"` du greffon, lu comme texte (sans exécuter le script). */
  function version(source) {
    const m = /\bversion\s*:\s*["'](\d{4}-\d{2}-\d{2})["']/.exec(source);
    return m ? m[1] : null;
  }

  /** Mise à jour proposée si le fichier diffère, sauf si la date en ligne n'est pas plus récente (copie modifiée à la main). */
  function updateAvailable(local, remote) {
    if (local.replace(/\r\n/g, '\n') === remote.replace(/\r\n/g, '\n')) return false;
    const rv = version(remote), lv = version(local);
    return !rv || !lv || rv > lv;
  }

  async function update(fileHandle, source) {
    const writable = await fileHandle.createWritable();
    await writable.write(source);
    await writable.close();
  }

  return { scriptUrls, fetchAll, install, version, updateAvailable, update };
})();
