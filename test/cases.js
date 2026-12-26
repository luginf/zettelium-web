'use strict';
// Test cases for the ported txt2tags parser/inline engine — derived from
// zettelium-android's Kotlin test suites
// (app/src/test/java/com/zettelium/app/parser/Txt2TagsParserTest.kt and
// Txt2TagsInlineTest.kt), themselves derived from txt2tags_perl/t/ (see
// PLAN.md section 6). Checks the same behaviors on the JS port, adapted to
// plain-object ASTs (`{ type: '...', ... }`) instead of Kotlin sealed
// classes. Assumes Txt2TagsRegexes/ast.js/Txt2TagsInline/Txt2TagsParser are
// already in scope — see test/run.js, which concatenates the txt2tags
// sources with this file before executing.
const test = require('node:test');
const assert = require('node:assert/strict');

// --- Titres ----------------------------------------------------------------

test('balanced titles from level 1 to 5', () => {
  const blocks = Txt2TagsParser.parse(
    [
      '= Title Level 1 =',
      '== Title Level 2 ==',
      '=== Title Level 3 ===',
      '==== Title Level 4 ====',
      '===== Title Level 5 =====',
    ].join('\n'));
  assert.equal(blocks.length, 5);
  blocks.forEach((block, index) => {
    assert.equal(block.type, 'Heading');
    assert.equal(block.level, index + 1);
  });
});

test('title with label', () => {
  const blocks = Txt2TagsParser.parse('= Title Level 1 =[lab_el-1]');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].label, 'lab_el-1');
});

test('surrounding and inner spaces are trimmed', () => {
  const blocks = Txt2TagsParser.parse('===     Title Level 3      ===');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].level, 3);
  assert.deepEqual(blocks[0].inlines, [Text('Title Level 3')]);
});

test('unbalanced equal signs are not a title', () => {
  const blocks = Txt2TagsParser.parse('=Not Title');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'Paragraph');
});

test('deeper than level 5 is not a title', () => {
  const blocks = Txt2TagsParser.parse('======Not Title 6======');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'Paragraph');
});

test('numbered vs unnumbered title marker', () => {
  const eq = Txt2TagsParser.parse('= Title =')[0];
  const plus = Txt2TagsParser.parse('+ Title +')[0];
  assert.equal(eq.numbered, true);
  assert.equal(plus.numbered, false);
});

test('markdown atx heading is recognised alongside txt2tags titles', () => {
  const h2 = Txt2TagsParser.parse('## Hello')[0];
  assert.equal(h2.level, 2);
  assert.deepEqual(h2.inlines, [Text('Hello')]);

  const trailingHashes = Txt2TagsParser.parse('# Hello #')[0];
  assert.deepEqual(trailingHashes.inlines, [Text('Hello')]);
});

// --- Paragraphes & commentaires ---------------------------------------------

test('blank line separates paragraphs', () => {
  const blocks = Txt2TagsParser.parse('first para\n\nsecond para');
  assert.equal(blocks.length, 2);
  assert.ok(blocks.every(b => b.type === 'Paragraph'));
});

test('single line comment is not rendered as paragraph', () => {
  const blocks = Txt2TagsParser.parse('% just a comment');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'Comment');
  assert.deepEqual(blocks[0].lines, ['% just a comment']);
});

test('comment block is captured verbatim', () => {
  const blocks = Txt2TagsParser.parse(
    ['%%%', 'hidden line one', 'hidden line two', '%%%', 'visible paragraph'].join('\n'));
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'Comment');
  assert.deepEqual(blocks[0].lines, ['hidden line one', 'hidden line two']);
  assert.deepEqual(blocks[1], Paragraph([Text('visible paragraph')]));
});

// --- Barre horizontale -------------------------------------------------------

test('horizontal bar', () => {
  const blocks = Txt2TagsParser.parse('--------------------');
  assert.deepEqual(blocks, [HorizontalRule('-')]);
});

// --- Listes ------------------------------------------------------------------

test('simple unordered list', () => {
  const blocks = Txt2TagsParser.parse(
    ['- Use the hyphen to prefix list items.', '- There must be one space after the hyphen.'].join('\n'));
  assert.equal(blocks.length, 1);
  const list = blocks[0];
  assert.equal(list.type, 'ListNode');
  assert.equal(list.ordered, false);
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[0].inlines, [Text('Use the hyphen to prefix list items.')]);
});

test('numbered list', () => {
  const blocks = Txt2TagsParser.parse('+ one\n+ two');
  const list = blocks[0];
  assert.equal(list.ordered, true);
  assert.equal(list.items.length, 2);
});

// "*" est un alias markdown de "-" pour les listes non ordonnées (déviation
// web-only, demande utilisateur explicite — voir CLAUDE.md).
test('asterisk is a markdown-style alias for the unordered list marker', () => {
  const blocks = Txt2TagsParser.parse('* Use the asterisk to prefix list items.\n* Second item.');
  assert.equal(blocks.length, 1);
  const list = blocks[0];
  assert.equal(list.type, 'ListNode');
  assert.equal(list.ordered, false);
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[0].inlines, [Text('Use the asterisk to prefix list items.')]);
});

test('a leading **bold** paragraph is not mistaken for an asterisk list item', () => {
  const blocks = Txt2TagsParser.parse('**bold** at the start of a line');
  assert.equal(blocks[0].type, 'Paragraph');
});

test('asterisk and hyphen markers at the same level merge into one unordered list', () => {
  const blocks = Txt2TagsParser.parse('- first\n* second');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'ListNode');
  assert.equal(blocks[0].items.length, 2);
});

test('not a list without exactly one space after the marker', () => {
  const noSpace = Txt2TagsParser.parse('-This is not a list (no space)');
  assert.equal(noSpace[0].type, 'Paragraph');

  const twoSpaces = Txt2TagsParser.parse('-    This is not a list (more than one space)');
  assert.equal(twoSpaces[0].type, 'Paragraph');
});

test('nested sublist', () => {
  const blocks = Txt2TagsParser.parse(
    ['- Mother item one', '- Mother item two', '  - Sub item one', '  - Sub item two'].join('\n'));
  const list = blocks[0];
  assert.equal(list.items.length, 2);
  assert.equal(list.items[0].children.length, 0);
  assert.equal(list.items[1].children.length, 1);
  const sublist = list.items[1].children[0];
  assert.equal(sublist.type, 'ListNode');
  assert.equal(sublist.items.length, 2);
});

test('going back to a shallower level closes the deeper sublists', () => {
  const blocks = Txt2TagsParser.parse(
    ['- Level 1', '  - Level 2', '    - Level 3', '- Level 1 again'].join('\n'));
  const list = blocks[0];
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[1].inlines, [Text('Level 1 again')]);
  assert.equal(list.items[1].children.length, 0);
});

test('a blank line closes the list', () => {
  // Simplification Zettelium : une seule ligne vide suffit à refermer une
  // liste (voir la note de simplification en tête de parser.js).
  const blocks = Txt2TagsParser.parse('- item one\n- item two\n\nplain paragraph');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'ListNode');
  assert.deepEqual(blocks[1], Paragraph([Text('plain paragraph')]));
});

// --- Tableaux ------------------------------------------------------------------

test('simple table row', () => {
  const blocks = Txt2TagsParser.parse('| Cell 1 | Cell 2 | Cell 3');
  const table = blocks[0];
  assert.equal(table.type, 'Table');
  const row = table.rows[0];
  assert.equal(row.isHeader, false);
  assert.equal(row.cells.length, 3);
  assert.deepEqual(row.cells[0].inlines, [Text('Cell 1')]);
});

test('header row uses double pipe', () => {
  const blocks = Txt2TagsParser.parse('|| Cell 1 | Cell 2 | Cell 3 |');
  assert.equal(blocks[0].rows[0].isHeader, true);
});

test('multi row table', () => {
  const blocks = Txt2TagsParser.parse(
    ['|| Header A | Header B |', '| a1 | b1 |', '| a2 | b2 |'].join('\n'));
  const table = blocks[0];
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].isHeader, true);
  assert.equal(table.rows[1].isHeader, false);
});

// --- Blocs de code ---------------------------------------------------------------

test('single line verbatim', () => {
  const blocks = Txt2TagsParser.parse('``` A verbatim line.');
  const code = blocks[0];
  assert.equal(code.type, 'CodeBlock');
  assert.equal(code.kind, 'verbatim');
  assert.deepEqual(code.lines, ['A verbatim line.']);
});

test('verbatim area block', () => {
  const blocks = Txt2TagsParser.parse(
    ['```', 'A verbatim area delimited', '       by lines with marks.', '```'].join('\n'));
  const code = blocks[0];
  assert.equal(code.kind, 'verbatim');
  assert.deepEqual(code.lines, ['A verbatim area delimited', '       by lines with marks.']);
});

test('unterminated verbatim block is closed at EOF', () => {
  const blocks = Txt2TagsParser.parse(
    ['```', 'The end of the file (EOF) closes', 'the currently open verbatim area.'].join('\n'));
  assert.equal(blocks[0].lines.length, 2);
});

test('no space between mark and contents is not a verbatim line', () => {
  const blocks = Txt2TagsParser.parse('```Not a verbatim line, need one space after mark.');
  assert.equal(blocks[0].type, 'Paragraph');
});

test('verbatim block with a language identifier is not interpreted', () => {
  const blocks = Txt2TagsParser.parse(
    ['```kotlin', '// not a comment', '**not bold**'].join('\n'));
  const code = blocks[0];
  assert.equal(code.type, 'CodeBlock');
  assert.equal(code.kind, 'verbatim');
  assert.deepEqual(code.lines, ['// not a comment', '**not bold**']);
});

test('a non-nude closing line is treated as code block content, not a real close', () => {
  const blocks = Txt2TagsParser.parse(
    ['```kotlin', '```texte', '```'].join('\n'));
  const code = blocks[0];
  assert.equal(code.kind, 'verbatim');
  assert.deepEqual(code.lines, ['```texte']);
});

// --- Bout en bout ------------------------------------------------------------------

test('empty document produces no blocks', () => {
  assert.deepEqual(Txt2TagsParser.parse(''), []);
});

test('mixed document keeps blocks in order', () => {
  const blocks = Txt2TagsParser.parse(
    ['= Title =', '', 'A paragraph with **bold** text.', '', '- item one', '- item two', '', '| a | b |'].join('\n'));
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].type, 'Heading');
  assert.equal(blocks[1].type, 'Paragraph');
  assert.equal(blocks[2].type, 'ListNode');
  assert.equal(blocks[3].type, 'Table');
});

// --- Inline (Txt2TagsInlineTest.kt) -----------------------------------------

test('bold italic underline strike mono', () => {
  assert.deepEqual(Txt2TagsInline.parse('**bold**'), [Bold([Text('bold')])]);
  assert.deepEqual(Txt2TagsInline.parse('//ital//'), [Italic([Text('ital')])]);
  assert.deepEqual(Txt2TagsInline.parse('__undr__'), [Underline([Text('undr')])]);
  assert.deepEqual(Txt2TagsInline.parse('--strk--'), [Strike([Text('strk')])]);
  assert.deepEqual(Txt2TagsInline.parse('``mono``'), [Mono('mono')]);
});

test('marks must be glued to their content, spaced marks are not recognised', () => {
  assert.deepEqual(Txt2TagsInline.parse('** bold**'), [Text('** bold**')]);
  assert.deepEqual(Txt2TagsInline.parse('**bold **'), [Text('**bold **')]);
  assert.deepEqual(Txt2TagsInline.parse('** bold **'), [Text('** bold **')]);
});

test('repetition is greedy, outer marks win', () => {
  const result = Txt2TagsInline.parse('****bold****');
  assert.deepEqual(result, [Bold([Text('**bold**')])]);
});

test('no content between marks is not recognised', () => {
  assert.deepEqual(Txt2TagsInline.parse('****'), [Text('****')]);
  assert.deepEqual(Txt2TagsInline.parse('// //'), [Text('// //')]);
});

test('nesting bold and italic', () => {
  const result = Txt2TagsInline.parse('**bo //ld// ne**');
  assert.equal(result.length, 1);
  assert.equal(result[0].type, 'Bold');
  assert.ok(result[0].children.some(c => c.type === 'Italic'));
});

test('plain paragraph text is untouched', () => {
  assert.deepEqual(Txt2TagsInline.parse('just plain text'), [Text('just plain text')]);
});

test('bare url is recognised as an autolink', () => {
  const result = Txt2TagsInline.parse('see http://example.com/dir/ for details');
  assert.equal(result.length, 3);
  assert.deepEqual(result[0], Text('see '));
  assert.equal(result[1].type, 'Link');
  assert.equal(result[1].target, 'http://example.com/dir/');
  assert.deepEqual(result[2], Text(' for details'));
});

test('www without protocol is guessed as a link', () => {
  const result = Txt2TagsInline.parse('www.domain.com');
  assert.equal(result.length, 1);
  assert.equal(result[0].type, 'Link');
  assert.equal(result[0].target, 'www.domain.com');
});

