'use strict';
// Greffons JS de l'éditeur (exécution, liste, gestion, catalogue en ligne).
// Séparé d'editor.js : ne dépend de l'éditeur que par l'objet `host` passé à
// `init` (dépôt et note courants, application d'un résultat, fermeture).
// Voir ~/src/zettelium/zettelium-plugins/CLAUDE.md.

const EditorPlugins = (() => {
  const ta  = () => document.getElementById('ed-input');
  const el  = id => document.getElementById(id);
  let host = null;

  function init(editorHost) { host = editorHost; bindLists(); }

  // --- Greffons JS (voir ~/src/zettelium/zettelium-plugins/CLAUDE.md, première version) ---

  // Fusionne les greffons du dépôt courant avec ceux du dépôt "source partagée" désigné
  // dans les réglages (`State.settings.globalPluginsRepositoryId`, voir settings.js) — évite
  // de dupliquer un greffon dans chaque dépôt, même mécanisme qu'Android
  // (`EditorViewModel.loadPlugins`). Dépôt courant prioritaire en cas de nom identique.
  // Boîte des greffons : celle de l'éditeur (dépôt courant + partagés) ou celle des réglages
  // (un seul dépôt, gestion seule).
  let _pluginCtx = null;

  async function collectPluginFiles() {
    const local = await Plugins.list(host.repo());
    const globalId = State.settings.globalPluginsRepositoryId;
    if (!globalId || globalId === host.repo().id) return local;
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
    if (Plugins.needsNewerApp(plugin.source)) {
      alert(I18n.t('editor.pluginNeedsNewerApp', { name: plugin.displayName }));
      return;
    }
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
    const saved = (await PluginSettings.read(host.repo())).options[plugin.name] || {};
    const result = await Plugins.runAction(plugin.source, input.value, cursor, selection, choice, I18n.effectiveLanguage(),
      host.file().name.replace(/\.[^.]*$/, ''), saved, State.settings.markupPreference);
    if (result === null) {
      alert(I18n.t('editor.pluginFailed'));
      return;
    }
    if (result.kind === 'renameImages') {
      // Le greffon ne fait que demander : images de la note, noms et confirmation à l'hôte.
      await host.renameImages(Attachments.imageRefs(input.value).map(r => r.path), result.mode, true);
      return;
    }
    if (result.kind === 'newNote') {
      await Browser.openNewNoteDialogForPlugin(host.file().path, result.name, result.selectStart);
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
    host.applyFormattingResult({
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
    el('plugins-lists-btns').hidden = !manage;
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
      if (Plugins.needsNewerApp(plugin.source)) {
        const warning = document.createElement('span');
        warning.className = 'plugins-item-file';
        warning.textContent = I18n.t('editor.pluginNeedsNewerAppShort');
        item.appendChild(warning);
      }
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
        if (plugin.options.length > 0) {
          const opt = document.createElement('button');
          opt.className = 'icon-btn';
          opt.textContent = I18n.t('editor.pluginsOptions');
          opt.addEventListener('click', e => { e.stopPropagation(); openPluginOptions(plugin); });
          item.appendChild(opt);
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
            await PluginSettings.forget(_pluginCtx.repo, plugin.name);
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

  // Greffons du dépôt `base` puis du dépôt partagé (`base` prioritaire en cas de nom identique).
  async function pluginFilesFor(base) {
    const local = base && base.permission !== 'denied' ? await Plugins.list(base).catch(() => []) : [];
    const globalId = State.settings.globalPluginsRepositoryId;
    const globalRepo = globalId && (!base || globalId !== base.id) ? State.repositories.find(r => r.id === globalId) : null;
    const remote = globalRepo ? await Plugins.list(globalRepo).catch(() => []) : [];
    const names = new Set(local.map(p => p.name));
    return [...local, ...remote.filter(p => !names.has(p.name))];
  }

  async function alertNeedsNewerApp(source, fileName) {
    const { name } = await Plugins.readMetadata(source, I18n.effectiveLanguage());
    alert(I18n.t('editor.pluginNeedsNewerApp', { name: name || fileName }));
  }

  // Contenu initial d'une nouvelle note : greffons de la liste "à la création" (zettelium.json),
  // dans l'ordre de cette liste, actifs seulement, appliqués à la suite sur un texte vide ; seuls
  // les résultats texte comptent. Indépendant de l'éditeur (la note n'est pas encore ouverte).
  // Renvoie `{ text, cursor }`.
  async function buildNewNoteTemplate(repo, noteName) {
    const settings = await PluginSettings.read(repo);
    if (settings.onCreate.length === 0) return { text: '', cursor: 0 };
    const files = await pluginFilesFor(repo);
    let text = '';
    let cursor = 0;
    for (const name of settings.onCreate) {
      const plugin = files.find(p => p.name === name);
      if (!plugin || State.settings.disabledPlugins.includes(name)) continue;
      const source = await FSA.readFileText(plugin.fileHandle);
      const result = await Plugins.runAction(source, text, text.length, '', '', I18n.effectiveLanguage(), noteName,
        settings.options[name] || {}, State.settings.markupPreference);
      if (result && result.kind === 'needsNewerApp') await alertNeedsNewerApp(source, name);
      if (!result || result.kind !== 'text') continue;
      const stripped = Plugins.stripCursorMarker(result.text, result.text.length);
      text = stripped.text;
      cursor = Math.min(Math.max(stripped.cursor, 0), text.length);
    }
    return { text, cursor };
  }

  // Greffons de la liste "au démarrage" : lancés dans l'ordre, sans note ; message, image, page
  // et minuteur sont affichés, le reste est ignoré. Silencieux si le dépôt n'est pas autorisé.
  async function runStartupPlugins() {
    const shared = State.repositories.find(r => r.id === State.settings.globalPluginsRepositoryId);
    const lastId = await Storage.getMeta('lastRepo').catch(() => null);
    const base = shared || State.repositories.find(r => r.id === lastId);
    if (!base || base.permission !== 'granted') return;
    const settings = await PluginSettings.read(base);
    if (settings.startup.length === 0) return;
    const last = State.repositories.find(r => r.id === lastId);
    const files = await pluginFilesFor(last && last.permission === 'granted' ? last : null);
    const closed = id => new Promise(resolve => el(id).addEventListener('close', resolve, { once: true }));
    for (const name of settings.startup) {
      const plugin = files.find(p => p.name === name);
      if (!plugin || State.settings.disabledPlugins.includes(name)) continue;
      const source = await FSA.readFileText(plugin.fileHandle);
      const result = await Plugins.runAction(source, '', 0, '', '', I18n.effectiveLanguage(), '', settings.options[name] || {}, State.settings.markupPreference);
      if (!result) continue;
      if (result.kind === 'needsNewerApp') await alertNeedsNewerApp(source, name);
      else if (result.kind === 'message') alert(result.text);
      else if (result.kind === 'timer') PluginTimer.start(result);
      else if (result.kind === 'display') { showPluginDisplay(result); await closed('plugin-display-dlg'); }
      else if (result.kind === 'html') { showPluginHtml(result); await closed('plugin-html-dlg'); }
    }
  }

  // --- Listes ordonnées (démarrage / création) et options, dans zettelium.json ---

  let _plugins = [];
  let _settings = null;

  // Écrit les réglages dans le dépôt maison (autorisation d'écriture demandée au besoin).
  async function saveSettings() {
    const home = PluginSettings.homeRepo(_pluginCtx.repo);
    let ok = false;
    try {
      ok = home && await FSA.requestPermission(home.dirHandle) === 'granted' && await PluginSettings.write(_pluginCtx.repo, _settings);
    } catch (e) { console.error(e); }
    if (!ok) alert(I18n.t('editor.pluginsSettingsFailed'));
    return ok;
  }

  function openPluginList(kind) {
    const dlg = el('plugin-list-dlg');
    el('plugin-list-title').textContent = I18n.t(kind === 'startup' ? 'editor.pluginsStartup' : 'editor.pluginsOnCreateList');
    el('plugin-list-hint').textContent = I18n.t(kind === 'startup' ? 'editor.pluginsStartupHint' : 'editor.pluginsOnCreateHint');
    const nameOf = file => (_plugins.find(p => p.name === file) || { displayName: file }).displayName;
    const render = () => {
      const names = _settings[kind];
      const list = el('plugin-list-items');
      list.innerHTML = '';
      if (names.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'hint';
        empty.textContent = I18n.t('editor.pluginsListEmpty');
        list.appendChild(empty);
      }
      names.forEach((file, index) => {
        const item = document.createElement('div');
        item.className = 'plugins-item';
        const label = document.createElement('span');
        label.className = 'plugins-item-name';
        label.textContent = `${index + 1}. ${nameOf(file)}`;
        item.appendChild(label);
        const change = async mutate => {
          const before = [...names];
          mutate(names);
          if (!await saveSettings()) _settings[kind] = before;
          render();
        };
        for (const [delta, glyph] of [[-1, '↑'], [1, '↓']]) {
          const btn = document.createElement('button');
          btn.className = 'icon-btn';
          btn.textContent = glyph;
          btn.addEventListener('click', () => change(arr => {
            const to = index + delta;
            if (to >= 0 && to < arr.length) [arr[index], arr[to]] = [arr[to], arr[index]];
          }));
          item.appendChild(btn);
        }
        const remove = document.createElement('button');
        remove.className = 'icon-btn';
        remove.innerHTML = Icons.trash();
        remove.title = I18n.t('editor.pluginsRemove');
        remove.addEventListener('click', () => change(arr => arr.splice(index, 1)));
        item.appendChild(remove);
        list.appendChild(item);
      });
      const select = el('plugin-list-select');
      select.innerHTML = '';
      for (const p of _plugins) {
        if (names.includes(p.name)) continue;
        const option = document.createElement('option');
        option.value = p.name;
        option.textContent = p.displayName;
        select.appendChild(option);
      }
      el('plugin-list-add').disabled = !select.options.length;
    };
    el('plugin-list-add').onclick = async () => {
      const value = el('plugin-list-select').value;
      if (!value) return;
      _settings[kind].push(value);
      if (!await saveSettings()) _settings[kind].pop();
      render();
    };
    render();
    dlg.showModal();
  }

  function openPluginOptions(plugin) {
    const dlg = el('plugin-options-dlg');
    el('plugin-options-title').textContent = I18n.t('editor.pluginsOptionsTitle', { name: plugin.displayName });
    const values = Plugins.resolveOptions(plugin.options, _settings.options[plugin.name]);
    const form = el('plugin-options-form');
    form.innerHTML = '';
    const readers = [];
    for (const opt of plugin.options) {
      const row = document.createElement('label');
      row.className = 'plugin-option';
      const caption = document.createElement('span');
      caption.textContent = opt.label;
      let input;
      if (opt.type === 'longtext') {
        input = document.createElement('textarea');
        input.value = values[opt.key];
        readers.push(() => [opt.key, input.value]);
      } else if (opt.type === 'bool') {
        row.classList.add('plugin-option-bool');
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = values[opt.key];
        readers.push(() => [opt.key, input.checked]);
      } else if (opt.type === 'choice') {
        input = document.createElement('select');
        for (const c of opt.choices) {
          const o = document.createElement('option');
          o.value = c.id;
          o.textContent = c.label;
          input.appendChild(o);
        }
        input.value = values[opt.key];
        readers.push(() => [opt.key, input.value]);
      } else {
        input = document.createElement('input');
        input.type = 'text';
        input.value = values[opt.key];
        readers.push(() => [opt.key, input.value]);
      }
      if (opt.type === 'bool') row.append(input, caption); else row.append(caption, input);
      form.appendChild(row);
    }
    el('plugin-options-save').onclick = async () => {
      const previous = _settings.options[plugin.name];
      _settings.options[plugin.name] = { ...previous, ...Object.fromEntries(readers.map(r => r())) }; // garde les options non déclarées par cette version
      if (await saveSettings()) dlg.close();
      else _settings.options[plugin.name] = previous;
    };
    dlg.showModal();
  }

  async function openPluginsDialog() {
    if (!host.repo()) return;
    const shared = State.repositories.find(r => r.id === State.settings.globalPluginsRepositoryId);
    _pluginCtx = { repo: host.repo(), collect: collectPluginFiles, installRepo: shared || host.repo(), manageOnly: false, subtitle: null };
    await showPluginsDialog(false);
  }

  /** Réglages : greffons d'un seul dépôt, en mode gestion. À appeler pendant un geste (autorisation). */
  async function openPluginsManager(repo) {
    if (await FSA.requestPermission(repo.dirHandle) !== 'granted') return;
    _pluginCtx = { repo, collect: () => Plugins.list(repo), installRepo: repo, manageOnly: true,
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
      const { name, choices, options } = await Plugins.readMetadata(source, I18n.effectiveLanguage());
      return { ...file, source, choices, options, displayName: name || file.name };
    }));
    _plugins = plugins;
    _settings = await PluginSettings.read(_pluginCtx.repo);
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
      if (Plugins.needsNewerApp(plugin.source) && !(local && local.source.replace(/\r\n/g, '\n') === plugin.source.replace(/\r\n/g, '\n'))) {
        // Ni installation ni mise à jour : la copie locale, qui marche, est gardée.
        button.textContent = I18n.t('editor.pluginNeedsNewerAppShort');
        button.disabled = true;
      } else if (!local) {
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
          const v = PluginCatalog.version(plugin.source) || '?';
          const old = PluginCatalog.version(local.source) || '?';
          if (!confirm(I18n.t('editor.pluginsUpdateConfirm', { file: plugin.fileName, version: v, old }))) return;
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

  function bindLists() {
    el('plugins-startup-btn').addEventListener('click', () => openPluginList('startup'));
    el('plugins-oncreate-btn').addEventListener('click', () => openPluginList('onCreate'));
    el('plugin-list-close').addEventListener('click', () => el('plugin-list-dlg').close());
    el('plugin-options-close').addEventListener('click', () => el('plugin-options-dlg').close());
  }

  return { init, bindLists, openPluginsDialog, openPluginsManager, showPluginsDialog, openOnlinePlugins, buildNewNoteTemplate, runStartupPlugins };
})();
