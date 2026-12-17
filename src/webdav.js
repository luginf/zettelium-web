'use strict';
// Backend WebDAV (Nextcloud) imitant les handles de la File System Access API.
//
// Le reste de l'appli appelle `getFileHandle`, `entries()`, `getFile()`,
// `createWritable()`... directement sur les handles : plutôt que de refactorer
// une soixantaine d'appels, ces handles exposent les mêmes méthodes.
//
// Authentification : session du navigateur (cookie) + jeton CSRF `requesttoken`,
// donc zettelium-web doit être servi depuis la MÊME origine que Nextcloud (pas
// de CORS, 2FA de Nextcloud respecté, aucun mot de passe stocké ici).
const WebDav = (() => {
  function xmlDecode(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }

  function tagText(block, tag) {
    const m = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'i').exec(block);
    return m ? xmlDecode(m[1].trim()) : null;
  }

  // Réponse `207 Multi-Status` -> [{path, isDir, size, lastModified, etag}].
  // `path` est décodé et sans `/` final ; l'ordre du serveur est conservé
  // (la première entrée d'un `Depth: 1` est le dossier lui-même).
  function parseMultistatus(xml) {
    const out = [];
    const re = /<(?:[\w-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
    let m;
    while ((m = re.exec(xml))) {
      const block = m[1];
      let href = tagText(block, 'href');
      if (href === null) continue;
      if (/^https?:\/\//i.test(href)) href = new URL(href).pathname;
      let path;
      try { path = decodeURIComponent(href); } catch (_) { path = href; }
      path = path.replace(/\/+$/, '');
      const size = tagText(block, 'getcontentlength');
      const modified = tagText(block, 'getlastmodified');
      const time = modified ? Date.parse(modified) : NaN;
      out.push({
        path,
        isDir: /<(?:[\w-]+:)?collection\s*\/?>/i.test(block),
        size: size === null || size === '' ? 0 : Number(size),
        lastModified: Number.isNaN(time) ? null : time,
        etag: tagText(block, 'getetag')
      });
    }
    return out;
  }

  function fsError(status, what) {
    if (status === 404) return new DOMException(what || 'Not found', 'NotFoundError');
    if (status === 401 || status === 403) return new DOMException(what || 'Not allowed', 'NotAllowedError');
    if (status === 409) return new DOMException(what || 'Conflict', 'NoModificationAllowedError');
    if (status === 412) return new DOMException(what || 'Precondition failed', 'InvalidModificationError');
    return new Error(`WebDAV ${status}`);
  }

  const PROPFIND_BODY = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop>' +
    '<d:getlastmodified/><d:getcontentlength/><d:resourcetype/><d:getetag/></d:prop></d:propfind>';

  // `cfg` = {baseUrl, user, folder} - ce qui est persisté pour un dépôt.
  function makeCtx(cfg) {
    const base = cfg.baseUrl.replace(/\/+$/, '');
    const folder = (cfg.folder || '').split('/').filter(Boolean);
    const davRoot = `${base}/remote.php/dav/files/${encodeURIComponent(cfg.user)}`;
    let token = null;

    async function csrf(force) {
      if (token && !force) return token;
      const r = await fetch(`${base}/index.php/csrftoken`, {
        credentials: 'same-origin', headers: { 'OCS-APIRequest': 'true' }
      });
      if (!r.ok) throw fsError(r.status);
      token = (await r.json()).token;
      return token;
    }

    async function request(method, url, { headers = {}, body, retry = true } = {}) {
      const tok = await csrf(false);
      const resp = await fetch(url, {
        method, body, credentials: 'same-origin',
        headers: { requesttoken: tok, 'X-Requested-With': 'XMLHttpRequest', ...headers }
      });
      if (retry && (resp.status === 401 || resp.status === 412)) {
        // jeton CSRF périmé (session renouvelée) : un seul nouvel essai
        const fresh = await csrf(true);
        if (fresh !== tok) return request(method, url, { headers, body, retry: false });
      }
      return resp;
    }

    function urlFor(segments) {
      const all = [...folder, ...segments].map(encodeURIComponent);
      return all.length ? `${davRoot}/${all.join('/')}` : davRoot;
    }

    async function propfind(segments, depth) {
      const r = await request('PROPFIND', urlFor(segments), {
        headers: { Depth: String(depth), 'Content-Type': 'application/xml' }, body: PROPFIND_BODY
      });
      if (r.status !== 207) throw fsError(r.status);
      return parseMultistatus(await r.text());
    }

    return {
      cfg, base, request, urlFor, propfind, resetToken() { token = null; },
      key: `${davRoot}/${folder.join('/')}`
    };
  }

  const metaOf = it => ({ size: it.size, lastModified: it.lastModified, etag: it.etag });
  const lastSegment = path => path.split('/').filter(Boolean).pop() || '';

  class FileHandle {
    constructor(ctx, segments, meta) {
      this.kind = 'file';
      this.ctx = ctx;
      this.segments = segments;
      this.name = segments[segments.length - 1];
      this._meta = meta || null;
    }

    // Taille/date SANS télécharger le contenu. `fresh: false` accepte la valeur
    // issue du dernier listing (évite une requête par fichier) ; `fresh: true`
    // interroge le serveur (détection de modification externe).
    async stat({ fresh = false } = {}) {
      if (!fresh && this._meta && this._meta.lastModified !== null) return this._meta;
      const items = await this.ctx.propfind(this.segments, 0);
      if (items[0].isDir) throw new DOMException('Not a file', 'TypeMismatchError');
      this._meta = metaOf(items[0]);
      return this._meta;
    }

    async getFile() {
      const r = await this.ctx.request('GET', this.ctx.urlFor(this.segments));
      if (!r.ok) throw fsError(r.status);
      const blob = await r.blob();
      const modified = Date.parse(r.headers.get('Last-Modified') || '');
      const lastModified = Number.isNaN(modified) ? (this._meta && this._meta.lastModified) || Date.now() : modified;
      this._meta = { size: blob.size, lastModified, etag: r.headers.get('ETag') };
      return new File([blob], this.name, { type: blob.type, lastModified });
    }

    async createWritable(options = {}) {
      const chunks = [];
      if (options.keepExistingData) chunks.push(await this.getFile());
      let done = false;
      const self = this;
      return {
        async write(data) {
          if (data && typeof data === 'object' && data.type === 'write' && 'data' in data) data = data.data;
          chunks.push(data);
        },
        async truncate() { chunks.length = 0; },
        async abort() { done = true; },
        async close() {
          if (done) return;
          done = true;
          const r = await self.ctx.request('PUT', self.ctx.urlFor(self.segments), { body: new Blob(chunks) });
          if (!r.ok) throw fsError(r.status, 'PUT');
          self._meta = null; // la date réelle est celle du serveur : relue au prochain stat()
        }
      };
    }

    // Renomme dans le même dossier (sans écraser).
    async move(newName) {
      const dest = [...this.segments.slice(0, -1), newName];
      const r = await this.ctx.request('MOVE', this.ctx.urlFor(this.segments), {
        headers: { Destination: this.ctx.urlFor(dest), Overwrite: 'F' }
      });
      if (!r.ok) throw fsError(r.status, 'MOVE');
      this.segments = dest;
      this.name = newName;
    }

    async isSameEntry(other) {
      return !!other && other.ctx === this.ctx && other.segments.join('/') === this.segments.join('/');
    }
  }

  class DirHandle {
    constructor(ctx, segments, name) {
      this.kind = 'directory';
      this.ctx = ctx;
      this.segments = segments;
      this.name = name !== undefined ? name : segments[segments.length - 1];
    }

    async *entries() {
      const items = await this.ctx.propfind(this.segments, 1);
      for (const it of items.slice(1)) { // [0] = le dossier lui-même
        const name = lastSegment(it.path);
        if (!name) continue;
        const segments = [...this.segments, name];
        yield [name, it.isDir ? new DirHandle(this.ctx, segments) : new FileHandle(this.ctx, segments, metaOf(it))];
      }
    }
    async *keys() { for await (const [name] of this.entries()) yield name; }
    async *values() { for await (const [, handle] of this.entries()) yield handle; }

    async getFileHandle(name, { create = false } = {}) {
      const segments = [...this.segments, name];
      try {
        const items = await this.ctx.propfind(segments, 0);
        if (items[0].isDir) throw new DOMException('Not a file', 'TypeMismatchError');
        return new FileHandle(this.ctx, segments, metaOf(items[0]));
      } catch (e) {
        if (e.name !== 'NotFoundError' || !create) throw e;
      }
      // `If-None-Match: *` : ne jamais écraser un fichier créé entre-temps
      const r = await this.ctx.request('PUT', this.ctx.urlFor(segments), { body: '', headers: { 'If-None-Match': '*' } });
      if (!r.ok && r.status !== 412) throw fsError(r.status, 'PUT');
      return new FileHandle(this.ctx, segments, null);
    }

    async getDirectoryHandle(name, { create = false } = {}) {
      const segments = [...this.segments, name];
      try {
        const items = await this.ctx.propfind(segments, 0);
        if (!items[0].isDir) throw new DOMException('Not a directory', 'TypeMismatchError');
        return new DirHandle(this.ctx, segments);
      } catch (e) {
        if (e.name !== 'NotFoundError' || !create) throw e;
      }
      const r = await this.ctx.request('MKCOL', this.ctx.urlFor(segments));
      if (!r.ok && r.status !== 405) throw fsError(r.status, 'MKCOL'); // 405 : créé entre-temps
      return new DirHandle(this.ctx, segments);
    }

    // Contrairement à la File System Access API, un dossier non vide est
    // supprimé avec son contenu (le serveur n'a pas de garde-fou équivalent).
    async removeEntry(name) {
      const r = await this.ctx.request('DELETE', this.ctx.urlFor([...this.segments, name]));
      if (!r.ok) throw fsError(r.status, 'DELETE');
    }

    async isSameEntry(other) {
      return !!other && other.ctx === this.ctx && other.segments.join('/') === this.segments.join('/');
    }

    // Sans invite : la session est-elle valide ? ('granted' | 'prompt')
    async queryPermission() {
      try {
        await this.ctx.propfind([], 0);
        return 'granted';
      } catch (_) {
        return 'prompt';
      }
    }

    // Pas de mot de passe à saisir ici : on ouvre la page de connexion de
    // Nextcloud (2FA compris) puis on revérifie au retour sur cet onglet.
    async requestPermission() {
      if (await this.queryPermission() === 'granted') return 'granted';
      window.open(`${this.ctx.base}/login`, '_blank');
      await new Promise(resolve => {
        const timer = setTimeout(done, 5 * 60 * 1000);
        function done() { clearTimeout(timer); window.removeEventListener('focus', done); resolve(); }
        window.addEventListener('focus', done);
      });
      this.ctx.resetToken();
      return await this.queryPermission();
    }
  }

  function isWebDav(handle) {
    return !!handle && (handle instanceof DirHandle || handle instanceof FileHandle);
  }

  // Racine d'un dépôt à partir de ce qui est persisté : {baseUrl, user, folder}.
  function createRootHandle(cfg) {
    const ctx = makeCtx(cfg);
    const name = (cfg.folder || '').split('/').filter(Boolean).pop() || cfg.user;
    return new DirHandle(ctx, [], name);
  }

  // Identifiant Nextcloud de la session courante (null si non connecté).
  async function detectUser(baseUrl) {
    const base = baseUrl.replace(/\/+$/, '');
    const r = await fetch(`${base}/ocs/v1.php/cloud/user?format=json`, {
      credentials: 'same-origin', headers: { 'OCS-APIRequest': 'true' }
    });
    if (!r.ok) return null;
    try {
      const json = await r.json();
      return (json.ocs && json.ocs.data && json.ocs.data.id) || null;
    } catch (_) {
      return null;
    }
  }

  // Valide l'accès et (option) crée le dossier. Lève une Error dont `code`
  // vaut 'crossOrigin' | 'notLoggedIn' | 'folderMissing' | 'unreachable'.
  async function connect(baseUrl, folder, { create = false } = {}) {
    const fail = code => Object.assign(new Error(code), { code });
    let url;
    try { url = new URL(baseUrl); } catch (_) { throw fail('unreachable'); }
    if (url.origin !== location.origin) throw fail('crossOrigin');
    const clean = url.origin + url.pathname.replace(/\/+$/, '');
    let user;
    try { user = await detectUser(clean); } catch (_) { throw fail('unreachable'); }
    if (!user) throw fail('notLoggedIn');
    const cfg = { baseUrl: clean, user, folder: (folder || '').split('/').filter(Boolean).join('/') };
    const root = createRootHandle({ ...cfg, folder: '' });
    let dir = root;
    for (const seg of cfg.folder.split('/').filter(Boolean)) {
      try {
        dir = await dir.getDirectoryHandle(seg, { create });
      } catch (e) {
        if (e.name === 'NotFoundError') throw fail('folderMissing');
        throw e;
      }
    }
    return { cfg, handle: createRootHandle(cfg) };
  }

  return { parseMultistatus, createRootHandle, connect, isWebDav, detectUser };
})();
