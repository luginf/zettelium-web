'use strict';
// Monochrome inline SVG icons (`fill`/`stroke: currentColor`, follows the
// button's own text color) — replaces colored emoji glyphs (🔗💾👁✏️🔢🕘♻️
// ⚙📁🏷 etc.) per explicit user request ("de façon générale ne mets pas
// d'icone colorée si possible"). Mostly simple Feather-style stroke icons
// (well-known, simple single/double-path shapes, safe to reproduce exactly)
// plus two hand-drawn ones (settings gear, hash) where no simple standard
// icon fit. Where Android reuses the *same* Material icon for two
// different actions (e.g. `Icons.Filled.Link` for both backlinks and
// "insert link"), this reuses the same SVG here too.
const Icons = (() => {
  const strokeSvg = (paths, size) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

  // Feather "link" — reused for both the backlinks button and "Insérer un
  // lien", same as Android reusing Icons.Filled.Link for both.
  const link = (size = 18) => strokeSvg(
    '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>' +
    '<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>', size);

  // Feather "save" (floppy disk).
  const save = (size = 18) => strokeSvg(
    '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>' +
    '<polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>', size);

  // Feather "eye" / "eye-off" — preview/edit toggle.
  const eye = (size = 18) => strokeSvg(
    '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>', size);
  const eyeOff = (size = 18) => strokeSvg(
    '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>' +
    '<line x1="1" y1="1" x2="23" y2="23"/>', size);

  // Feather "edit-2" (plain pencil) — reused for both the preview toggle's
  // "switch to edit" state and "Renommer", same as Android reusing
  // Icons.Filled.Edit for both.
  const edit = (size = 18) => strokeSvg('<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>', size);

  // Hash/number glyph — no simple standard "insert ID" icon exists; a
  // literal "#" reads reasonably for "insert a generated identifier".
  const hash = (size = 18) => strokeSvg(
    '<line x1="5" y1="9" x2="19" y2="9"/><line x1="5" y1="15" x2="19" y2="15"/>' +
    '<line x1="9" y1="4" x2="7" y2="20"/><line x1="16" y1="4" x2="14" y2="20"/>', size);

  // Feather "clock" — create backup (Android's History icon is a clock
  // with a back-arrow; a plain clock reads the same at this size).
  const clock = (size = 18) => strokeSvg(
    '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>', size);

  // Feather "rotate-ccw" — restore backup.
  const restore = (size = 18) => strokeSvg(
    '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>', size);

  // Feather "tool" (wrench) — repair Zettelkasten links (Android:
  // Icons.Filled.Build).
  const wrench = (size = 18) => strokeSvg(
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>', size);

  // Feather "tag".
  const tag = (size = 18) => strokeSvg(
    '<path d="M20.59 13.41L13.42 20.58a2 2 0 0 1-2.83 0L2.59 12.59a2 2 0 0 1 0-2.83l7.17-7.17A2 2 0 0 1 12 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-.41 1.41z"/>' +
    '<circle cx="7.5" cy="7.5" r="1.2" fill="currentColor"/>', size);

  // Simple stacked-triangles "sort" glyph — one icon for the sort toggle
  // regardless of state, the tooltip text says which order is active.
  const sort = (size = 18) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor">` +
    '<polygon points="12,4 16,9 8,9"/><polygon points="12,20 16,15 8,15"/></svg>';

  // Gear/settings — hand-drawn (ring + 8 teeth), no simple standard icon
  // reused elsewhere in this set fit closely enough to justify borrowing.
  function gear(size = 18) {
    let teeth = '';
    for (let i = 0; i < 8; i++) {
      teeth += `<rect x="10.7" y="1.2" width="2.6" height="3.6" rx="1" transform="rotate(${i * 45} 12 12)"/>`;
    }
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor">` +
      '<circle cx="12" cy="12" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/>' +
      teeth + '</svg>';
  }

  // Material "toc" (AutoMirrored.Filled.Toc) — 3 lines + 3 trailing dots,
  // exact shape requested by the user, already in use in template.html.
  const toc = (size = 20) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor">` +
    '<path d="M4,18h9v-2H4V18z M4,13h9v-2H4V13z M4,6v2h9V6H4z M18.5,15c0.83,0,1.5,-0.67,1.5,-1.5S19.33,12,18.5,12' +
    'S17,12.67,17,13.5S17.67,15,18.5,15z M18.5,20c0.83,0,1.5,-0.67,1.5,-1.5S19.33,17,18.5,17s-1.5,0.67,-1.5,1.5' +
    'S17.67,20,18.5,20z M18.5,10c0.83,0,1.5,-0.67,1.5,-1.5S19.33,7,18.5,7S17,7.67,17,8.5S17.67,10,18.5,10z"/></svg>';

  // Épingle ; pleine quand la table est épinglée.
  const pin = (size = 18, filled = false) => strokeSvg(
    `<path d="M9 4h6l-1 6 4 4H6l4-4z" fill="${filled ? 'currentColor' : 'none'}"/>` +
    '<line x1="12" y1="14" x2="12" y2="21"/>', size);

  // Feather "trash-2" — supprimer une note (Android : Icons.Filled.Delete).
  const trash = (size = 18) => strokeSvg(
    '<polyline points="3 6 5 6 21 6"/>' +
    '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>' +
    '<line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>', size);

  // Feather "folder" — lignes du navigateur de destination dans le
  // dialogue "Déplacer" (Android : Icons.Filled.Folder).
  const folder = (size = 18) => strokeSvg(
    '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>', size);

  // Feather "search" — "Rechercher dans la note" (menu ⋮ de l'éditeur).
  const search = (size = 18) => strokeSvg(
    '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>', size);

  // Feather "copy" — "Dupliquer" une note (deux rectangles décalés).
  const copy = (size = 18) => strokeSvg(
    '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>' +
    '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', size);

  // Feather "file-plus" — "Nouvelle note".
  const filePlus = (size = 18) => strokeSvg(
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>' +
    '<polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/>', size);

  // "123" (tracé maison) : insérer un ID.
  const digits = (size = 18) => strokeSvg(
    '<path d="M3 9l2-2v10"/><path d="M9 8.5c.3-1 1-1.5 2-1.5s2 .7 2 2c0 2-4 4.5-4 8h4"/><path d="M16 7h5l-3 4c2 0 3 1.2 3 3s-1.2 3-2.8 3c-1 0-1.8-.4-2.2-1.2"/>', size);

  // Feather "sliders" : sous-menu Maintenance.
  const sliders = (size = 18) => strokeSvg(
    '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>', size);

  // Feather "share-2" (trois noeuds relies) - "Graphe des liens".
  const graph = (size = 18) => strokeSvg(
    '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>' +
    '<line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>', size);

  // Feather "crosshair" — "Aller à l'ID Zettelkasten" (localiser/naviguer).
  const crosshair = (size = 18) => strokeSvg(
    '<circle cx="12" cy="12" r="10"/><line x1="22" y1="12" x2="18" y2="12"/>' +
    '<line x1="6" y1="12" x2="2" y2="12"/><line x1="12" y1="6" x2="12" y2="2"/><line x1="12" y1="22" x2="12" y2="18"/>', size);

  // Feather "list" — bascule "Liste" du menu contextuel (round 32 Android).
  const list = (size = 18) => strokeSvg(
    '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>' +
    '<line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>', size);

  // Feather "check-square" — bascule "Case à cocher" du menu contextuel (round 32 Android).
  const checkSquare = (size = 18) => strokeSvg(
    '<polyline points="9 11 12 14 22 4"/>' +
    '<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>', size);

  // Feather "star" — favoris (round 28 Android). `filled` bascule entre le
  // contour (non favori) et le remplissage plein (favori) — même glyphe,
  // pas deux SVG distincts.
  const star = (size = 18, filled = false) => filled
    ? `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor">` +
      '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26"/></svg>'
    : strokeSvg('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26"/>', size);

  // Feather "globe" — bascule de portée "Tous les dépôts" (round 27a Android).
  const globe = (size = 18) => strokeSvg(
    '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>' +
    '<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>', size);

  // Feather "droplet" — couleur d'identification par dépôt (round 22 :
  // pas de glyphe "palette" simple/bien connu dans ce sous-ensemble de
  // Feather déjà utilisé ici, une goutte de peinture reste un symbole
  // clair pour "couleur" sans en dessiner un nouveau à la main).
  const droplet = (size = 18) => strokeSvg(
    '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>', size);

  // Feather "maximize-2" / "minimize-2" — mode sans distraction (round 24) :
  // maximize (flèches vers l'extérieur) pour l'activer depuis le menu ⋮,
  // minimize (flèches vers l'intérieur) pour le bouton flottant qui permet
  // d'en sortir une fois le bandeau masqué.
  const maximize = (size = 18) => strokeSvg(
    '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/>' +
    '<line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>', size);
  const minimize = (size = 18) => strokeSvg(
    '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/>' +
    '<line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>', size);

  // Feather "lock" / "unlock" — notes chiffrées façon QOwnNotes (round 27 Android, ported
  // ici) : `lock` pour l'indicateur de barre d'appli et l'entrée de menu "Chiffrer la
  // note", `unlock` pour "Déchiffrer la note" — même réutilisation qu'Android
  // (Icons.Filled.Lock / Icons.Filled.LockOpen).
  const lock = (size = 18) => strokeSvg(
    '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>', size);
  const unlock = (size = 18) => strokeSvg(
    '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>', size);

  // Feather "pause" : minuteur de greffon en pause.
  const pause = (size = 18) => strokeSvg(
    '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>', size);

  return { link, save, pause, eye, eyeOff, edit, hash, clock, restore, wrench, tag, sort, gear, toc, pin, trash, folder, search, copy, filePlus, crosshair, graph, list, checkSquare, star, globe, droplet, maximize, minimize, lock, unlock, digits, sliders };
})();