test('email is recognised as a link', () => {
  const result = Txt2TagsInline.parse('user@domain.com');
  assert.equal(result.length, 1);
  assert.equal(result[0].target, 'user@domain.com');
});

test('labelled link', () => {
  const result = Txt2TagsInline.parse('[label http://example.com]');
  assert.equal(result.length, 1);
  assert.equal(result[0].type, 'Link');
  assert.equal(result[0].target, 'http://example.com');
  assert.deepEqual(result[0].label, [Text('label')]);
});

test('image reference', () => {
  const result = Txt2TagsInline.parse('[image.png]');
  assert.deepEqual(result, [Image('image.png')]);
});

test('image mixed with text', () => {
  const result = Txt2TagsInline.parse('Images [image.png] mixed with text.');
  assert.deepEqual(result[0], Text('Images '));
  assert.deepEqual(result[1], Image('image.png'));
  assert.deepEqual(result[2], Text(' mixed with text.'));
});

test('markdown image reference', () => {
  assert.deepEqual(Txt2TagsInline.parse('![a photo](image.png)'), [Image('image.png')]);
});

test('markdown image mixed with text', () => {
  const result = Txt2TagsInline.parse('Images ![alt](image.png) mixed with text.');
  assert.deepEqual(result[0], Text('Images '));
  assert.deepEqual(result[1], Image('image.png'));
  assert.deepEqual(result[2], Text(' mixed with text.'));
});

test('markdown image without alt text', () => {
  assert.deepEqual(Txt2TagsInline.parse('![](sub/dir/image.jpg)'), [Image('sub/dir/image.jpg')]);
});

test('zettelkasten link is recognised distinctly from a labelled link', () => {
  const result = Txt2TagsInline.parse('[[note.txt|20260702143012]]');
  assert.deepEqual(result, [ZkLink('note.txt', '20260702143012')]);
});

test('zettelkasten link mixed with text', () => {
  const result = Txt2TagsInline.parse('Voir [[autre.txt|20260702143012]] pour plus.');
  assert.deepEqual(result[0], Text('Voir '));
  assert.deepEqual(result[1], ZkLink('autre.txt', '20260702143012'));
  assert.deepEqual(result[2], Text(' pour plus.'));
});

// --- Render (no Kotlin counterpart — see render.js header comment) ---------

test('render escapes text and renders basic inline formatting', () => {
  const ast = Txt2TagsParser.parse('A **bold** & <danger>.');
  const html = Txt2TagsRender.renderAstToHtml(ast);
  assert.equal(html, '<p>A <b>bold</b> &amp; &lt;danger&gt;.</p>');
});

test('render treats raw/tagged/verbatim code blocks as escaped text (XSS-safety deviation, see render.js)', () => {
  const ast = Txt2TagsParser.parse('```\n<script>alert(1)</script>\n```');
  const html = Txt2TagsRender.renderAstToHtml(ast);
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<script>'));
});

test('render turns a checkbox list item into a checkbox input, stripping the marker from the label', () => {
  const ast = Txt2TagsParser.parse('- [ ] buy milk\n- [x] done');
  const indices = Txt2TagsChecklist.assignIndices(ast);
  const html = Txt2TagsRender.renderAstToHtml(ast, { checklistIndices: indices });
  assert.ok(html.includes('<li class="t2t-checklist-item"><input type="checkbox" class="t2t-checkbox" data-checkbox-index="0"><span>buy milk</span></li>'));
  assert.ok(html.includes('<li class="t2t-checklist-item"><input type="checkbox" class="t2t-checkbox" checked data-checkbox-index="1"><span>done</span></li>'));
});

test('render leaves an ordered list item with bracket-looking text as plain text, not a checkbox', () => {
  const ast = Txt2TagsParser.parse('+ [ ] not a checkbox');
  const html = Txt2TagsRender.renderAstToHtml(ast);
  assert.ok(!html.includes('t2t-checkbox'));
  assert.ok(html.includes('[ ] not a checkbox'));
});

// --- Editor syntax highlighting (highlight.js) ------------------------------

test('highlight wraps a heading line in hl-heading with a size class', () => {
  const html = Highlight.highlight('== A heading ==');
  assert.equal(html, '<span class="hl-line"><span class="hl-heading hl-h2">== A heading ==</span></span>\n');
});

test('highlight wraps a comment line in hl-comment', () => {
  const html = Highlight.highlight('% a comment');
  assert.equal(html, '<span class="hl-line"><span class="hl-comment">% a comment</span></span>\n');
});

test('highlight wraps inline bold markup in hl-markup within a plain line', () => {
  const html = Highlight.highlight('plain **bold** text');
  assert.equal(html, '<span class="hl-line">plain <span class="hl-markup">**bold**</span> text</span>\n');
});

test('highlight escapes HTML-sensitive characters', () => {
  const html = Highlight.highlight('a < b & c > d');
  assert.equal(html, '<span class="hl-line">a &lt; b &amp; c &gt; d</span>\n');
});

test('highlight does not interpret markup/headings inside a fenced code block (bare or with language), coloring it like a comment', () => {
  const html = Highlight.highlight(['```kotlin', '== not a heading ==', '**not bold**', '```'].join('\n'));
  assert.equal(html, [
    '<span class="hl-line"><span class="hl-code">```kotlin</span></span>',
    '<span class="hl-line"><span class="hl-code">== not a heading ==</span></span>',
    '<span class="hl-line"><span class="hl-code">**not bold**</span></span>',
    '<span class="hl-line"><span class="hl-code">```</span></span>',
  ].join('\n') + '\n');
});

test('highlight resumes normal markup after a code block closes', () => {
  const html = Highlight.highlight(['```', '**opaque**', '```', '**bold again**'].join('\n'));
  assert.ok(html.includes('<span class="hl-line"><span class="hl-code">**opaque**</span></span>'));
  assert.ok(html.includes('<span class="hl-markup">**bold again**</span>'));
});

test('highlight treats a non-nude closing line inside a code block as opaque content, still open', () => {
  const html = Highlight.highlight(['```kotlin', '```texte', '**still opaque**'].join('\n'));
  assert.ok(html.includes('<span class="hl-line"><span class="hl-code">```texte</span></span>'));
  assert.ok(html.includes('<span class="hl-line"><span class="hl-code">**still opaque**</span></span>'));
});

test('highlight treats a one-line code form as opaque without opening a persisting block', () => {
  const html = Highlight.highlight(['``` code here', '**bold after**'].join('\n'));
  assert.equal(html, [
    '<span class="hl-line"><span class="hl-code">``` code here</span></span>',
    '<span class="hl-line"><span class="hl-markup">**bold after**</span></span>',
  ].join('\n') + '\n');
});

// --- Txt2TagsSummary (plainText/extractTitle) — derived from Txt2TagsSummaryTest.kt ---

test('plainText flattens nested inline formatting', () => {
  const inlines = [
    Text('start '),
    Bold([Text('bold '), Italic([Text('and italic')])]),
    Text(' end'),
  ];
  assert.equal(Txt2TagsSummary.plainText(inlines), 'start bold and italic end');
});

test('plainText keeps underline and strike content without markers', () => {
  const inlines = [Underline([Text('underlined')]), Text(' '), Strike([Text('struck')])];
  assert.equal(Txt2TagsSummary.plainText(inlines), 'underlined struck');
});

test('plainText keeps verbatim text for mono, raw, and tagged inlines', () => {
  const inlines = [Mono('code'), Text(' '), RawInline('raw'), Text(' '), TaggedInline('tagged')];
  assert.equal(Txt2TagsSummary.plainText(inlines), 'code raw tagged');
});

test('plainText uses the label for a regular link, not the target', () => {
  const inlines = [Link([Text('click here')], 'http://example.com')];
  assert.equal(Txt2TagsSummary.plainText(inlines), 'click here');
});

test('plainText uses the target for a zettelkasten link, not the id', () => {
  const inlines = [ZkLink('Autre note.txt', '20260702143012')];
  assert.equal(Txt2TagsSummary.plainText(inlines), 'Autre note.txt');
});

test('plainText uses the path for an image', () => {
  const inlines = [Image('images/photo.png')];
  assert.equal(Txt2TagsSummary.plainText(inlines), 'images/photo.png');
});

test('extractTitle prefers the first non-empty heading', () => {
  const blocks = [
    Paragraph([Text('intro paragraph')]),
    Heading(1, [Text('First title')]),
    Heading(2, [Text('Second title')]),
  ];
  assert.equal(Txt2TagsSummary.extractTitle(blocks, 'file.txt'), 'First title');
});

test('extractTitle skips a blank heading and falls back to the first non-empty paragraph', () => {
  const blocks = [
    Heading(1, [Text('   ')]),
    Paragraph([Text('   ')]),
    Paragraph([Text('Real content')]),
  ];
  assert.equal(Txt2TagsSummary.extractTitle(blocks, 'file.txt'), 'Real content');
});

test('extractTitle falls back to the filename when no heading or paragraph has content', () => {
  const blocks = [Comment(['% just a comment']), HorizontalRule('-')];
  assert.equal(Txt2TagsSummary.extractTitle(blocks, 'file.txt'), 'file.txt');
});

test('extractTitle falls back on an empty block list', () => {
  assert.equal(Txt2TagsSummary.extractTitle([], 'file.txt'), 'file.txt');
});

// --- TagExtractor — derived from TagExtractorTest.kt ------------------------

test('extracts simple inline tags', () => {
  assert.deepEqual(TagExtractor.extract('#tag1 in text with #tag2'), new Set(['tag1', 'tag2']));
});

test('does not extract markdown atx headings', () => {
  assert.deepEqual(TagExtractor.extract('## Title\n### Another title'), new Set());
});

test('does not extract url anchors', () => {
  assert.deepEqual(TagExtractor.extract('see http://example.com/page#section for details'), new Set());
});

test('extracts unicode and hyphenated tags', () => {
  assert.deepEqual(TagExtractor.extract('une #idée sur le #deep-work'), new Set(['idée', 'deep-work']));
});

test('deduplicates repeated tags', () => {
  assert.deepEqual(TagExtractor.extract('#tag appears #tag twice'), new Set(['tag']));
});

test('tag at start of line is recognised', () => {
  assert.deepEqual(TagExtractor.extract('#todo finish the report'), new Set(['todo']));
});

test('bare hash with no following word chars is not a tag', () => {
  assert.deepEqual(TagExtractor.extract('just a # symbol'), new Set());
});

// --- ZettelkastenLinks — derived from ZettelkastenLinksTest.kt --------------

test('parser: extra blank lines become BlankLines, every blank line with keepBlankLines', () => {
  assert.equal(Txt2TagsParser.parse('a\n\nb').length, 2);
  assert.deepEqual(Txt2TagsParser.parse('a\n\n\n\nb').map(b => b.type), ['Paragraph', 'BlankLines', 'Paragraph']);
  assert.equal(Txt2TagsParser.parse('a\n\n\n\nb')[1].count, 2);
  assert.equal(Txt2TagsParser.parse('a\n\nb', { keepBlankLines: true })[1].count, 1);
  assert.equal(Txt2TagsParser.parse('\n\n\na\n\n\n').length, 1);
});

test('generateId default format is the id-prefixed timestamp', () => {
  const id = ZettelkastenLinks.generateId(new Date(2026, 6, 3, 14, 30, 5));
  assert.equal(id, 'id20260703x143005');
});

test('extractId in content ignores digits inside urls and longer digit runs', () => {
  const content = 'voir https://fr.aliexpress.com/item/1005002708065030.html et 1005002708065030 puis id20261003x142706 ici';
  assert.equal(ZettelkastenLinks.extractId('note.txt', content), 'id20261003x142706');
  assert.equal(ZettelkastenLinks.extractId('note.txt', 'https://x.com/item/10050027080650.html 1005002708065030'), null);
  assert.equal(ZettelkastenLinks.extractId('20260702143012 note.txt', ''), '20260702143012');
});

test('generateId honors a custom token format, matching a user-configured detection pattern', () => {
  // Motif réel vu en usage (voir CLAUDE.md android, round 12/12bis/12ter).
  const id = ZettelkastenLinks.generateId(new Date(2026, 2, 26, 21, 26, 30), 'id%Y%M%Dx%h%m%s');
  assert.equal(id, 'id20260326x212630');
});

test('extractId prefers the filename over the content', () => {
  assert.equal(ZettelkastenLinks.extractId('20260702143012 note.txt', 'no id here'), '20260702143012');
});

test('extractId falls back to content when filename has no id', () => {
  assert.equal(ZettelkastenLinks.extractId('note.txt', 'some text 20260702143012 more text'), '20260702143012');
});

test('extractId strips existing links before searching content so a referenced id is not mistaken for the note\'s own id', () => {
  const content = 'Voir [[Autre note.txt|20260101000000]] pour plus de détails.';
  assert.equal(ZettelkastenLinks.extractId('note.txt', content), null);
});

