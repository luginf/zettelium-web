'use strict';
// Fonctions pures de formatage txt2tags pour le menu contextuel (clic droit)
// de l'éditeur — porté depuis zettelium-android's `EditorFormatting.kt`
// (mécanisme, pas la syntaxe : voir ce fichier pour le détail des règles de
// bascule). Différence délibérée avec le Kotlin d'origine : celui-ci
// renvoie (texteEntier, nouvelleSelection) — pratique pour réassigner un
// `Editable` — alors qu'ici chaque fonction renvoie la portion de texte
// ORIGINAL réellement modifiée (`{rangeStart, rangeEnd, replacement,
// cursorStart, cursorEnd}`). Nécessaire pour appliquer le changement via
// `document.execCommand('insertText', ...)` (préserve l'historique
// annuler/rétablir natif du textarea — réassigner `.value` en entier
// l'efface, round 2) : l'appelant sélectionne `[rangeStart, rangeEnd]` puis
// insère `replacement` à la place, plutôt que de réécrire toute la valeur.
const EditorFormatting = (() => {

  /** Encadre la sélection avec `marker` des deux côtés ; bascule (retire l'encadrement) s'il est déjà présent. */
  function wrapInline(text, selStart, selEnd, marker) {
    const start = Math.min(selStart, selEnd);
    const end = Math.max(selStart, selEnd);

    if (start === end) {
      const cursor = start + marker.length;
      return { rangeStart: start, rangeEnd: start, replacement: marker + marker, cursorStart: cursor, cursorEnd: cursor };
    }

    const selected = text.slice(start, end);
    if (selected.length >= marker.length * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
      const unwrapped = selected.slice(marker.length, selected.length - marker.length);
      return { rangeStart: start, rangeEnd: end, replacement: unwrapped, cursorStart: start, cursorEnd: start + unwrapped.length };
    }

    const hasMarkerBefore = start >= marker.length && text.slice(start - marker.length, start) === marker;
    const hasMarkerAfter = end + marker.length <= text.length && text.slice(end, end + marker.length) === marker;
    if (hasMarkerBefore && hasMarkerAfter) {
      const newStart = start - marker.length;
      return {
        rangeStart: newStart, rangeEnd: end + marker.length, replacement: selected,
        cursorStart: newStart, cursorEnd: newStart + selected.length
      };
    }

    return {
      rangeStart: start, rangeEnd: end, replacement: marker + selected + marker,
      cursorStart: start + marker.length, cursorEnd: start + marker.length + selected.length
    };
  }

  /** Bascule `prefix` en début de chaque ligne non vide couverte par la sélection. */
  function toggleLinePrefix(text, selStart, selEnd, prefix) {
    const start = Math.min(selStart, selEnd);
    const end = Math.max(selStart, selEnd);
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEndSearch = text.indexOf('\n', end);
    const lineEnd = lineEndSearch === -1 ? text.length : lineEndSearch;
    const block = text.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const allPrefixed = lines.every(l => l.trim() === '' || l.startsWith(prefix));
    const newLines = allPrefixed
      ? lines.map(l => l.startsWith(prefix) ? l.slice(prefix.length) : l)
      : lines.map(l => l.trim() === '' ? l : prefix + l);
    const newBlock = newLines.join('\n');
    const cursorEnd = Math.max(lineStart, lineEnd + (newBlock.length - block.length));
    return { rangeStart: lineStart, rangeEnd: lineEnd, replacement: newBlock, cursorStart: lineStart, cursorEnd };
  }

  /** Italique : `//x//`, ou `*x*` en markdown sans confondre avec le gras `**x**`. */
  function toggleItalic(text, selStart, selEnd, markdown) {
    const custom = CustomSyntax.active();
    if (custom) return wrapInline(text, selStart, selEnd, custom.config.italic);
    if (!markdown) return wrapInline(text, selStart, selEnd, '//');
    let start = Math.min(selStart, selEnd);
    let end = Math.max(selStart, selEnd);
    if (start === end) return wrapInline(text, start, end, '*');
    while (start < end && text[start] === '*') start++;
    while (end > start && text[end - 1] === '*') end--;
    let outerStart = start;
    while (outerStart > 0 && text[outerStart - 1] === '*') outerStart--;
    let outerEnd = end;
    while (outerEnd < text.length && text[outerEnd] === '*') outerEnd++;
    const inner = text.slice(start, end);
    // Nombre impair d'étoiles de chaque côté : l'italique est déjà là.
    if (Math.min(start - outerStart, outerEnd - end) % 2 === 1) {
      return { rangeStart: start - 1, rangeEnd: end + 1, replacement: inner, cursorStart: start - 1, cursorEnd: end - 1 };
    }
    return { rangeStart: start, rangeEnd: end, replacement: `*${inner}*`, cursorStart: start + 1, cursorEnd: end + 1 };
  }

  const HTML_COMMENT = /^<!-- ?(.*?) ?-->$/;

  /** Commentaire : préfixe `% `, ou `<!-- ligne -->` en markdown. */
  function toggleComment(text, selStart, selEnd, markdown) {
    if (CustomSyntax.active()) {
      const prefix = CustomSyntax.commentPrefix();
      return prefix ? toggleLinePrefix(text, selStart, selEnd, prefix + ' ')
        : { rangeStart: selStart, rangeEnd: selStart, replacement: '', cursorStart: selStart, cursorEnd: selEnd };
    }
    if (!markdown) return toggleLinePrefix(text, selStart, selEnd, '% ');
    const start = Math.min(selStart, selEnd);
    const end = Math.max(selStart, selEnd);
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEndSearch = text.indexOf('\n', end);
    const lineEnd = lineEndSearch === -1 ? text.length : lineEndSearch;
    const lines = text.slice(lineStart, lineEnd).split('\n');
    const allCommented = lines.every(l => l.trim() === '' || HTML_COMMENT.test(l));
    const replacement = lines.map(l => {
      if (l.trim() === '') return l;
      if (allCommented) return HTML_COMMENT.exec(l)[1];
      return HTML_COMMENT.test(l) ? l : `<!-- ${l} -->`;
    }).join('\n');
    return { rangeStart: lineStart, rangeEnd: lineEnd, replacement, cursorStart: lineStart, cursorEnd: lineStart + replacement.length };
  }

  /**
   * Bascule le titre de niveau `level` (1-5) de la ligne du curseur : `== Titre ==`, ou
   * `## Titre` si `markdown`. Même niveau dans la syntaxe préférée : retire ; tout autre
   * titre (autre niveau ou autre syntaxe) est converti, jamais empilé.
   */
  function toggleHeading(text, selStart, selEnd, level, markdown = false) {
    const depth = Math.min(5, Math.max(1, level));
    const start = Math.min(selStart, selEnd);
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEndSearch = text.indexOf('\n', lineStart);
    const lineEnd = lineEndSearch === -1 ? text.length : lineEndSearch;
    const line = text.slice(lineStart, lineEnd);

    const custom = CustomSyntax.active();
    if (custom) {
      const found = custom.heading.exec(line);
      const content = (found ? found[2] : line).trim();
      const marker = custom.config.headingMarker.repeat(depth);
      let customLine;
      if (found && found[1].length === depth) customLine = content;
      else if (custom.config.headingPrefix) customLine = `${marker} ${content}`;
      else customLine = `${marker} ${content} ${marker}`;
      const pos = lineStart + customLine.length;
      return { rangeStart: lineStart, rangeEnd: lineEnd, replacement: customLine, cursorStart: pos, cursorEnd: pos };
    }

    // Les regex du parseur : un marqueur mal équilibré ("== foo =") n'est pas un titre.
    const t2t = Txt2TagsRegexes.title.exec(line);
    const md = Txt2TagsRegexes.markdownHeading.exec(line);
    const current = markdown ? md : t2t;
    const content = (t2t ? t2t[2] : md ? md[2] : line).trim();
    let newLine;
    if (current && current[1].length === depth) {
      newLine = content;
    } else if (markdown) {
      newLine = `${'#'.repeat(depth)} ${content}`;
    } else {
      const marker = '='.repeat(depth);
      const label = (t2t && t2t[3]) || '';
      newLine = `${marker} ${content} ${marker}${label ? `[${label}]` : ''}`;
    }
    const cursor = lineStart + newLine.length;
    return { rangeStart: lineStart, rangeEnd: lineEnd, replacement: newLine, cursorStart: cursor, cursorEnd: cursor };
  }

  /** Saisie libre réduite à un nom de `#tag` valide (sans le `#`), `null` s'il n'en reste rien. */
  function cleanTagName(input) {
    return input.trim().replace(/^#+/, '').trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{M}0-9_-]/gu, '') || null;
  }

  /** `#name` à insérer à la place de `from`..`to`, avec les espaces qui le gardent reconnu comme tag. */
  function tagInsertion(text, from, to, name) {
    const before = text[from - 1];
    const after = text[to];
    const prefix = before !== undefined && !/[\s([{]/.test(before) ? ' ' : '';
    const suffix = after !== undefined && /[\p{L}\p{N}_#-]/u.test(after) ? ' ' : '';
    return `${prefix}#${name}${suffix}`;
  }

  // --- Gestion des listes (round 32/34 zettelium-android) -----------------

  /**
   * Reconnaît une ligne de liste txt2tags (`-`/`+`/`:`) et sépare son
   * marqueur (indent compris) de son contenu — `null` si `line` n'est pas un
   * item de liste. Essaie d'abord la grammaire d'OUVERTURE du parseur
   * (`Txt2TagsRegexes.list`/`numlist`/`deflist`, qui exige un contenu non
   * vide après le marqueur), puis `Txt2TagsRegexes.listClose` (marqueur
   * seul, sans contenu — la même regex que le parseur utilise pour repérer
   * la fin d'une liste) : sans ce second essai, une ligne "- " vide ne
   * serait reconnue comme item de liste par aucune des trois premières
   * regex (leur lookahead exige un caractère non-espace après le marqueur),
   * cassant la sortie de liste sur item vide de `continueListOnNewline`.
   */
  function listMarkerOf(line) {
    let m = Txt2TagsRegexes.list.exec(line);
    if (m) return { prefix: line.slice(0, m[0].length), content: line.slice(m[0].length).trim() };
    m = Txt2TagsRegexes.numlist.exec(line);
    if (m) return { prefix: line.slice(0, m[0].length), content: line.slice(m[0].length).trim() };
    m = Txt2TagsRegexes.deflist.exec(line);
    if (m) return { prefix: `${m[1]}: `, content: m[3].trim() };
    m = Txt2TagsRegexes.listClose.exec(line);
    if (m) return { prefix: `${m[1]}${m[2]} `, content: '' };
    return null;
  }

  /**
   * Continuation automatique du marqueur de liste à l'Entrée : `text`/
   * `cursor` = texte et position du curseur juste APRÈS l'insertion d'un
   * unique "\n" par l'utilisateur — ne doit être appelé que pour une frappe
   * Entrée isolée, jamais un collage multi-lignes (voir editor.js, filtré
   * sur `InputEvent.inputType === 'insertLineBreak'`). Si la ligne qui
   * vient de se terminer est un item de liste NON VIDE, reconduit le même
   * marqueur (indent/type identiques) sur la nouvelle ligne ; si elle ne
   * contenait QUE le marqueur (item vide), le retire au lieu de le
   * reconduire — convention "ligne vide = sortir de la liste", plutôt que
   * d'empiler des marqueurs vides indéfiniment. `null` si la ligne
   * précédente n'était pas un item de liste (rien à faire).
   *
   * Cas particulier des cases à cocher (`- [ ] tâche`, round 34, demande
   * utilisateur explicite) : continuer un item non ordonné qui EST une case
   * à cocher insère une case FRAÎCHE (toujours décochée, `"[ ] "`) sur la
   * ligne suivante plutôt que de répéter juste `"- "` (qui perdrait la
   * convention case à cocher dès le deuxième item) ; un item "vide" au sens
   * de la sortie de liste devient alors "case sans libellé" plutôt que
   * "rien après le marqueur". Restreint aux listes non ordonnées (marqueur
   * `-`) — même restriction que le rendu de l'aperçu (render.js), une liste
   * numérotée/de définition n'a pas vocation à porter des cases.
   */
  function continueListOnNewline(text, cursor) {
    if (cursor <= 0 || text[cursor - 1] !== '\n') return null;
    const prevLineEnd = cursor - 1;
    const prevLineStart = text.lastIndexOf('\n', prevLineEnd - 1) + 1;
    const marker = listMarkerOf(text.slice(prevLineStart, prevLineEnd));
    if (!marker) return null;
    const withoutTrailingSpace = marker.prefix.slice(0, -1);
    const markerChar = withoutTrailingSpace[withoutTrailingSpace.length - 1];
    const isUnordered = markerChar === '-' || markerChar === '*';
    const checkbox = isUnordered ? Txt2TagsChecklist.parseCheckbox(marker.content) : null;
    const isEmpty = checkbox ? checkbox.label === '' : marker.content === '';
    if (isEmpty) {
      return { rangeStart: prevLineStart, rangeEnd: cursor, replacement: '', cursorStart: prevLineStart, cursorEnd: prevLineStart };
    }
    const insertion = checkbox ? marker.prefix + '[ ] ' : marker.prefix;
    const newCursor = cursor + insertion.length;
    return { rangeStart: cursor, rangeEnd: cursor, replacement: insertion, cursorStart: newCursor, cursorEnd: newCursor };
  }

  const LIST_INDENT_UNIT = '  ';
  const LIST_MARKER_LINE = /^( *)([-*+:]) /;

  function transformListLines(text, selStart, selEnd, transform) {
    const start = Math.min(selStart, selEnd);
    const end = Math.max(selStart, selEnd);
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEndSearch = text.indexOf('\n', end);
    const lineEnd = lineEndSearch === -1 ? text.length : lineEndSearch;
    const block = text.slice(lineStart, lineEnd);
    const newLines = block.split('\n').map(line => {
      const m = LIST_MARKER_LINE.exec(line);
      return m ? transform(line, m[1]) : line;
    });
    const newBlock = newLines.join('\n');
    const cursorEnd = Math.max(lineStart, lineEnd + (newBlock.length - block.length));
    return { rangeStart: lineStart, rangeEnd: lineEnd, replacement: newBlock, cursorStart: lineStart, cursorEnd };
  }

  /** Ajoute `LIST_INDENT_UNIT` avant le marqueur de chaque ligne de liste
   *  (`-`/`+`/`:`) couverte par la sélection — fait descendre l'item d'un
   *  niveau d'imbrication. Les lignes qui ne sont pas des items de liste
   *  sont laissées telles quelles (pas d'indentation générique de
   *  paragraphe). */
  function indentListLines(text, selStart, selEnd) {
    return transformListLines(text, selStart, selEnd, line => LIST_INDENT_UNIT + line);
  }

  /** Retire jusqu'à `LIST_INDENT_UNIT` d'espaces en tête de chaque ligne de
   *  liste sélectionnée — sans effet sur une ligne déjà à la racine (indent
   *  0) ou qui n'est pas un item de liste. */
  function dedentListLines(text, selStart, selEnd) {
    return transformListLines(text, selStart, selEnd, (line, indent) =>
      line.slice(Math.min(indent.length, LIST_INDENT_UNIT.length)));
  }

  const WORD_CHAR = /[\p{L}\p{N}_]/u;

  /** Sélection d'un double-clic en `offset` : le mot (lettres/chiffres/`_`), sinon
   *  la suite d'espaces, sinon le seul caractère. Un offset en fin de mot (moitié
   *  droite de sa dernière lettre) retient ce mot. Jamais à travers un retour à
   *  la ligne. Renvoie [début, fin]. */
  function wordRangeAt(text, offset) {
    const at = i => (i >= 0 && i < text.length ? text[i] : '');
    let i = offset;
    if (!WORD_CHAR.test(at(i)) && WORD_CHAR.test(at(i - 1))) i -= 1;
    const c = at(i);
    if (c === '') return [offset, offset];
    const same = WORD_CHAR.test(c) ? ch => WORD_CHAR.test(ch)
      : (c === ' ' || c === '\t') ? ch => ch === ' ' || ch === '\t'
      : null;
    if (!same) return [i, i + 1];
    let a = i, b = i + 1;
    while (a > 0 && same(text[a - 1])) a--;
    while (b < text.length && same(text[b])) b++;
    return [a, b];
  }

  /** Sélection d'un triple-clic en `offset` : la ligne, sans son retour à la ligne. */
  function lineRangeAt(text, offset) {
    const a = text.lastIndexOf('\n', offset - 1) + 1;
    const nl = text.indexOf('\n', offset);
    return [a, nl === -1 ? text.length : nl];
  }

  return { toggleItalic, toggleComment, cleanTagName, tagInsertion,
    wrapInline, toggleLinePrefix, toggleHeading,
    continueListOnNewline, indentListLines, dedentListLines,
    wordRangeAt, lineRangeAt,
  };
})();
