'use strict';
// Balisage personnalisé (réglage "balisage préféré" = custom) : table de délimiteurs
// pour les styles en ligne, le titre et le commentaire. Listes, tableaux, liens, images
// et blocs de code restent ceux de txt2tags. Une seule préférence pour toute l'application :
// `CustomSyntax.active()` est lu par le parseur, la coloration, la TOC et le menu de mise en forme.
const CustomSyntax = (() => {
  const SEP = '\u00A6';
  const DEFAULTS = {
    bold: '**', italic: '//', underline: '__', strike: '--', mono: '``',
    headingMarker: '=', headingPrefix: false, comment: '%',
  };

  function decode(s) {
    const p = typeof s === 'string' && s ? s.split(SEP) : null;
    if (!p || p.length < 8) return { ...DEFAULTS };
    return {
      bold: p[0], italic: p[1], underline: p[2], strike: p[3], mono: p[4],
      headingMarker: p[5], headingPrefix: p[6] === '1', comment: p[7],
    };
  }

  function encode(c) {
    return [c.bold, c.italic, c.underline, c.strike, c.mono, c.headingMarker, c.headingPrefix ? '1' : '0', c.comment].join(SEP);
  }

  /** Clé i18n de l'erreur si la table est inutilisable, sinon null. */
  function validate(c) {
    const styles = [c.bold, c.italic, c.underline, c.strike, c.mono].filter(s => s !== '');
    if (styles.some(s => /\s/.test(s))) return 'custom.errSpace';
    if (new Set(styles).size !== styles.length) return 'custom.errDuplicate';
    if ([...c.headingMarker].length !== 1 || /\s/.test(c.headingMarker)) return 'custom.errHeading';
    if (/\s/.test(c.comment)) return 'custom.errSpace';
    return null;
  }

  const esc = s => s.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');

  function inline(d) {
    if (!d) return null;
    if (d.length === 1) {
      const c = esc(d);
      return new RegExp(`(?<![\\w\\\\${c}])${c}(?![\\s${c}])([^${c}]*(?<![\\s${c}]))${c}(?![\\w${c}])`);
    }
    return new RegExp(`${esc(d)}([^\\s](?:.*?[^\\s])?${esc(d[d.length - 1])}*)${esc(d)}`);
  }

  let _active = null;

  function compile(config) {
    const m = esc(config.headingMarker);
    const heading = config.headingPrefix
      ? new RegExp(`^(${m}{1,6})\\s+(.*?)\\s*${m}*\\s*$`)
      : new RegExp(`^ *(${m}{1,5})([^${m}](?:.*[^${m}])?)\\1\\s*$`);
    const bold = inline(config.bold), italic = inline(config.italic), underline = inline(config.underline);
    const strike = inline(config.strike), mono = inline(config.mono);
    const markup = [bold, italic, underline, strike].filter(Boolean);
    return {
      config, bold, italic, underline, strike, mono, heading,
      markupG: markup.map(re => new RegExp(re.source, re.flags + 'g')),
    };
  }

  /** null désactive le mode ; une table invalide le désactive aussi. */
  function set(config) {
    _active = config && !validate(config) ? compile(config) : null;
  }

  const active = () => _active;
  const bold = () => _active ? _active.config.bold : '**';
  const underline = () => _active ? _active.config.underline : '__';
  const strike = markdown => _active ? _active.config.strike : (markdown ? '~~' : '--');
  const commentPrefix = () => _active && _active.config.comment ? _active.config.comment : null;

  return { DEFAULTS, decode, encode, validate, set, active, bold, underline, strike, commentPrefix };
})();