test('extractId returns null when no id is found anywhere', () => {
  assert.equal(ZettelkastenLinks.extractId('note.txt', 'rien à voir ici'), null);
});

test('findBodyIdOccurrence finds the first id in the body, skipping ones inside existing links', () => {
  const content = 'Voir [[Autre note.txt|20260101000000]].\nid propre : 20260702143012 puis 20260702143099.';
  const occ = ZettelkastenLinks.findBodyIdOccurrence(content);
  assert.equal(content.slice(occ.start, occ.end), '20260702143012');
});

test('findBodyIdOccurrence returns null when the body has no id (even if the filename would match)', () => {
  assert.equal(ZettelkastenLinks.findBodyIdOccurrence('rien à voir ici'), null);
});

test('findLinks extracts target and id from wiki links', () => {
  const links = ZettelkastenLinks.findLinks('Voir [[Autre note.txt|20260101000000]] et [[Encore.txt|20260202000000]].');
  assert.deepEqual(links.map(l => [l.target, l.zkId]), [
    ['Autre note.txt', '20260101000000'],
    ['Encore.txt', '20260202000000'],
  ]);
});

test('formatLink builds the wiki link syntax', () => {
  assert.equal(ZettelkastenLinks.formatLink('Ma note.txt', '20260702143012'), '[[Ma note.txt|20260702143012]]');
});

test('repairLinks rewrites only links targeting the given id with a stale target', () => {
  const content = 'Ancien lien [[vieux_nom.txt|20260702143012]] et autre [[autre.txt|20260101000000]].';
  const repaired = ZettelkastenLinks.repairLinks(content, '20260702143012', 'nouveau_nom.txt');
  assert.equal(repaired, 'Ancien lien [[nouveau_nom.txt|20260702143012]] et autre [[autre.txt|20260101000000]].');
});

test('repairLinks leaves already up to date links untouched', () => {
  const content = '[[nouveau_nom.txt|20260702143012]]';
  assert.equal(ZettelkastenLinks.repairLinks(content, '20260702143012', 'nouveau_nom.txt'), content);
});

test('linkAt finds the link under a collapsed cursor', () => {
  const content = 'Voir [[loisir.jardin|id20260318x101819]] pour la suite.';
  const link = ZettelkastenLinks.linkAt(content, 10, 10);
  assert.equal(link.zkId, 'id20260318x101819');
});

test('linkAt finds the link when part of it is selected', () => {
  const content = 'Voir [[loisir.jardin|id20260318x101819]] pour la suite.';
  const start = content.indexOf('id20260318x101819');
  const link = ZettelkastenLinks.linkAt(content, start, start + 'id20260318x101819'.length);
  assert.equal(link.target, 'loisir.jardin');
});

test('linkAt returns null outside any link', () => {
  const content = 'Voir [[loisir.jardin|id20260318x101819]] pour la suite.';
  assert.equal(ZettelkastenLinks.linkAt(content, content.length - 3, content.length - 3), null);
  assert.equal(ZettelkastenLinks.linkAt(content, -1, -1), null);
});

test('linkAt picks the overlapped link among several', () => {
  const content = '[[a.txt|20260101000000]] et [[b.txt|20260202000000]]';
  const secondStart = content.indexOf('[[b');
  assert.equal(ZettelkastenLinks.linkAt(content, secondStart + 3, secondStart + 3).zkId, '20260202000000');
});

test('stripLinks removes wiki links but leaves surrounding text', () => {
  const content = 'Voir [[Autre note.txt|20260101000000]] pour plus de détails.';
  assert.equal(ZettelkastenLinks.stripLinks(content), 'Voir  pour plus de détails.');
});

test('stripNoteExtension removes a recognised extension', () => {
  assert.equal(ZettelkastenLinks.stripNoteExtension('note.txt'), 'note');
  assert.equal(ZettelkastenLinks.stripNoteExtension('note.t2t'), 'note');
  assert.equal(ZettelkastenLinks.stripNoteExtension('note.md'), 'note');
});

test('stripNoteExtension leaves the name untouched when the extension is not recognised', () => {
  assert.equal(ZettelkastenLinks.stripNoteExtension('note.pdf'), 'note.pdf');
});

test('stripNoteExtension honors a custom extension list instead of the default', () => {
  assert.equal(ZettelkastenLinks.stripNoteExtension('note.text', ['.text']), 'note');
  assert.equal(ZettelkastenLinks.stripNoteExtension('note.txt', ['.text']), 'note.txt');
});

test('stripNoteExtension matches case-insensitively', () => {
  assert.equal(ZettelkastenLinks.stripNoteExtension('note.TXT'), 'note');
});

test('linkTarget keeps the full filename when includeExtension is true', () => {
  assert.equal(ZettelkastenLinks.linkTarget('note.txt', true), 'note.txt');
});

test('linkTarget strips the extension when includeExtension is false', () => {
  assert.equal(ZettelkastenLinks.linkTarget('note.txt', false), 'note');
});

test('linkTarget passes through a custom extension list', () => {
  assert.equal(ZettelkastenLinks.linkTarget('note.text', false, ['.text']), 'note');
});

// --- Txt2TagsToc — derived from Txt2TagsTocTest.kt --------------------------

test('builds entries for txt2tags and markdown headings with correct levels', () => {
  const source = ['= Title 1 =', 'some text', '== Title 2 ==', '## Markdown heading'].join('\n');
  const entries = Txt2TagsToc.build(source);
  assert.deepEqual(entries.map(e => e.level), [1, 2, 2]);
  assert.deepEqual(entries.map(e => e.title), ['Title 1', 'Title 2', 'Markdown heading']);
});

test('char offsets point to the start of each heading line', () => {
  const source = '= A =\nline two\n== B ==';
  const entries = Txt2TagsToc.build(source);
  assert.deepEqual(entries.map(e => e.charOffset), [0, 15]);
  assert.equal(source.slice(entries[0].charOffset).split('\n')[0], '= A =');
  assert.equal(source.slice(entries[1].charOffset).split('\n')[0], '== B ==');
});

test('numbered titles are recognised', () => {
  const entries = Txt2TagsToc.build('+ Numbered +');
  assert.deepEqual(entries.map(e => e.level), [1]);
  assert.deepEqual(entries.map(e => e.title), ['Numbered']);
});

test('no headings yields an empty list', () => {
  assert.deepEqual(Txt2TagsToc.build('just a paragraph\nwith two lines'), []);
});

// --- INI (durable config, no Kotlin counterpart — see ini.js header) -------

test('INI.stringify writes recognised settings under [general] and known repo names under [repositories]', () => {
  const text = INI.stringify(
    { noteExtensions: 'txt, md', noteExtensionsFilterDisabled: true, noteSortOrder: 'modified' },
    ['Repo A', 'Repo B']);
  assert.ok(text.includes('[general]'));
  assert.ok(text.includes('note_extensions = txt, md'));
  assert.ok(text.includes('note_extensions_filter_disabled = yes'));
  assert.ok(text.includes('note_sort_order = modified'));
  assert.ok(text.includes('[repositories]'));
  assert.ok(text.includes('known = Repo A | Repo B'));
});

test('INI.stringify omits settings that are undefined', () => {
  const text = INI.stringify({ noteExtensions: 'txt' }, []);
  assert.ok(!text.includes('id_pattern'));
  assert.ok(!text.includes('theme_mode'));
});

test('INI.parse round-trips what INI.stringify wrote', () => {
  const written = INI.stringify(
    { noteExtensions: 'txt, t2t', noteExtensionsFilterDisabled: false, idPattern: '\\d{14}', themeMode: 'dark' },
    ['Only Repo']);
  const { settings, knownRepositories } = INI.parse(written);
  assert.equal(settings.noteExtensions, 'txt, t2t');
  assert.equal(settings.noteExtensionsFilterDisabled, false);
  assert.equal(settings.idPattern, '\\d{14}');
  assert.equal(settings.themeMode, 'dark');
  assert.deepEqual(knownRepositories, ['Only Repo']);
});

test('INI.parse ignores unknown keys and ignores keys outside [general]/[repositories]', () => {
  const text = ['[general]', 'note_sort_order = name', 'mystery_key = whatever',
    '[somewhere_else]', 'note_sort_order = modified'].join('\n');
  const { settings } = INI.parse(text);
  assert.equal(settings.noteSortOrder, 'name');
  assert.equal(Object.keys(settings).length, 1);
});

test('INI.parse treats yes/1/true/on as boolean true, anything else as false', () => {
  for (const truthy of ['yes', '1', 'true', 'on', 'YES']) {
    const { settings } = INI.parse(`[general]\nnote_extensions_filter_disabled = ${truthy}`);
    assert.equal(settings.noteExtensionsFilterDisabled, true, `expected "${truthy}" to parse as true`);
  }
  const { settings } = INI.parse('[general]\nnote_extensions_filter_disabled = no');
  assert.equal(settings.noteExtensionsFilterDisabled, false);
});

test('INI round-trips editor typography settings (int/float types)', () => {
  const written = INI.stringify(
    { editorFontFamily: 'serif', editorFontSize: 18, editorMarginX: 48, editorMarginY: 20, editorLineSpacing: 1.7 },
    []);
  assert.ok(written.includes('editor_font_size = 18'));
  assert.ok(written.includes('editor_line_spacing = 1.7'));
  const { settings } = INI.parse(written);
  assert.equal(settings.editorFontFamily, 'serif');
  assert.equal(settings.editorFontSize, 18);
  assert.equal(settings.editorMarginX, 48);
  assert.equal(settings.editorMarginY, 20);
  assert.equal(settings.editorLineSpacing, 1.7);
});

// --- EditorFormatting — dérivés 1:1 de EditorFormattingTest.kt (zettelium-
// android), adaptés à la forme de retour JS ({rangeStart, rangeEnd,
// replacement, cursorStart, cursorEnd} plutôt qu'un texte entier déjà
// recombiné — voir editor-formatting.js pour le pourquoi). `applyResult`
// recombine pour comparer au texte final attendu, comme le ferait
// l'appelant réel (editor.js) via execCommand('insertText', ...).
function applyResult(text, r) {
  return text.slice(0, r.rangeStart) + r.replacement + text.slice(r.rangeEnd);
}

test('wrapInline wraps a selection with the marker', () => {
  const r = EditorFormatting.wrapInline('hello world', 6, 11, '**');
  assert.equal(applyResult('hello world', r), 'hello **world**');
  assert.equal(r.cursorStart, 8);
  assert.equal(r.cursorEnd, 13);
});

test('wrapInline unwraps when the selection includes the markers themselves', () => {
  const r = EditorFormatting.wrapInline('hello **world**', 6, 15, '**');
  assert.equal(applyResult('hello **world**', r), 'hello world');
  assert.equal(r.cursorStart, 6);
  assert.equal(r.cursorEnd, 11);
});

test('wrapInline unwraps when selection excludes the markers', () => {
  const r = EditorFormatting.wrapInline('hello **world**', 8, 13, '**');
  assert.equal(applyResult('hello **world**', r), 'hello world');
  assert.equal(r.cursorStart, 6);
  assert.equal(r.cursorEnd, 11);
});

test('wrapInline with no selection inserts an empty pair and centers the cursor', () => {
  const r = EditorFormatting.wrapInline('hello ', 6, 6, '//');
  assert.equal(applyResult('hello ', r), 'hello ////');
  assert.equal(r.cursorStart, 8);
  assert.equal(r.cursorEnd, 8);
});

test('wrapInline wraps again when the marker is present on only one side', () => {
  const r = EditorFormatting.wrapInline('**hello world', 2, 7, '**');
  assert.equal(applyResult('**hello world', r), '****hello** world');
  assert.equal(r.cursorStart, 4);
  assert.equal(r.cursorEnd, 9);
});

test('toggleLinePrefix adds the prefix to every non-blank selected line', () => {
  const text = 'line one\nline two\nline three';
  const r = EditorFormatting.toggleLinePrefix(text, 0, text.length, '% ');
  const result = applyResult(text, r);
  assert.equal(result, '% line one\n% line two\n% line three');
  assert.equal(r.cursorStart, 0);
  assert.equal(r.cursorEnd, result.length);
});

test('toggleLinePrefix removes the prefix when every selected line already has it', () => {
  const text = '% line one\n% line two';
  const r = EditorFormatting.toggleLinePrefix(text, 0, text.length, '% ');
  assert.equal(applyResult(text, r), 'line one\nline two');
});

test('toggleLinePrefix on a single cursor position affects only that line', () => {
  const text = 'first\nsecond\nthird';
  const cursor = text.indexOf('second') + 2;
  const r = EditorFormatting.toggleLinePrefix(text, cursor, cursor, '% ');
  assert.equal(applyResult(text, r), 'first\n% second\nthird');
});

test('toggleLinePrefix adds the prefix to every line when only some already have it', () => {
  const text = '% line one\nline two\n% line three';
  const r = EditorFormatting.toggleLinePrefix(text, 0, text.length, '% ');
  assert.equal(applyResult(text, r), '% % line one\n% line two\n% % line three');
});

