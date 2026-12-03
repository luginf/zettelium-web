'use strict';
// Système de greffons JS pour Zettelium — première version, voir
// ~/src/zettelium/zettelium-plugins/CLAUDE.md (choix du langage, esquisse de
// l'architecture). Un script placé dans le sous-dossier `plugins/` du dépôt
// (dossier "neutre" — voir `FSA.PLUGINS_DIR_NAME` — pas exclu de la
// navigation/l'indexation, contrairement à `backups/`) assigne un objet
// global `Plugin` :
//
//   var Plugin = {
//     name: "Majuscules",
//     action: function(text) { return text.toUpperCase(); }
//   };
//
// Exécuté dans un Web Worker jetable, enfermé dans une iframe d'origine opaque sans
// réseau (voir `sandbox` ci-dessous) : ni DOM, ni dossiers des dépôts, seuls les
// arguments d'`action` entrent et son résultat sort.
//
// `action(text, cursor)` reçoit aussi la position du curseur (second
// paramètre, décalage de caractère dans `text`) — un greffon qui n'en a pas
// besoin peut l'ignorer. Pour repositionner le curseur après application, le
// greffon peut inclure UNE FOIS `CURSOR_MARKER` dans le texte renvoyé (voir
// `stripCursorMarker` ci-dessous) — même convention qu'Android
// (`PLUGIN_CURSOR_MARKER`, `ui/PluginCursor.kt`).
//
// Contrat v2 (voir le CLAUDE.md des greffons) : `Plugin.choices` ([{id, label}]) demande un
// choix à l'utilisateur après sélection du greffon, `action(text, cursor, selection, choice)`
// reçoit la sélection et le choix, et peut renvoyer autre chose qu'un texte :
// `{message: "..."}` ou `{display: {kind: 'matrix'|'bars', title, caption, modules: ['0101', ...]}}`
// (voir `normalizeResult`, `drawDisplay`).
const Plugins = (() => {
  const CURSOR_MARKER = '{{cursor}}';

  /** Normalise le retour de `Plugin.action` en `{kind: 'text', text}`, `{kind: 'message', text}`
   *  ou `{kind: 'display', bars, title, caption, modules}` ; `null` si inexploitable. Écrite
   *  SANS référence extérieure : elle est aussi injectée telle quelle (`toString`) dans le
   *  Worker. */
  function normalizeResult(r) {
    if (typeof r === 'string') return { kind: 'text', text: r };
    if (!r || typeof r !== 'object') return null;
    if (typeof r.message === 'string') return { kind: 'message', text: r.message };
    if (['note', 'id', 'free'].includes(r.renameImages)) return { kind: 'renameImages', mode: r.renameImages };
    const t = r.timer;
    if (t && typeof t === 'object') {
      const line = v => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ');
      const phases = (Array.isArray(t.phases) ? t.phases : [])
        .map(p => ({ seconds: Math.min(Math.round(+(p && p.seconds) || 0), 360000), label: line(p && p.label) }))
        .filter(p => p.seconds > 0).slice(0, 100);
      return { kind: 'timer', title: line(t.title), phases, repeat: !!t.repeat && phases.length > 0 };
    }
    const n = r.newNote;
    if (n && typeof n.name === 'string') {
      // Un nom, pas un chemin : la note reste dans le dossier courant.
      const name = n.name.replace(/[\t\r\n]+/g, ' ').trim();
      if (!name || name.startsWith('.') || name.includes('/') || name.includes('\\')) return null;
      return { kind: 'newNote', name, selectStart: Math.min(Math.max(n.selectStart | 0, 0), name.length) };
    }
    const d = r.display;
    if (d && d.kind === 'html' && typeof d.html === 'string') {
      return { kind: 'html', title: String(d.title == null ? '' : d.title).replace(/[\r\n]+/g, ' '), html: d.html };
    }
    if (!d || !Array.isArray(d.modules)) return null;
    const modules = d.modules.map(String).filter(line => /^[01]+$/.test(line));
    if (modules.length === 0) return null;
    const flat = value => String(value == null ? '' : value).replace(/[\r\n]+/g, ' ');
    return { kind: 'display', bars: d.kind === 'bars', title: flat(d.title), caption: flat(d.caption), modules };
  }

  /** `Plugin.choices` nettoyé en `[{id, label}]` (vide si absent/invalide). Même remarque que
   *  `normalizeResult` : injectée dans le Worker. */
  function normalizeChoices(choices, lang) {
    if (!Array.isArray(choices)) return [];
    const loc = (v, l) => {
      if (v && typeof v === 'object') {
        let r = v[l] != null ? v[l] : v.en;
        if (r == null) for (const k in v) { r = v[k]; break; }
        return r;
      }
      return v;
    };
    return choices
      .filter(c => c && c.id != null)
      .map(c => {
        const label = loc(c.label, lang);
        return { id: String(c.id), label: String(label == null ? c.id : label) };
      });
  }

  /** Retire `CURSOR_MARKER` de `result` s'il est présent (seule la première occurrence
   *  compte) et calcule la position de curseur correspondante ; sinon renvoie
   *  `{text: result, cursor: fallbackCursor}` inchangé. */
  function stripCursorMarker(result, fallbackCursor) {
    const index = result.indexOf(CURSOR_MARKER);
    if (index < 0) return { text: result, cursor: fallbackCursor };
    return { text: result.slice(0, index) + result.slice(index + CURSOR_MARKER.length), cursor: index };
  }

  /** Premier nom libre à partir de `name`, en incrémentant son numéro final (x01, x02...).
   *  `existing` : noms de fichiers du dossier en minuscules. */
  function freeNoteName(name, existing, extensions) {
    const digits = (name.match(/\d+$/) || [''])[0];
    if (!digits || digits.length > 9) return name;
    const stem = name.slice(0, name.length - digits.length);
    const taken = candidate => {
      const lower = candidate.toLowerCase();
      return existing.has(extensions.some(ext => lower.endsWith(ext)) ? lower : lower + (extensions[0] || ''));
    };
    let number = Number(digits);
    let candidate = name;
    while (taken(candidate)) candidate = stem + String(++number).padStart(digits.length, '0');
    return candidate;
  }

  /** Greffons (`.js`) trouvés dans le sous-dossier `plugins/` du dépôt, ou `[]` s'il
   *  n'existe pas encore. */
  async function list(repo) {
    let pluginsDir;
    try {
      pluginsDir = await repo.dirHandle.getDirectoryHandle(FSA.PLUGINS_DIR_NAME);
    } catch (_) {
      return [];
    }
    const plugins = [];
    for await (const [name, handle] of pluginsDir.entries()) {
      if (handle.kind !== 'file' || !name.toLowerCase().endsWith('.js')) continue;
      plugins.push({ name, fileHandle: handle, dirHandle: pluginsDir });
    }
    plugins.sort((a, b) => a.name.localeCompare(b.name));
    return plugins;
  }

  // Code exécuté À L'INTÉRIEUR du Worker — reçoit `{source, text}`, exécute le script
  // via un eval INDIRECT (`(0, eval)(...)`, assigne `Plugin` dans la portée globale du
  // Worker lui-même — isolée de la page — plutôt que la portée locale de cette fonction),
  // renvoie `{result}` (texte transformé, ou `null` si `Plugin`/`Plugin.action` est
  // absent ou a levé une exception) — jamais d'exception qui remonterait comme une erreur
  // Worker non gérée.
  const WORKER_BODY = `
    var normalizeResult = ${normalizeResult.toString()};
    self.onmessage = function (e) {
      var d = e.data;
      var result = null;
      try {
        (0, eval)(d.source);
        if (typeof Plugin !== 'undefined' && typeof Plugin.action === 'function') {
          result = normalizeResult(Plugin.action(d.text, d.cursor, d.selection, d.choice, d.lang, d.noteName));
        }
      } catch (err) {
        result = null;
      }
      self.postMessage({ result: result });
    };
  `;

  // Tout code de greffon (nom, choix, action) s'exécute dans un Worker créé par une iframe
  // `sandbox="allow-scripts"` (origine opaque : ni IndexedDB ni dossiers des dépôts) sous une CSP
  // sans aucune source réseau, héritée par le Worker et par ceux qu'il créerait.
  const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:";
  const FRAME_SCRIPT = `
    addEventListener('message', function (e) {
      var m = e.data;
      var worker = new Worker(URL.createObjectURL(new Blob([m.body], { type: 'application/javascript' })));
      worker.onmessage = function (w) { parent.postMessage({ id: m.id, data: w.data }, '*'); };
      worker.onerror = function () { parent.postMessage({ id: m.id, data: null }, '*'); };
      worker.postMessage(m.input);
    }, { once: true });
    parent.postMessage({ ready: true }, '*');
  `;
  let _sandboxId = 0;

  /** Lance `body` (code du Worker) avec `input` dans le bac à sable ; `null` si échec ou délai dépassé. */
  function sandbox(body, input) {
    return new Promise(resolve => {
      const id = ++_sandboxId;
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.hidden = true;
      const finish = value => {
        clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        frame.remove(); // arrête aussi le Worker
        resolve(value);
      };
      const onMessage = e => {
        if (e.source !== frame.contentWindow || !e.data) return;
        if (e.data.ready) frame.contentWindow.postMessage({ id, body, input }, '*');
        else if (e.data.id === id) finish(e.data.data || null);
      };
      const timeout = setTimeout(() => finish(null), 5000);
      window.addEventListener('message', onMessage);
      frame.srcdoc = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'
        + SANDBOX_CSP + '"><script>' + FRAME_SCRIPT + '</' + 'script>';
      document.body.appendChild(frame);
    });
  }

  /** Revalide côté appli un résultat venu du bac à sable : le greffon peut y avoir tout redéfini. */
  function sanitizeResult(r) {
    if (!r || typeof r !== 'object') return null;
    if (r.kind === 'renameImages') return normalizeResult({ renameImages: r.mode });
    if (r.kind === 'text') return typeof r.text === 'string' ? { kind: 'text', text: r.text } : null;
    if (r.kind === 'message') return normalizeResult({ message: r.text });
    if (r.kind === 'timer') return normalizeResult({ timer: { title: r.title, phases: r.phases, repeat: r.repeat } });
    if (r.kind === 'newNote') return normalizeResult({ newNote: { name: r.name, selectStart: r.selectStart } });
    if (r.kind === 'html') return normalizeResult({ display: { kind: 'html', title: r.title, html: r.html } });
    if (r.kind === 'display') {
      return normalizeResult({ display: { kind: r.bars ? 'bars' : 'matrix', title: r.title, caption: r.caption, modules: r.modules } });
    }
    return null;
  }

  /**
   * Exécute `source` (le texte d'un greffon) sur `text` (à partir de `cursor`, la position
   * du curseur au moment de l'appel) dans un Worker jetable (voir `sandbox`) - un par appel, jamais réutilisé
   * entre deux exécutions (même principe que `PluginHost` côté Android : pas de mémoire
   * persistante d'un appel à l'autre). `selection` = texte sélectionné, `choice` = id choisi
   * parmi `Plugin.choices`. Résout `null` en cas d'échec (exception JS,
   * `Plugin`/`Plugin.action` absent, ou délai dépassé — un greffon qui boucle indéfiniment ne
   * doit pas bloquer l'éditeur).
   */
  async function runAction(source, text, cursor, selection = '', choice = '', lang = 'en', noteName = '') {
    const reply = await sandbox(WORKER_BODY, { source, text, cursor, selection, choice, lang, noteName });
    return reply ? sanitizeResult(reply.result) : null;
  }

  // Même sandbox/Worker jetable que `runAction` (pas d'`eval` en dehors), pour lire
  // `Plugin.name` et `Plugin.choices` sans exécuter `action` - le nom est affiché dans le menu
  // "Greffons" à la place du nom de fichier (voir `EditorScreen` côté Android,
  // `PluginHost.readName`). `{name: null, choices: []}` si absent/invalide/délai dépassé.
  const METADATA_WORKER_BODY = `
    var normalizeChoices = ${normalizeChoices.toString()};
    self.onmessage = function (e) {
      var name = null, choices = [], description = null;
      try {
        (0, eval)(e.data.source);
        if (typeof Plugin !== 'undefined') {
          // Plugin.name (chaîne ou {en, fr}) : passe par le même résolveur que les libellés.
          var n = normalizeChoices([{ id: 'n', label: Plugin.name }], e.data.lang)[0].label;
          if (Plugin.name != null) name = n;
          choices = normalizeChoices(Plugin.choices, e.data.lang);
          if (Plugin.description != null) {
            description = normalizeChoices([{ id: 'd', label: Plugin.description }], e.data.lang)[0].label;
          }
        }
      } catch (err) {
        name = null;
        choices = [];
        description = null;
      }
      self.postMessage({ name: name, choices: choices, description: description });
    };
  `;

  async function readMetadata(source, lang = 'en') {
    const reply = await sandbox(METADATA_WORKER_BODY, { source, lang }) || {};
    const clean = value => (typeof value === 'string' && value.trim()) || null;
    return { name: clean(reply.name), choices: normalizeChoices(reply.choices, lang), description: clean(reply.description) };
  }

  /** Page complète d'un greffon `html` : le corps fourni par le greffon est enveloppé dans un
   *  document portant une CSP stricte (scripts/styles inline seulement, aucun réseau) - un
   *  greffon HTML ne doit pas rouvrir l'accès réseau qu'un Worker nu aurait déjà. Affichée dans
   *  une iframe `sandbox="allow-scripts"` (origine opaque, aucun accès à la page hôte). */
  function htmlDocument(body) {
    const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:";
    return '<!doctype html><html><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<meta http-equiv="Content-Security-Policy" content="' + csp + '">'
      + '</head><body>' + body + '</body></html>';
  }

  /** Dessine un résultat `display` dans `canvas` : noir sur blanc quel que soit le thème, zone
   *  de silence autour (QR : 4 modules, code-barres : 10), taille de module entière pour des
   *  bords nets. */
  function drawDisplay(canvas, display, box) {
    const quiet = display.bars ? 10 : 4;
    const cols = display.modules[0].length + 2 * quiet;
    const rows = display.bars ? 1 : display.modules.length + 2 * quiet;
    // `box` ({width, height}, plein écran) : on remplit la zone ; un code-barres s'allonge sur
    // tout l'écran en paysage et garde son rapport 2:1 en portrait.
    const maxWidth = box ? box.width : display.bars ? 480 : 360;
    const scale = Math.max(1, Math.floor(box && !display.bars ? Math.min(box.width / cols, box.height / rows) : maxWidth / cols));
    const width = cols * scale;
    const height = display.bars
      ? (box ? (box.width > box.height ? box.height : Math.min(box.height, Math.round(width * 0.5))) : Math.round(width * 0.5))
      : rows * scale;
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000';
    display.modules.forEach((line, y) => {
      for (let x = 0; x < line.length; x++) {
        if (line[x] !== '1') continue;
        if (display.bars) ctx.fillRect((x + quiet) * scale, 0, scale, y === 0 && display.modules.length > 1 ? Math.round(height * 0.85) : height);
        else ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
    });
  }

  return { freeNoteName, list, runAction, readMetadata, drawDisplay, htmlDocument, normalizeResult, sanitizeResult, normalizeChoices, stripCursorMarker };
})();