test('toggleLinePrefix leaves blank lines untouched when adding the prefix', () => {
  const text = 'line one\n\nline two';
  const r = EditorFormatting.toggleLinePrefix(text, 0, text.length, '% ');
  assert.equal(applyResult(text, r), '% line one\n\n% line two');
});

test('toggleHeading wraps the current line as a level-1 heading', () => {
  const text = 'Some Title';
  const r = EditorFormatting.toggleHeading(text, 3, 3, 1);
  const result = applyResult(text, r);
  assert.equal(result, '= Some Title =');
  assert.equal(r.cursorStart, result.length);
  assert.equal(r.cursorEnd, result.length);
});

test('toggleHeading wraps with the marker matching the requested level', () => {
  const r = EditorFormatting.toggleHeading('Some Title', 3, 3, 3);
  assert.equal(applyResult('Some Title', r), '=== Some Title ===');
});

test('toggleHeading strips an existing heading of the same level back to plain text', () => {
  const r = EditorFormatting.toggleHeading('= Some Title =', 3, 3, 1);
  assert.equal(applyResult('= Some Title =', r), 'Some Title');
});

test('toggleHeading converts to a different level instead of stacking markers', () => {
  const r = EditorFormatting.toggleHeading('= Some Title =', 3, 3, 2);
  assert.equal(applyResult('= Some Title =', r), '== Some Title ==');
});

test('toggleHeading only touches the line the cursor is on', () => {
  const text = 'first line\nsecond line\nthird line';
  const cursor = text.indexOf('second');
  const r = EditorFormatting.toggleHeading(text, cursor, cursor, 1);
  assert.equal(applyResult(text, r), 'first line\n= second line =\nthird line');
});

test('toggleHeading preserves an existing label when converting to a different level', () => {
  const r = EditorFormatting.toggleHeading('= Some Title =[mylabel]', 3, 3, 2);
  assert.equal(applyResult('= Some Title =[mylabel]', r), '== Some Title ==[mylabel]');
});

test('toggleHeading clamps an out-of-range level', () => {
  const r = EditorFormatting.toggleHeading('Some Title', 3, 3, 9);
  assert.equal(applyResult('Some Title', r), '===== Some Title =====');
});

// --- Évaluation d'expressions (math-eval.js) — derived from SExprEvalTest.kt/
// RpnEvalTest.kt/InfixEvalTest.kt/MathExprEvalTest.kt (zettelium-android) ---

function evalSuccess(evaluator, expr) {
  const r = evaluator.evaluate(expr);
  assert.equal(r.ok, true, `expected success, got ${JSON.stringify(r)}`);
  return r.resultText;
}
function evalFailureMessage(evaluator, expr) {
  const r = evaluator.evaluate(expr);
  assert.equal(r.ok, false, `expected failure, got ${JSON.stringify(r)}`);
  return r.message;
}

test('SExprEval evaluates basic addition like the SciTE reference example', () => {
  assert.equal(evalSuccess(SExprEval, '(+ 75 1581 1000)'), '2656');
});

test('SExprEval evaluates nested expressions', () => {
  assert.equal(evalSuccess(SExprEval, '(+ 2 (* 3 4))'), '14');
});

test('SExprEval subtraction with a single argument negates it', () => {
  assert.equal(evalSuccess(SExprEval, '(- 5)'), '-5');
});

test('SExprEval division with a single argument inverts it', () => {
  assert.equal(evalSuccess(SExprEval, '(/ 2)'), '0.5');
});

test('SExprEval subtraction and division fold left to right over multiple arguments', () => {
  assert.equal(evalSuccess(SExprEval, '(- 10 3 3)'), '4');
  assert.equal(evalSuccess(SExprEval, '(/ 20 5 2)'), '2');
});

test('SExprEval mod min max abs sqrt expt floor ceil all work', () => {
  assert.equal(evalSuccess(SExprEval, '(mod 7 3)'), '1');
  assert.equal(evalSuccess(SExprEval, '(min 5 2 9)'), '2');
  assert.equal(evalSuccess(SExprEval, '(max 5 2 9)'), '9');
  assert.equal(evalSuccess(SExprEval, '(abs -5)'), '5');
  assert.equal(evalSuccess(SExprEval, '(sqrt 9)'), '3');
  assert.equal(evalSuccess(SExprEval, '(expt 2 3)'), '8');
  assert.equal(evalSuccess(SExprEval, '(floor 2.7)'), '2');
  assert.equal(evalSuccess(SExprEval, '(ceil 2.1)'), '3');
});

test('SExprEval formats whole-number results without a decimal point', () => {
  assert.equal(evalSuccess(SExprEval, '(+ 1 2 3)'), '6');
});

test('SExprEval keeps a fractional result as-is', () => {
  assert.equal(evalSuccess(SExprEval, '(/ 5 2)'), '2.5');
});

test('SExprEval rounds away binary floating-point noise from a subtraction', () => {
  // 3.5 - 3.2 vaut en réalité 0.2999999999999998 en IEEE 754 — le résultat affiché
  // doit rester "0.3", pas le bruit binaire brut.
  assert.equal(evalSuccess(SExprEval, '(- 3.5 3.2)'), '0.3');
});

test('SExprEval trims surrounding whitespace before evaluating', () => {
  assert.equal(evalSuccess(SExprEval, '  (+ 1 2)  '), '3');
});

test('SExprEval fails on an empty selection', () => {
  assert.ok(evalFailureMessage(SExprEval, '').length > 0);
  assert.ok(evalFailureMessage(SExprEval, '   ').length > 0);
});

test('SExprEval fails on an unknown function', () => {
  assert.ok(evalFailureMessage(SExprEval, '(pow 2 3)').includes('pow'));
});

test('SExprEval fails on a missing closing parenthesis', () => {
  assert.ok(evalFailureMessage(SExprEval, '(+ 1 2').length > 0);
});

test('SExprEval fails on an unexpected closing parenthesis', () => {
  assert.ok(evalFailureMessage(SExprEval, '+ 1 2)').length > 0);
});

test('SExprEval fails on trailing characters after a complete expression', () => {
  assert.ok(evalFailureMessage(SExprEval, '(+ 1 2) (+ 3 4)').length > 0);
});

test('SExprEval fails on a bare number-less symbol', () => {
  assert.ok(evalFailureMessage(SExprEval, 'foo').length > 0);
});

test('SExprEval fails on an empty list', () => {
  assert.ok(evalFailureMessage(SExprEval, '()').length > 0);
});

test('RpnEval subtracts in push order, like a physical Forth stack', () => {
  assert.equal(evalSuccess(RpnEval, '34 12 -'), '22');
});

test('RpnEval chains binary operators without parentheses', () => {
  assert.equal(evalSuccess(RpnEval, '34 12 - 5 12 - +'), '15');
});

test('RpnEval divides in push order', () => {
  assert.equal(evalSuccess(RpnEval, '5 2 /'), '2.5');
});

test('RpnEval rounds away binary floating-point noise from a subtraction', () => {
  assert.equal(evalSuccess(RpnEval, '3.5 3.2 -'), '0.3');
});

test('RpnEval unary functions pop a single operand', () => {
  assert.equal(evalSuccess(RpnEval, '9 sqrt'), '3');
  assert.equal(evalSuccess(RpnEval, '-5 abs'), '5');
});

test('RpnEval formats whole-number results without a decimal point', () => {
  assert.equal(evalSuccess(RpnEval, '1 2 3 + +'), '6');
});

test('RpnEval fails on an empty selection', () => {
  assert.ok(evalFailureMessage(RpnEval, '').length > 0);
  assert.ok(evalFailureMessage(RpnEval, '   ').length > 0);
});

test('RpnEval fails when a binary operator is missing an operand', () => {
  assert.ok(evalFailureMessage(RpnEval, '34 -').length > 0);
});

test('RpnEval fails when the stack has leftover values', () => {
  assert.ok(evalFailureMessage(RpnEval, '34 12').length > 0);
});

test('RpnEval fails on an unknown token', () => {
  assert.ok(evalFailureMessage(RpnEval, '34 12 pow').includes('pow'));
});

test('InfixEval evaluates a simple subtraction with the trailing equals sign', () => {
  assert.equal(evalSuccess(InfixEval, '34-12='), '22');
});

test('InfixEval rounds away binary floating-point noise from a subtraction', () => {
  assert.equal(evalSuccess(InfixEval, '3.5-3.2='), '0.3');
});

test('InfixEval respects operator precedence', () => {
  assert.equal(evalSuccess(InfixEval, '3+4*2='), '11');
});

test('InfixEval parentheses override precedence', () => {
  assert.equal(evalSuccess(InfixEval, '(3+4)*2='), '14');
});

test('InfixEval power is right-associative', () => {
  assert.equal(evalSuccess(InfixEval, '2^3^2='), '512');
});

test('InfixEval unary minus works at the start of an expression', () => {
  assert.equal(evalSuccess(InfixEval, '-5='), '-5');
  assert.equal(evalSuccess(InfixEval, '-5+4='), '-1');
});

test('InfixEval tolerates surrounding whitespace', () => {
  assert.equal(evalSuccess(InfixEval, '  3 + 4 =  '), '7');
});

test('InfixEval requires a trailing equals sign to disambiguate from RPN', () => {
  assert.ok(evalFailureMessage(InfixEval, '34-12').length > 0);
});

test('InfixEval fails on an empty expression before the equals sign', () => {
  assert.ok(evalFailureMessage(InfixEval, '=').length > 0);
});

test('InfixEval fails on a missing closing parenthesis', () => {
  assert.ok(evalFailureMessage(InfixEval, '(3+4=').length > 0);
});

test('InfixEval fails on trailing characters after a complete expression', () => {
  assert.ok(evalFailureMessage(InfixEval, '3+4 5=').length > 0);
});

test('MathExprEval routes a leading-paren selection to the prefix evaluator', () => {
  assert.equal(evalSuccess(MathExprEval, '(+ 75 1581 1000)'), '2656');
});

test('MathExprEval routes a trailing-equals selection to the infix evaluator', () => {
  assert.equal(evalSuccess(MathExprEval, '34-12='), '22');
});

test('MathExprEval routes anything else to the RPN evaluator', () => {
  assert.equal(evalSuccess(MathExprEval, '34 12 -'), '22');
});

test('MathExprEval trailing equals wins even if the expression is also parenthesised', () => {
  assert.equal(evalSuccess(MathExprEval, '(3+4)*2='), '14');
});

test('MathExprEval an unrecognized bare word still fails, not silently no-ops', () => {
  assert.equal(MathExprEval.evaluate('foo').ok, false);
});

test("MathExprEval.formatResult keeps the historical 'expr = result' form for prefix Lisp expressions", () => {
  const r = MathExprEval.evaluate('(+ 1 2)');
  assert.equal(MathExprEval.formatResult('(+ 1 2)', r), '(+ 1 2) = 3');
});

test('MathExprEval.formatResult appends just the result after the existing equals sign for infix', () => {
  const r = MathExprEval.evaluate('34-12=');
  assert.equal(MathExprEval.formatResult('34-12=', r), '34-12= 22');
});

test('MathExprEval.formatResult puts the RPN result on a new line below, without an equals sign', () => {
  const r = MathExprEval.evaluate('34 12 -');
  assert.equal(MathExprEval.formatResult('34 12 -', r), '34 12 -\n22');
});

// --- Gestion des listes (editor-formatting.js: continueListOnNewline/
// indentListLines/dedentListLines) — derived from EditorFormattingTest.kt
// (zettelium-android, round 32/34) ---

test('continueListOnNewline repeats the same unordered marker on a non-empty item', () => {
  const text = '- first\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '- first\n- ');
  assert.equal(r.cursorStart, text.length + 2);
});

test('continueListOnNewline repeats an asterisk marker (markdown alias) and offers checkbox continuation for it too', () => {
  const text = '* first\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '* first\n* ');

  const checklistText = '* [ ] first\n';
  const checklistResult = EditorFormatting.continueListOnNewline(checklistText, checklistText.length);
  assert.equal(applyResult(checklistText, checklistResult), '* [ ] first\n* [ ] ');
});

test('continueListOnNewline preserves indentation and ordered marker', () => {
  const text = '  + first\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '  + first\n  + ');
  assert.equal(r.cursorStart, text.length + 4);
});

test('continueListOnNewline continues a definition list item', () => {
  const text = ': term\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), ': term\n: ');
  assert.equal(r.cursorStart, text.length + 2);
});

test('continueListOnNewline removes the marker instead of repeating it on an empty item', () => {
  const text = '- first\n- \n';
  const cursor = text.length;
  const r = EditorFormatting.continueListOnNewline(text, cursor);
  assert.equal(applyResult(text, r), '- first\n');
  assert.equal(r.cursorStart, '- first\n'.length);
});

test('continueListOnNewline does nothing when the previous line is not a list item', () => {
  assert.equal(EditorFormatting.continueListOnNewline('plain paragraph\n', 'plain paragraph\n'.length), null);
});

test('continueListOnNewline does nothing without a freshly inserted newline right before the cursor', () => {
  assert.equal(EditorFormatting.continueListOnNewline('- item', 3), null);
});

test('continueListOnNewline inserts a fresh unchecked checkbox after a checkbox item', () => {
  const text = '- [ ] first\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '- [ ] first\n- [ ] ');
  assert.equal(r.cursorStart, text.length + 6);
});

test('continueListOnNewline inserts a fresh unchecked checkbox even after a checked item', () => {
  const text = '- [x] done\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '- [x] done\n- [ ] ');
  assert.equal(r.cursorStart, text.length + 6);
});

test('continueListOnNewline recognizes the empty-bracket checkbox form too', () => {
  const text = '- [] first\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '- [] first\n- [ ] ');
  assert.equal(r.cursorStart, text.length + 6);
});

test('continueListOnNewline exits the list on a label-less checkbox item', () => {
  const text = '- [ ] first\n- [ ] \n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '- [ ] first\n');
  assert.equal(r.cursorStart, '- [ ] first\n'.length);
});

test("continueListOnNewline does not treat an ordered item's bracket text as a checkbox", () => {
  const text = '+ [ ] first\n';
  const r = EditorFormatting.continueListOnNewline(text, text.length);
  assert.equal(applyResult(text, r), '+ [ ] first\n+ ');
  assert.equal(r.cursorStart, text.length + 2);
});

test('indentListLines adds two spaces before list markers only', () => {
  const text = '- item\nnot a list line';
  const r = EditorFormatting.indentListLines(text, 0, text.length);
  assert.equal(applyResult(text, r), '  - item\nnot a list line');
});

test('indentListLines/dedentListLines also recognize the asterisk marker', () => {
  const text = '* item';
  const indented = applyResult(text, EditorFormatting.indentListLines(text, 0, text.length));
  assert.equal(indented, '  * item');
  const dedented = applyResult(indented, EditorFormatting.dedentListLines(indented, 0, indented.length));
  assert.equal(dedented, text);
});

test('dedentListLines removes up to two leading spaces from list markers only', () => {
  const text = '    - item\nnot a list line';
  const r = EditorFormatting.dedentListLines(text, 0, text.length);
  assert.equal(applyResult(text, r), '  - item\nnot a list line');
});

test('dedentListLines does not go below zero indentation', () => {
  const text = '- item';
  const r = EditorFormatting.dedentListLines(text, 0, text.length);
  assert.equal(applyResult(text, r), '- item');
});

test('indentListLines and dedentListLines round-trip on a single list line', () => {
  const text = '- item';
  const indented = applyResult(text, EditorFormatting.indentListLines(text, 0, text.length));
  const roundTripped = applyResult(indented, EditorFormatting.dedentListLines(indented, 0, indented.length));
  assert.equal(roundTripped, text);
});

// --- Cases à cocher (txt2tags/checklist.js) — derived from
// Txt2TagsChecklistTest.kt (zettelium-android, round 32/34) ---

test('parseCheckbox recognizes an unchecked box with a space', () => {
  assert.deepEqual(Txt2TagsChecklist.parseCheckbox('[ ] buy milk'), { checked: false, label: 'buy milk' });
});

test('parseCheckbox recognizes the empty-bracket form as unchecked too', () => {
  assert.deepEqual(Txt2TagsChecklist.parseCheckbox('[] buy milk'), { checked: false, label: 'buy milk' });
});

test('parseCheckbox recognizes a checked box (lower or upper case x)', () => {
  assert.deepEqual(Txt2TagsChecklist.parseCheckbox('[x] done'), { checked: true, label: 'done' });
  assert.deepEqual(Txt2TagsChecklist.parseCheckbox('[X] done'), { checked: true, label: 'done' });
});

test('parseCheckbox returns an empty label for a marker with nothing after it', () => {
  assert.deepEqual(Txt2TagsChecklist.parseCheckbox('[ ] '), { checked: false, label: '' });
  assert.deepEqual(Txt2TagsChecklist.parseCheckbox('[ ]'), { checked: false, label: '' });
});

test('parseCheckbox returns null for content that is not a checkbox', () => {
  assert.equal(Txt2TagsChecklist.parseCheckbox('plain text'), null);
  assert.equal(Txt2TagsChecklist.parseCheckbox('not [ ] at start'), null);
});

test('toggle flips an unchecked box to checked', () => {
  assert.equal(Txt2TagsChecklist.toggle('- [ ] task', 0), '- [x] task');
});

test('toggle also works on an asterisk-marked list item', () => {
  assert.equal(Txt2TagsChecklist.toggle('* [ ] task', 0), '* [x] task');
});

test('toggle flips a checked box back to unchecked', () => {
  assert.equal(Txt2TagsChecklist.toggle('- [x] task', 0), '- [ ] task');
});

test('toggle finds the Nth checkbox top-to-bottom, nesting included', () => {
  const source = ['- [ ] first', '  - [ ] nested', '- [x] third'].join('\n');
  assert.equal(Txt2TagsChecklist.toggle(source, 1), ['- [ ] first', '  - [x] nested', '- [x] third'].join('\n'));
});

test('toggle returns null for an out-of-range index', () => {
  assert.equal(Txt2TagsChecklist.toggle('- [ ] only one', 5), null);
});

test('toggle ignores non-checkbox list items when counting', () => {
  const source = ['- plain item', '- [ ] checkbox'].join('\n');
  assert.equal(Txt2TagsChecklist.toggle(source, 0), ['- plain item', '- [x] checkbox'].join('\n'));
});

test('assignIndices numbers unordered checkbox items top-to-bottom, skipping ordered lists', () => {
  const blocks = Txt2TagsParser.parse(['- [ ] first', '- [ ] second', '+ [ ] not a checkbox (ordered)'].join('\n'));
  const list = blocks[0];
  const indices = Txt2TagsChecklist.assignIndices(blocks);
  assert.equal(indices.get(list.items[0]), 0);
  assert.equal(indices.get(list.items[1]), 1);
  const orderedList = blocks[1];
  assert.equal(indices.has(orderedList.items[0]), false);
});

test('assignIndices distinguishes two structurally identical empty checkbox items', () => {
  const blocks = Txt2TagsParser.parse(['- [ ] ', '- [ ] '].join('\n'));
  const list = blocks[0];
  const indices = Txt2TagsChecklist.assignIndices(blocks);
  assert.equal(indices.get(list.items[0]), 0);
  assert.equal(indices.get(list.items[1]), 1);
});

// --- Notes chiffrées (crypto.js) — derived from NoteCryptoTest.kt (zettelium-android,
// round 27) --- Itérations faibles dans ces tests (pas NoteCrypto.DEFAULT_ITERATIONS) : la
// correction de l'algorithme ne dépend pas du nombre d'itérations, seule la résistance aux
// attaques en dépend, non pertinent pour un test unitaire rapide.
const CRYPTO_TEST_ITERATIONS = 50;

const SAMPLE_ENVELOPE_HEADER = [
  'qon-crypto: 2',
  'kdf: PBKDF2-HMAC-SHA1',
  'kdf-iterations: 300000',
  'salt: mSJNSY56VjGKMTiqjkcSi+eS0MVJu+mEdctwuL20iWE=',
  'cipher: AES-256-CBC-PKCS7-HMAC-SHA1',
  'nonce: D14ZbyZ5rh0yAosmWYMc/g==',
  'mac: O3Y2+3SyVvJuv29pjpaxPlGf/4c=',
  '',
  'dcRuSO13bcDTvtxaAsp6VcR3Ym4YvGAmu9i/EBufWO4=',
].join('\n');

function sampleEncryptedNote() {
  return `= titre =\n\n${NoteCrypto.WARNING_COMMENT}\n\n${NoteCrypto.ENCRYPTION_PRE}\n${SAMPLE_ENVELOPE_HEADER}\n${NoteCrypto.ENCRYPTION_POST}`;
}

test('findEncryptedBlock detects the QOwnNotes marker pair and parses the header', () => {
  const block = NoteCrypto.findEncryptedBlock(sampleEncryptedNote());
  assert.ok(block);
  assert.ok(block.envelope);
  assert.equal(block.envelope.iterations, 300000);
  assert.equal(block.envelope.saltBase64, 'mSJNSY56VjGKMTiqjkcSi+eS0MVJu+mEdctwuL20iWE=');
  assert.equal(block.envelope.nonceBase64, 'D14ZbyZ5rh0yAosmWYMc/g==');
  assert.equal(block.envelope.macBase64, 'O3Y2+3SyVvJuv29pjpaxPlGf/4c=');
  assert.equal(block.envelope.cipherTextBase64, 'dcRuSO13bcDTvtxaAsp6VcR3Ym4YvGAmu9i/EBufWO4=');
});

test('findEncryptedBlock returns a null envelope for markers without a recognizable header', () => {
  const content = `= titre =\n\n${NoteCrypto.ENCRYPTION_PRE}\nplain garbage\n${NoteCrypto.ENCRYPTION_POST}`;
  const block = NoteCrypto.findEncryptedBlock(content);
  assert.ok(block);
  assert.equal(block.envelope, null);
});

test('findEncryptedBlock returns null when there are no markers at all', () => {
  assert.equal(NoteCrypto.findEncryptedBlock('= titre =\n\nUn paragraphe normal.'), null);
});

test('encrypt then decrypt round-trips the body text exactly with the right password', async () => {
  const body = 'Ceci est un secret avec des accents : café, éàïôû.\nDeuxième ligne.';
  const fullText = `= titre =\n\n${body}`;
  const encrypted = await NoteCrypto.encryptNoteText(fullText, 'correct horse battery staple', CRYPTO_TEST_ITERATIONS);

  const block = NoteCrypto.findEncryptedBlock(encrypted);
  assert.ok(block);
  assert.ok(block.envelope);

  // Le CORPS chiffré/déchiffré est restitué octet pour octet.
  const plaintext = await NoteCrypto.decrypt(block.envelope, 'correct horse battery staple');
  assert.equal(plaintext, body);

  // La reconstruction du texte COMPLET (`buildDecryptedText`) n'est en revanche pas un
  // aller-retour parfait sur les espacements : QOwnNotes insère toujours une ligne vide
  // séparatrice avant le commentaire d'avertissement à l'encryption, et son retrait au
  // déchiffrement n'en efface qu'une seule — une ligne vide supplémentaire par rapport à
  // l'original subsiste après un aller-retour, comportement fidèle à QOwnNotes lui-même
  // (voir NoteCrypto.kt), pas une régression de ce port.
  const decryptedFull = NoteCrypto.buildDecryptedText(encrypted, block, plaintext);
  assert.equal(decryptedFull, `= titre =\n\n\n${body}`);
});

test('decrypt fails with the wrong password', async () => {
  const encrypted = await NoteCrypto.encryptNoteText('= titre =\n\ncorps', 'bonpassword', CRYPTO_TEST_ITERATIONS);
  const envelope = NoteCrypto.findEncryptedBlock(encrypted).envelope;
  assert.equal(await NoteCrypto.decrypt(envelope, 'mauvaispassword'), null);
});

test('decrypt fails when the ciphertext has been tampered with', async () => {
  const encrypted = await NoteCrypto.encryptNoteText('= titre =\n\ncorps', 'bonpassword', CRYPTO_TEST_ITERATIONS);
  const envelope = NoteCrypto.findEncryptedBlock(encrypted).envelope;
  const tampered = { ...envelope, cipherTextBase64: envelope.cipherTextBase64.slice(0, -4) + 'AAAA' };
  assert.equal(await NoteCrypto.decrypt(tampered, 'bonpassword'), null);
});

test('encryptNoteText keeps only the first two lines unencrypted', async () => {
  const fullText = 'titre\nsous-titre\ncorps ligne 1\ncorps ligne 2';
  const encrypted = await NoteCrypto.encryptNoteText(fullText, 'pw', CRYPTO_TEST_ITERATIONS);
  assert.ok(encrypted.startsWith('titre\nsous-titre\n'));
  assert.ok(encrypted.includes(NoteCrypto.WARNING_COMMENT));
  assert.ok(encrypted.includes(NoteCrypto.ENCRYPTION_PRE));
  assert.ok(encrypted.includes(NoteCrypto.ENCRYPTION_POST));
});

test('an empty body is encrypted as a single space rather than rejected', async () => {
  const encrypted = await NoteCrypto.encryptNoteText('titre seul', 'pw', CRYPTO_TEST_ITERATIONS);
  const block = NoteCrypto.findEncryptedBlock(encrypted);
  const plaintext = await NoteCrypto.decrypt(block.envelope, 'pw');
  assert.equal(plaintext, ' ');
});

// --- Greffons (contrat v2) ---------------------------------------------------

test('normalizeResult keeps a string as replacement text', () => {
  assert.deepEqual(Plugins.normalizeResult('abc'), { kind: 'text', text: 'abc' });
});

test('normalizeResult maps message and display objects', () => {
  assert.deepEqual(Plugins.normalizeResult({ message: 'rien' }), { kind: 'message', text: 'rien' });
  assert.deepEqual(
    Plugins.normalizeResult({ display: { kind: 'bars', title: 'T', caption: 'a\nb', modules: ['1011'] } }),
    { kind: 'display', bars: true, title: 'T', caption: 'a b', modules: ['1011'] });
  assert.equal(Plugins.normalizeResult({ display: { modules: ['01'] } }).bars, false);
});

test('normalizeResult rejects unusable results', () => {
  assert.equal(Plugins.normalizeResult(null), null);
  assert.equal(Plugins.normalizeResult(undefined), null);
  assert.equal(Plugins.normalizeResult({ x: 1 }), null);
  assert.equal(Plugins.normalizeResult({ display: { modules: ['abc'] } }), null);
  assert.equal(Plugins.normalizeResult({ display: { modules: [] } }), null);
});

test('normalizeChoices cleans Plugin.choices', () => {
  assert.deepEqual(Plugins.normalizeChoices([{ id: 'a', label: 'Alpha' }, { id: 'b' }, null, {}]),
    [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'b' }]);
  assert.deepEqual(Plugins.normalizeChoices(undefined), []);
});

test('code-barres example plugin renders QR and Code 128 through the host contract', () => {
  const file = require('node:path').join(__dirname, '..', '..', 'zettelium-plugins', 'plugins', 'barcodes.js');
  const source = require('node:fs').readFileSync(file, 'utf-8');
  const plugin = new Function(source + '; return Plugin;')();
  assert.deepEqual(Plugins.normalizeChoices(plugin.choices).map(c => c.id), ['qr', 'code128', 'ean13']);
  const qr = Plugins.normalizeResult(plugin.action('t', 0, 'bonjour', 'qr'));
  assert.equal(qr.kind, 'display');
  assert.equal(qr.bars, false);
  assert.equal(qr.modules.length, 21);
  const bars = Plugins.normalizeResult(plugin.action('t', 0, 'abc', 'code128'));
  assert.equal(bars.bars, true);
  assert.equal(bars.modules[0].length, 11 * 5 + 13);
  const ean = Plugins.normalizeResult(plugin.action('t', 0, '590123412345', 'ean13', 'en'));
  assert.equal(ean.modules[0].length, 95);
  assert.equal(ean.caption, '5 901234 123457');
  assert.equal(ean.modules[1], '101' + '0'.repeat(42) + '01010' + '0'.repeat(42) + '101');
  assert.equal(Plugins.normalizeResult(plugin.action('t', 0, '', 'qr', 'en')).text, 'Select or copy some text first.');
  assert.equal(Plugins.normalizeResult(plugin.action('t', 0, '', 'qr', 'fr')).text, "Sélectionnez du texte ou copiez-le d'abord.");
});

test('normalizeChoices localizes labels with an english fallback', () => {
  const choices = [{ id: 'a', label: { en: 'Alpha', fr: 'Alfa' } }];
  assert.equal(Plugins.normalizeChoices(choices, 'fr')[0].label, 'Alfa');
  assert.equal(Plugins.normalizeChoices(choices, 'en')[0].label, 'Alpha');
  assert.equal(Plugins.normalizeChoices(choices, 'de')[0].label, 'Alpha');
});

test('normalizeResult maps an html display and flattens its title', () => {
  assert.deepEqual(Plugins.normalizeResult({ display: { kind: 'html', title: 'T\nx', html: '<p>a</p>' } }),
    { kind: 'html', title: 'T x', html: '<p>a</p>' });
  assert.equal(Plugins.normalizeResult({ display: { kind: 'html' } }), null);
});

test('htmlDocument wraps the body with a no-network CSP', () => {
  const doc = Plugins.htmlDocument('<b>x</b>');
  assert.ok(doc.includes("default-src 'none'"));
  assert.ok(doc.includes('<body><b>x</b></body>'));
});

test('abc-music example plugin returns an html page through the host contract', () => {
  const file = require('node:path').join(__dirname, '..', '..', 'zettelium-plugins', 'plugins', 'abc-music.js');
  const source = require('node:fs').readFileSync(file, 'utf-8');
  const plugin = new Function(source + '; return Plugin;')();
  const note = 'x\n\nX:1\nT:Hi\nK:C\nCDEF|]\n\ny';
  const page = Plugins.normalizeResult(plugin.action(note, note.indexOf('CDEF') + 1, '', '', 'en'));
  assert.equal(page.kind, 'html');
  assert.equal(page.title, 'Hi');
  assert.ok(page.html.includes('ABCJS.renderAbc'));
  assert.equal(Plugins.normalizeResult(plugin.action('nothing', 2, '', '', 'en')).kind, 'message');
});

test('every interface language has the same keys and placeholders', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'i18n.js'), 'utf-8');
  const body = src.slice(src.indexOf('const STRINGS = {'), src.indexOf("// 'system' (ou valeur"));
  const strings = new Function(body + '; return STRINGS;')();
  const params = value => (value.match(/\{\w+\}/g) || []).sort();
  assert.deepEqual(Object.keys(strings).sort(), ['de', 'en', 'es', 'fr']);
  for (const [lang, dict] of Object.entries(strings)) {
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(strings.fr).sort(), lang);
    for (const key of Object.keys(dict)) assert.deepEqual(params(dict[key]), params(strings.fr[key]), `${lang} ${key}`);
  }
});

test('plugin newNote result keeps a name and rejects paths', () => {
  assert.deepEqual(Plugins.normalizeResult({ newNote: { name: 'a.b01', selectStart: 2 } }), { kind: 'newNote', name: 'a.b01', selectStart: 2 });
  assert.equal(Plugins.normalizeResult({ newNote: { name: '../x' } }), null);
  assert.equal(Plugins.normalizeResult({ newNote: { name: '.cache' } }), null);
});

test('free note name bumps the final number', () => {
  const taken = new Set(['x01.txt', 'x02.txt']);
  assert.equal(Plugins.freeNoteName('x01', taken, ['.txt']), 'x03');
  assert.equal(Plugins.freeNoteName('x', new Set(['x.txt']), ['.txt']), 'x');
});

test('derived-note plugin proposes the last segment with 01', () => {
  const file = require('node:path').join(__dirname, '..', '..', 'zettelium-plugins', 'plugins', 'derived-note.js');
  const plugin = new Function(require('node:fs').readFileSync(file, 'utf-8') + '; return Plugin;')();
  const result = Plugins.normalizeResult(plugin.action('', 0, '', '', 'en', 'maison.bricolage.plomberie'));
  assert.equal(result.name, 'maison.bricolage.plomberie01');
  assert.equal(result.name.slice(result.selectStart), 'plomberie01');
});

test('help exists and renders in every language', () => {
  const path = require('node:path').join(__dirname, '..', 'src', 'help.js');
  const body = require('node:fs').readFileSync(path, 'utf-8').split('// Tout élément `data-help`')[0].replace("'use strict';", '');
  const texts = new Function(body + '; return HelpTexts;')();
  assert.deepEqual(Object.keys(texts).sort(), ['de', 'en', 'es', 'fr']);
  for (const text of Object.values(texts)) {
    assert.ok(Txt2TagsRender.renderAstToHtml(Txt2TagsParser.parse(text, { keepBlankLines: true }), {}).includes('<h1'));
    assert.ok(!text.includes('{{'));
  }
});

test('template.html: every screen is a top-level element (balanced divs)', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'template.html'), 'utf-8')
    .replace(/<!--[\s\S]*?-->/g, '');
  let depth = 0;
  const screens = {};
  for (const m of html.matchAll(/<div\b[^>]*>|<\/div>/g)) {
    if (m[0] === '</div>') { depth--; continue; }
    const id = /id="([a-z-]+-screen)"/.exec(m[0]);
    if (id) screens[id[1]] = depth;
    depth++;
  }
  assert.equal(depth, 0);
  assert.ok(Object.keys(screens).length >= 6);
  for (const [id, d] of Object.entries(screens)) assert.equal(d, 0, id);
});

test('markdown preference: only markdown marks are interpreted', () => {
  const html = (src, markdown) => Txt2TagsRender.renderAstToHtml(Txt2TagsParser.parse(src, { markdown }), {});
  assert.equal(html('a *b* ~~c~~ //d// --e--', true), '<p>a <i>b</i> <s>c</s> //d// --e--</p>');
  assert.equal(html('a *b* //d//', false), '<p>a *b* <i>d</i></p>');
  assert.equal(html('= T =', true), '<p>= T =</p>');
  assert.ok(html('## T', true).startsWith('<h2'));
  assert.deepEqual(Txt2TagsParser.parse('<!-- x -->', { markdown: true }).map(b => b.type), ['Comment']);
  assert.deepEqual(Txt2TagsParser.parse('% x', { markdown: true }).map(b => b.type), ['Paragraph']);
  assert.equal(Txt2TagsToc.build('= a =\n# b', true).length, 1);
  assert.equal(Txt2TagsSummary.levelOneTitle('## x\n# Titre', true), 'Titre');
  assert.equal(Txt2TagsSummary.levelOneTitle('= Titre =', true), null);
  assert.ok(Highlight.highlight('<!-- x -->', '', true).includes('hl-comment'));
  assert.ok(Highlight.highlight('a *b*', '', true).includes('hl-markup'));
});

test('markdown preference: formatting commands', () => {
  const apply = (text, r) => text.slice(0, r.rangeStart) + r.replacement + text.slice(r.rangeEnd);
  const F = EditorFormatting;
  assert.equal(apply('= a =', F.toggleHeading('= a =', 0, 0, 2, true)), '## a');
  assert.equal(apply('## a', F.toggleHeading('## a', 0, 0, 2, true)), 'a');
  assert.equal(apply('## a', F.toggleHeading('## a', 0, 0, 1, false)), '= a =');
  assert.equal(apply('**a**', F.toggleItalic('**a**', 2, 3, true)), '***a***');
  assert.equal(apply('***a***', F.toggleItalic('***a***', 3, 4, true)), '**a**');
  assert.equal(apply('a\nb', F.toggleComment('a\nb', 0, 3, true)), '<!-- a -->\n<!-- b -->');
  assert.equal(apply('<!-- a -->', F.toggleComment('<!-- a -->', 0, 0, true)), 'a');
});

test('tag insertion and link titles', () => {
  assert.equal(EditorFormatting.cleanTagName(' #deux mots! '), 'deux-mots');
  assert.equal(EditorFormatting.cleanTagName('#!'), null);
  assert.equal(EditorFormatting.tagInsertion('ab', 1, 1, 't'), ' #t ');
  assert.equal(EditorFormatting.tagInsertion('(', 1, 1, 't'), '#t');
  const ast = Txt2TagsParser.parse('[[jardin.md|id1]]');
  const render = title => Txt2TagsRender.renderAstToHtml(ast, { linkTitle: () => title });
  assert.ok(render('Mon <jardin>').startsWith('<p>Mon &lt;jardin&gt; - <span'));
  assert.ok(render('Jardin').startsWith('<p><span'));
});

test('plugin catalog keeps only scripts of the plugins repository', () => {
  const raw = 'https://raw.githubusercontent.com/luginf/zettelium-plugins/main/plugins/';
  assert.deepEqual(PluginCatalog.scriptUrls([
    { download_url: raw + 'a.js' }, { download_url: raw + 'b.txt' }, { download_url: null },
    { download_url: 'https://example.com/c.js' },
  ]).map(p => p.fileName), ['a.js']);
});

test('attachments: names, plan, paths and link rewriting', () => {
  const A = Attachments;
  assert.ok(A.isImageName('a.JPEG') && !A.isImageName('a.md') && A.looksBinary('x\u0000'));
  assert.equal(A.sanitize(' Été à Paris (1) '), 'Été-à-Paris-1');
  assert.deepEqual([...A.planRenames(['media/a.01.jpg', 'media/x.jpg'], 'a', true, () => ['a.01.jpg', 'x.jpg'])],
    [['media/x.jpg', 'a.02.jpg']]);
  assert.equal(A.relativePath('a/b', 'media', 'x.png'), '../../media/x.png');
  assert.equal(A.resolve('', '../x.png'), null);
  assert.equal(A.rewrite('[../media/o.jpg] ![a](../media/o.jpg) [o.jpg] [http://x/media/o.jpg]', 'n', new Map([['media/o.jpg', 'z.jpg']])),
    '[../media/z.jpg] ![a](../media/z.jpg) [o.jpg] [http://x/media/o.jpg]');
  assert.equal(Txt2TagsParser.parse('[été.01.jpg]')[0].inlines[0].type, 'Image');
  assert.equal(INI.parse(INI.stringify({ listImages: true, imageMaxKb: 300 }, [])).settings.listImages, true);
});

test('plugin replies are revalidated by the host', () => {
  const S = Plugins.sanitizeResult;
  assert.equal(S({ kind: 'newNote', name: '../../x', selectStart: 0 }), null);
  assert.equal(S({ kind: 'text', text: 3 }), null);
  assert.deepEqual(S({ kind: 'renameImages', mode: 'id', files: ['a.txt'] }), { kind: 'renameImages', mode: 'id' });
  assert.equal(S({ kind: 'renameImages', mode: '../x' }), null);
});

test('normalizeResult keeps a timer, drops empty phases', () => {
  assert.deepEqual(
    Plugins.normalizeResult({ timer: { title: 'P\nx', repeat: true, phases: [{ seconds: 60, label: 'w' }, { seconds: 0 }, null] } }),
    { kind: 'timer', title: 'P x', phases: [{ seconds: 60, label: 'w' }], repeat: true });
  assert.deepEqual(Plugins.normalizeResult({ timer: { title: 'C', repeat: true } }),
    { kind: 'timer', title: 'C', phases: [], repeat: false });
});

test('PluginTimer.position cycles pomodoro phases and finishes a countdown', () => {
  const pomo = { phases: [{ seconds: 60, label: 'w' }, { seconds: 10, label: 'p' }], repeat: true };
  assert.deepEqual(PluginTimer.position(pomo, 60000), { phase: 1, step: 1, shownMs: 10000, finished: false });
  assert.deepEqual(PluginTimer.position(pomo, 70500), { phase: 0, step: 2, shownMs: 59500, finished: false });
  const once = { phases: [{ seconds: 30, label: 't' }], repeat: false };
  assert.equal(PluginTimer.position(once, 29999).finished, false);
  assert.equal(PluginTimer.position(once, 30000).finished, true);
  assert.deepEqual(PluginTimer.position({ phases: [], repeat: false }, 65000), { phase: -1, step: 0, shownMs: 65000, finished: false });
});

test('PluginTimer.format rounds countdowns up', () => {
  assert.equal(PluginTimer.format(1500000, true), '25:00');
  assert.equal(PluginTimer.format(1, true), '0:01');
  assert.equal(PluginTimer.format(999, false), '0:00');
  assert.equal(PluginTimer.format(3723000, false), '1:02:03');
});

test('sanitizeResult keeps a timer coming back from the sandbox', () => {
  const r = Plugins.normalizeResult({ timer: { title: 'T', phases: [{ seconds: 5, label: 'x' }] } });
  assert.deepEqual(Plugins.sanitizeResult(r), r);
});

test('Plugins.needsNewerApp reads the api level of the plugin header', () => {
  assert.equal(Plugins.requiredApi("var Plugin = { name: 'x' };"), 1);
  assert.equal(Plugins.requiredApi('var Plugin = {\n    version: "2027-01-01",\n    api: 7,\n};'), 7);
  assert.equal(Plugins.requiredApi("// api: 9\nvar Plugin = { note: 'see api: 9' };"), 1);
  assert.equal(Plugins.needsNewerApp(`var Plugin = { api: ${Plugins.API} };`), false);
  assert.equal(Plugins.needsNewerApp(`var Plugin = { api: ${Plugins.API + 1} };`), true);
});

test('Published plugins run on the current api level', () => {
  const fs = require('fs'), dir = require('path').join(__dirname, '../../zettelium-plugins/plugins');
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) assert.equal(Plugins.needsNewerApp(fs.readFileSync(`${dir}/${f}`, 'utf8')), false, f);
});

test('PluginCatalog.updateAvailable compares content, then dates', () => {
  const src = (v, body = 'x') => `var Plugin = {\n${v ? `    version: "${v}",\n` : ''}    action: function () { return '${body}'; }\n};\n`;
  assert.equal(PluginCatalog.version(src('2026-12-03')), '2026-12-03');
  assert.equal(PluginCatalog.version('var Plugin = { version: "1.2" }'), null);
  assert.equal(PluginCatalog.updateAvailable(src('2026-12-03'), src('2026-12-03')), false);
  assert.equal(PluginCatalog.updateAvailable(src('2026-12-03').replace(/\n/g, '\r\n'), src('2026-12-03')), false);
  assert.equal(PluginCatalog.updateAvailable(src('2026-11-28'), src('2026-12-03', 'y')), true);
  assert.equal(PluginCatalog.updateAvailable(src('2026-12-03', 'edited'), src('2026-12-03')), false);
  assert.equal(PluginCatalog.updateAvailable(src(null), src('2026-12-03')), true);
  assert.equal(PluginCatalog.updateAvailable(src('2026-12-03'), src(null, 'y')), true);
});

test('Image paths with decomposed accents, other scripts and %20', () => {
  const nfd = 'été';
  assert.deepEqual(Attachments.imageRefs(`[${nfd}.png]`).map(r => r.path), [`${nfd}.png`]);
  assert.equal(Txt2TagsRegexes.img.exec(`[${nfd}.png]`).groups.path, `${nfd}.png`);
  assert.equal(Txt2TagsRegexes.img.exec('[фото.png]').groups.path, 'фото.png');
  assert.equal(Attachments.sanitize(`${nfd} 1`), `${nfd}-1`);
  assert.equal(Attachments.resolve('', 'media/photo%20%C3%A9t%C3%A9.png'), 'media/photo été.png');
  assert.equal(Attachments.resolve('', '100%.png'), '100%.png');
});

test('Angle-bracket markdown image with spaces', () => {
  const text = 'voir ![photo](<media/photo été.png>) et [b.png]';
  assert.equal(Txt2TagsRegexes.markdownImg.exec(text).groups.apath, 'media/photo été.png');
  assert.deepEqual(Attachments.imageRefs(text).map(r => r.path), ['media/photo été.png', 'b.png']);
  assert.equal(Attachments.rewrite(text, '', new Map([['media/photo été.png', 'note-1.png']])),
    'voir ![photo](<media/note-1.png>) et [b.png]');
  assert.equal(Txt2TagsRegexes.markdownImg.exec('![](photo été.png)'), null);
});

test('Fit longest side and suggested side', () => {
  assert.deepEqual(Attachments.fitSide(4000, 3000, 1600), [1600, 1200]);
  assert.deepEqual(Attachments.fitSide(1800, 3200, 1600), [900, 1600]);
  assert.deepEqual(Attachments.fitSide(800, 600, 1600), [800, 600]);
  assert.deepEqual(Attachments.fitSide(800, 600, 0), [800, 600]);
  assert.equal(Attachments.suggestedSide(4000), 1600);
  assert.equal(Attachments.suggestedSide(800), 600);
  assert.equal(Attachments.suggestedSide(1), 1);
});

test('attachments: mentioned names and removal of image lines', () => {
  const A = Attachments;
  const text = "voir [photo%20été.png] et ![x](<../media/Ma Photo.JPG>) et ![](a/b/c.gif)\nj'ai mis mon image vacances.jpeg ici\n[nfd.png]";
  const names = A.mentionedImageNames(text);
  for (const n of ['photo été.png', 'ma photo.jpg', 'photo.jpg', 'c.gif', 'vacances.jpeg', 'mon image vacances.jpeg']) assert.ok(names.has(n), n);
  assert.ok(A.mentionedImageNames('[Photo été.png]').has(A.normalizedName('Photo%20e\u0301te\u0301.PNG')));
  assert.ok(!A.mentionedImageNames('rien ici\nfichier.pngx').has('fichier.png'));
  const t = 'a\n[x.png]\nvoir [x.png] ici\n![](<../media/y z.png>)\n[x.png]';
  assert.equal(A.removeImageLines(t, 'n', 'n/x.png'), 'a\nvoir [x.png] ici\n![](<../media/y z.png>)\n');
  assert.equal(A.removeImageLines(t, 'n', 'media/y z.png'), 'a\n[x.png]\nvoir [x.png] ici\n[x.png]');
  assert.equal(A.removeImageLines(t, 'n', 'autre.png'), t);
});

// --- Graphe des liens (graph.js, port de NoteGraph.kt) ------------------------

function gEntry(n) { return { path: `n${n}.txt`, name: `n${n}.txt`, title: `Note ${n}`, zkId: `id2026010${n}x000000`, links: [] }; }
function gLink(e, to) { e.links.push({ zkId: `id2026010${to}x000000` }); }
function gGraph() { // 1 -> 2 -> 3 -> 4, 5 isolee
  const es = [1, 2, 3, 4, 5].map(gEntry);
  gLink(es[0], 2); gLink(es[1], 3); gLink(es[2], 4);
  return NoteGraph.build(es);
}

test('graph: build resolves links, keeps all notes as nodes', () => {
  const g = gGraph();
  assert.equal(g.nodes.size, 5);
  assert.deepEqual(g.edges, [{ from: 'n1.txt', to: 'n2.txt' }, { from: 'n2.txt', to: 'n3.txt' }, { from: 'n3.txt', to: 'n4.txt' }]);
});

test('graph: broken link becomes a ghost node', () => {
  const e = gEntry(1); e.links.push({ zkId: 'id99999999x999999' });
  const g = NoteGraph.build([e]);
  assert.equal(g.nodes.get('ghost:id99999999x999999').isGhost, true);
  assert.equal(g.edges.length, 1);
});

test('graph: self links and duplicates are ignored', () => {
  const a = gEntry(1), b = gEntry(2);
  gLink(a, 1); gLink(a, 2); gLink(a, 2);
  assert.equal(NoteGraph.build([a, b]).edges.length, 1);
});

test('graph: neighborhood follows links both ways up to depth', () => {
  const g = gGraph();
  assert.deepEqual([...g.neighborhood('n2.txt', 1).nodes.keys()].sort(), ['n1.txt', 'n2.txt', 'n3.txt']);
  assert.equal(g.neighborhood('n2.txt', 1).edges.length, 2);
  assert.deepEqual([...g.neighborhood('n2.txt', 2).nodes.keys()].sort(), ['n1.txt', 'n2.txt', 'n3.txt', 'n4.txt']);
  assert.ok(!g.neighborhood('n2.txt', 3).contains('n5.txt'));
  assert.equal(g.neighborhood('nope', 2).nodes.size, 0);
});

test('graph: tree is preorder, depth-limited, cycles cut', () => {
  const g = gGraph();
  const rows = g.tree('n2.txt', 1);
  assert.deepEqual(rows.map(r => r.node.key), ['n2.txt', 'n1.txt', 'n3.txt']);
  assert.deepEqual(rows.map(r => r.depth), [0, 1, 1]);
  const es = [1, 2, 3].map(gEntry); gLink(es[0], 2); gLink(es[1], 3); gLink(es[2], 1);
  const cyc = NoteGraph.build(es).tree('n1.txt', 3);
  assert.deepEqual(cyc.map(r => r.depth), [0, 1, 1]);
});

test('graph: layout is deterministic, finite, center fixed at origin', () => {
  const edges = [[0, 1], [0, 2], [1, 3]];
  const a = GraphLayout.layout(4, edges), b = GraphLayout.layout(4, edges);
  assert.deepEqual([...a], [...b]);
  assert.ok([...a].every(Number.isFinite));
  assert.equal(a[0], 0); assert.equal(a[1], 0);
  const p = GraphLayout.layout(3, [[0, 1], [0, 2]]);
  assert.ok(Math.hypot(p[2] - p[4], p[3] - p[5]) > 0.3);
});

// ---- webdav.js : analyse du Multi-Status + handles contre un faux Nextcloud ----

function fakeNextcloud() {
  const PREFIX = '/remote.php/dav/files/alice/';
  const files = new Map();      // chemin relatif -> { body: string, mtime: ms }
  const dirs = new Set(['']);
  const log = [];
  const rel = u => decodeURIComponent(new URL(u).pathname.slice(PREFIX.length)).replace(/\/+$/, '');
  const parentOf = p => p.split('/').slice(0, -1).join('/');
  const entry = (p, isDir) => {
    const f = files.get(p);
    const href = PREFIX + p.split('/').filter(Boolean).map(encodeURIComponent).join('/') + (isDir ? '/' : '');
    return `<d:response><d:href>${href.replace(/&/g, '&amp;')}</d:href><d:propstat><d:prop>` +
      `<d:getlastmodified>${new Date(isDir ? 0 : f.mtime).toUTCString()}</d:getlastmodified>` +
      (isDir ? '<d:resourcetype><d:collection/></d:resourcetype>'
             : `<d:getcontentlength>${Buffer.byteLength(f.body)}</d:getcontentlength><d:resourcetype/><d:getetag>&quot;e${f.mtime}&quot;</d:getetag>`) +
      '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
  };
  const handler = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    log.push(method + ' ' + decodeURIComponent(u.pathname));
    if (u.pathname === '/index.php/csrftoken') return new Response(JSON.stringify({ token: 'tok' }));
    if (u.pathname === '/ocs/v1.php/cloud/user') return new Response(JSON.stringify({ ocs: { data: { id: 'alice' } } }));
    assert.equal(init.headers.requesttoken, 'tok');
    const p = rel(url);
    if (method === 'PROPFIND') {
      const isDir = dirs.has(p);
      if (!isDir && !files.has(p)) return new Response('', { status: 404 });
      let xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' + entry(p, isDir);
      if (isDir && init.headers.Depth === '1') {
        for (const d of dirs) if (d && parentOf(d) === p) xml += entry(d, true);
        for (const f of files.keys()) if (parentOf(f) === p) xml += entry(f, false);
      }
      return new Response(xml + '</d:multistatus>', { status: 207 });
    }
    if (method === 'GET') {
      if (!files.has(p)) return new Response('', { status: 404 });
      const f = files.get(p);
      return new Response(f.body, { headers: { 'Last-Modified': new Date(f.mtime).toUTCString(), ETag: '"e' + f.mtime + '"' } });
    }
    if (method === 'PUT') {
      if (!dirs.has(parentOf(p))) return new Response('', { status: 409 });
      if (init.headers['If-None-Match'] === '*' && files.has(p)) return new Response('', { status: 412 });
      files.set(p, { body: init.body instanceof Blob ? await init.body.text() : String(init.body), mtime: 1700000000000 + log.length * 1000 });
      return new Response('', { status: 201 });
    }
    if (method === 'MKCOL') { dirs.add(p); return new Response('', { status: 201 }); }
    if (method === 'DELETE') {
      if (!files.delete(p)) return new Response('', { status: 404 });
      return new Response(null, { status: 204 });
    }
    if (method === 'MOVE') {
      const dest = rel(init.headers.Destination);
      if (files.has(dest)) return new Response('', { status: 412 });
      files.set(dest, files.get(p)); files.delete(p);
      return new Response('', { status: 201 });
    }
    return new Response('', { status: 405 });
  };
  return { handler, files, dirs, log };
}

async function withFakeNextcloud(fn) {
  const nc = fakeNextcloud();
  const saved = globalThis.fetch;
  globalThis.fetch = nc.handler;
  try {
    const root = WebDav.createRootHandle({ baseUrl: 'https://cloud.test', user: 'alice', folder: '' });
    await fn(nc, root);
  } finally {
    globalThis.fetch = saved;
  }
}

test('webdav: parseMultistatus lit dossiers, fichiers, dates et chemins encodés', () => {
  const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' +
    '<d:response><d:href>/remote.php/dav/files/alice/Notes%20a/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
    '<d:response><d:href>/remote.php/dav/files/alice/Notes%20a/r%26d.txt</d:href><d:propstat><d:prop>' +
    '<d:getlastmodified>Tue, 14 Nov 2023 22:13:20 GMT</d:getlastmodified><d:getcontentlength>12</d:getcontentlength>' +
    '<d:resourcetype/><d:getetag>&quot;abc&quot;</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>' +
    '<d:propstat><d:prop><d:foo/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response></d:multistatus>';
  const [dir, file] = WebDav.parseMultistatus(xml);
  assert.equal(dir.path, '/remote.php/dav/files/alice/Notes a');
  assert.equal(dir.isDir, true);
  assert.equal(file.path, '/remote.php/dav/files/alice/Notes a/r&d.txt');
  assert.equal(file.isDir, false);
  assert.equal(file.size, 12);
  assert.equal(file.lastModified, Date.UTC(2023, 10, 14, 22, 13, 20));
  assert.equal(file.etag, '"abc"');
});

test('webdav: créer, lister, lire, écrire, renommer, supprimer', async () => {
  await withFakeNextcloud(async (nc, root) => {
    const sub = await root.getDirectoryHandle('Notes', { create: true });
    assert.ok(nc.dirs.has('Notes'));
    const fh = await sub.getFileHandle('a é.txt', { create: true });
    const w = await fh.createWritable();
    await w.write('héllo');
    await w.close();
    assert.equal(nc.files.get('Notes/a é.txt').body, 'héllo');
    assert.equal(await (await fh.getFile()).text(), 'héllo');

    const names = [];
    for await (const [name, h] of sub.entries()) names.push([name, h.kind]);
    assert.deepEqual(names, [['a é.txt', 'file']]);
    const st = await (await sub.getFileHandle('a é.txt')).stat();
    assert.equal(st.size, Buffer.byteLength('héllo'));

    // getFileHandle({create:true}) sur un fichier existant ne le vide pas
    const again = await sub.getFileHandle('a é.txt', { create: true });
    assert.equal(await (await again.getFile()).text(), 'héllo');

    await fh.move('b.txt');
    assert.equal(fh.name, 'b.txt');
    assert.ok(nc.files.has('Notes/b.txt') && !nc.files.has('Notes/a é.txt'));

    await sub.removeEntry('b.txt');
    assert.equal(nc.files.size, 0);
    await assert.rejects(sub.getFileHandle('b.txt'), { name: 'NotFoundError' });
    await assert.rejects(sub.removeEntry('b.txt'), { name: 'NotFoundError' });
  });
});

test('webdav: le listing ne télécharge aucun contenu (stat depuis PROPFIND)', async () => {
  await withFakeNextcloud(async (nc, root) => {
    for (const n of ['a.txt', 'b.txt', 'c.txt']) nc.files.set(n, { body: 'x', mtime: 1700000000000 });
    const files = await FSA.listChildren(root, ['.txt'], false);
    assert.equal(files.files.length, 3);
    assert.equal(files.files[0].lastModified, 1700000000000);
    assert.ok(!nc.log.some(l => l.startsWith('GET /remote')), nc.log.join('\n'));
    assert.equal(nc.log.filter(l => l.startsWith('PROPFIND')).length, 1);
  });
});

test('webdav: stat({fresh}) voit une modification externe', async () => {
  await withFakeNextcloud(async (nc, root) => {
    nc.files.set('n.txt', { body: 'v1', mtime: 1700000000000 });
    const fh = await root.getFileHandle('n.txt');
    assert.equal((await fh.stat()).lastModified, 1700000000000);
    nc.files.get('n.txt').mtime = 1700000099000;
    assert.equal((await fh.stat()).lastModified, 1700000000000);          // valeur du listing
    assert.equal((await fh.stat({ fresh: true })).lastModified, 1700000099000);
  });
});

test('webdav: isSameEntry, fichier créé sans dossier parent = erreur', async () => {
  await withFakeNextcloud(async (nc, root) => {
    const a = await root.getDirectoryHandle('D', { create: true });
    const b = await root.getDirectoryHandle('D');
    assert.equal(await a.isSameEntry(b), true);
    assert.equal(await a.isSameEntry(root), false);
    nc.dirs.delete('D');
    await assert.rejects(a.getFileHandle('x.txt', { create: true }));
  });
});

test('editor-formatting: wordRangeAt / lineRangeAt (double et triple clic)', () => {
  const t = 'Premier mot_a, éclair  fin\nLigne 2';
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 2), [0, 7]);
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 7), [0, 7]);          // fin de mot : ce mot
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 10), [8, 13]);        // underscore compris
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 15), [15, 21]);       // accent
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 22), [21, 23]);       // espaces
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 13), [8, 13]);        // entre mot et virgule : le mot
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 14), [14, 15]);       // espace seul après la virgule
  assert.deepEqual(EditorFormatting.wordRangeAt(t, 26), [23, 26]);       // fin de ligne : pas de \n
  assert.deepEqual(EditorFormatting.lineRangeAt(t, 4), [0, 26]);
  assert.deepEqual(EditorFormatting.lineRangeAt(t, 30), [27, t.length]);
});


test('FSA.countNotes: total par dossier, sous-dossiers compris, sans backups ni images', async () => {
  await withFakeNextcloud(async (nc, root) => {
    for (const d of ['A', 'A/B', 'backups', 'C']) nc.dirs.add(d);
    const put = p => nc.files.set(p, { body: 'x', mtime: 1700000000000 });
    ['top.txt', 'A/a1.txt', 'A/a2.txt', 'A/B/b1.txt', 'A/B/pic.png', 'A/B/readme.md', 'backups/top_2024.txt'].forEach(put);
    const counts = await FSA.countNotes(root, ['.txt'], false);
    assert.equal(counts.get(''), 4);        // top + a1 + a2 + b1 (pas .md, .png, ni backups)
    assert.equal(counts.get('A/'), 3);
    assert.equal(counts.get('A/B/'), 1);
    assert.equal(counts.get('C/'), 0);
    assert.equal(counts.has('backups/'), false);
    assert.ok(!nc.log.some(l => l.startsWith('GET /remote')), 'aucun contenu lu');
    const all = await FSA.countNotes(root, ['.txt'], true);   // filtre désactivé : .md compte, image jamais
    assert.equal(all.get(''), 5);
  });
});

// --- Balisage personnalisé (custom.js) ---------------------------------
test('custom: single-char styles and prefix heading', () => {
  const cfg = { bold: '*', italic: '/', underline: '_', strike: '~', mono: '`', headingMarker: '#', headingPrefix: true, comment: ';' };
  CustomSyntax.set(cfg);
  try {
    const blocks = Txt2TagsParser.parse('## Titre\n\ntexte *gras* et /italique/ et ~barre~\n');
    assert.equal(blocks[0].type, 'Heading');
    assert.equal(blocks[0].level, 2);
    const para = blocks.find(b => b.type === 'Paragraph');
    const types = para.inlines.map(i => i.type);
    assert.ok(types.includes('Bold') && types.includes('Italic') && types.includes('Strike'));
    assert.ok(Txt2TagsRegexes.isCommentLine('; note', false));
    assert.ok(!Txt2TagsRegexes.isCommentLine('% note', false));
    assert.equal(Txt2TagsToc.build('# a\ntexte\n## b\n').length, 2);
  } finally {
    CustomSyntax.set(null);
  }
});

test('custom: wrapped heading style and txt2tags headings ignored', () => {
  CustomSyntax.set({ ...CustomSyntax.DEFAULTS, bold: '!!', headingMarker: '=', headingPrefix: false });
  try {
    assert.equal(Txt2TagsParser.parse('=== T ===\n')[0].level, 3);
    assert.ok(Txt2TagsParser.parse('# T\n').every(b => b.type !== 'Heading'));
  } finally {
    CustomSyntax.set(null);
  }
});

test('custom: invalid table disables the mode, encode/decode round-trips', () => {
  const bad = { ...CustomSyntax.DEFAULTS, italic: '**' };
  assert.ok(CustomSyntax.validate(bad));
  CustomSyntax.set(bad);
  assert.equal(CustomSyntax.active(), null);
  const cfg = { ...CustomSyntax.DEFAULTS, bold: '!!', headingPrefix: true };
  assert.deepEqual(CustomSyntax.decode(CustomSyntax.encode(cfg)), cfg);
});

test('Index : noms cherchables avant les contenus, un dossier illisible ne bloque rien', async () => {
  const saved = { State: globalThis.State, list: globalThis.noteExtensionsList, document: globalThis.document, error: console.error };
  globalThis.State = { settings: { idPattern: '\\d{14}', noteExtensionsFilterDisabled: false } };
  globalThis.noteExtensionsList = () => ['.txt'];
  globalThis.document = new EventTarget();
  console.error = () => {};
  try {
    await withFakeNextcloud(async (nc, root) => {
      nc.dirs.add('ok').add('ko');
      for (let i = 0; i < 20; i++) nc.files.set(`ok/n${i}.txt`, { body: `corps ${i} #t${i}`, mtime: 1700000000000 });
      let release, reads = 0, peak = 0;
      const gate = new Promise(r => { release = r; });
      const real = globalThis.fetch;
      globalThis.fetch = async (url, init = {}) => {
        if (init.method === 'PROPFIND' && url.endsWith('/ko')) return new Response('', { status: 500 });
        if (init.method !== 'GET') return real(url, init);
        peak = Math.max(peak, ++reads);
        await gate;
        try { return await real(url, init); } finally { reads--; }
      };
      const repo = { id: 'r', name: 'r', dirHandle: root };
      const pass = Index.indexRepository(repo);
      const second = Index.indexRepository(repo);
      while (peak === 0) await new Promise(r => setTimeout(r, 5));
      assert.equal(Index.entries('r').length, 20);
      assert.ok(Index.entries('r').every(e => e.pending && e.content === ''));
      assert.equal(Index.findByPath('r', 'ok/n3.txt'), undefined);
      assert.deepEqual(Index.progress('r'), { done: 0, total: 20 });
      release();
      await Promise.all([pass, second]);
      assert.equal(peak, 6);
      assert.equal(Index.progress(null), null);
      assert.equal(Index.findByPath('r', 'ok/n3.txt').content, 'corps 3 #t3');
      assert.equal(nc.log.filter(l => l.startsWith('GET ') && l.endsWith('.txt')).length, 20);

      // Passe suivante : rien à relire, et un dossier devenu illisible garde ses notes.
      nc.log.length = 0;
      const now = globalThis.fetch;
      globalThis.fetch = async (url, init = {}) => init.method === 'PROPFIND' && url.endsWith('/ok') ? new Response('', { status: 500 }) : now(url, init);
      await Index.indexRepository(repo);
      assert.equal(Index.entries('r').length, 20);
    });
  } finally {
    globalThis.State = saved.State;
    globalThis.noteExtensionsList = saved.list;
    globalThis.document = saved.document;
    console.error = saved.error;
  }
});
