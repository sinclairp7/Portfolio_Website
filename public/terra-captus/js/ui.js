'use strict';

/* js/ui.js — Terra Captus user interface.
 *
 * Loaded in the browser by <script src="js/ui.js"> (shared global `UI`)
 * and in Node via require(). The board renderer is pure and fully
 * self-contained: it turns a 64-entry board array into an inline-SVG
 * markup string, never touches the DOM and needs no other global, so
 * tests can exercise it under plain Node.
 *
 * Board rendering (TASKS.md "Board and controls"): the 8x8 board is one
 * <svg> with viewBox 0 0 800 800 — 64 square <rect>s (100 units each,
 * chess colours, a1 dark) and one <g> per piece carrying an inline SVG
 * glyph. Orientation follows RULES.md §1/§3: Gold at the bottom, so
 * rank 1 sits at the bottom edge and rank 8 at the top. Gold and Purple
 * share each piece's glyph geometry — the teams differ only in fill
 * colour (RULES.md §1: Purple is the 180° mirror of Gold).
 */

const UI_FILES = 'abcdefgh';
const UI_RANKS = '12345678';
const UI_TYPES = ['M', 'V', 'G', 'S', 'D', 'L'];

const UI = {
  version: '0.1.0',

  /* Colours taken from paytonsinclair.com: neon green on navy, the guild
   * card's browns, gold text and cream highlights. */
  PALETTE: {
    gold: '#ffd23f',
    purple: '#a974ff',
    outline: '#0b0f1a',
    cream: '#ffe8c7',
    light: '#d9b782',
    dark: '#7d451c',
    arrow: '#ff8c1a',
  },

  /* Square-highlight kinds (TASKS.md "Select and move"): renderBoard
   * paints these classes on the square's <rect>, and styles.css gives
   * each class its colour — moves and captures read differently.
   * The Sorcerer flow (TASKS.md "Sorcerer flow") adds three kinds:
   * 'grab' — a diagonal neighbour holding an allied piece the Sorcerer
   * may lift (§7.6.2); 'drop' — a staged landing square for a grabbed
   * piece (§7.6.2); 'swap' — an allied General the Sorcerer may swap
   * with (§7.6b). */
  HINT_CLASSES: {
    move: 'tc-hint-move',
    capture: 'tc-hint-capture',
    selected: 'tc-selected',
    grab: 'tc-hint-grab',
    drop: 'tc-hint-drop',
    swap: 'tc-hint-swap',
  },

  /* Square name of an index (a1 = 0 ... h8 = 63) — same chess
   * convention as Rules.COORD, kept local so this module stands alone
   * under Node require. render.test.js cross-checks the two. */
  squareName(index) {
    if (!Number.isInteger(index) || index < 0 || index > 63) return null;
    return UI_FILES[index % 8] + UI_RANKS[Math.floor(index / 8)];
  },

  /* The piece art from the original Terra Captus rules sheet, as SVG
   * paths in a 100x100 box: Matriarch = crown, Vanguard = shield,
   * General = flag, Druid = lion head, Sorcerer = tower, Milite =
   * helmet. `body` takes the team colour; `ink` is drawn dark. */
  SHAPES: {
    M: {
      body: 'M 50,11.3 C 44.6,11.3 40.2,15.7 40.2,21.1 C 40.2,26.5 44.6,30.9 50,30.9 C 55.4,30.9 59.8,26.5 59.8,21.1 C 59.8,15.7 55.4,11.3 50,11.3 Z M 38.5,33.7 C 37.5,33.7 36.5,33.8 35.7,34 C 32.1,34.7 29.6,36.7 28,40.3 C 26.3,43.9 25.8,49.3 27,55.9 L 28,57 C 30.5,59.4 34.4,60.8 38.4,60.8 C 42.2,60.8 45.9,59.6 48.4,57.4 L 48.4,36.4 C 44.7,34.6 41.3,33.8 38.5,33.7 Z M 61.5,33.7 C 58.7,33.8 55.3,34.6 51.6,36.4 L 51.6,57.4 C 54.1,59.6 57.8,60.8 61.6,60.8 C 65.6,60.8 69.5,59.4 72,57 L 73,55.9 C 74.2,49.3 73.7,43.9 72,40.3 C 70.4,36.7 67.9,34.7 64.3,34 C 63.5,33.8 62.5,33.7 61.5,33.7 Z M 24.3,36.3 L 24.3,36.3 C 19,36.4 14.5,38.4 11.8,42 C 9.5,45.2 8.3,49.6 9.4,55.5 C 9.6,56.4 9.8,57.4 10.1,58.3 C 14.4,61.6 19.7,61.7 24.1,58.4 C 22.4,50.4 22.9,43.8 25.1,38.9 C 25.5,38 26,37.1 26.6,36.3 C 26.1,36.3 25.5,36.3 25,36.3 L 24.3,36.3 C 24.3,36.3 24.3,36.3 24.3,36.3 Z M 75.7,36.3 C 75.7,36.3 75.7,36.3 75.7,36.3 L 75,36.3 C 74.5,36.3 73.9,36.3 73.4,36.3 C 74,37.1 74.5,38 74.9,38.9 C 77.1,43.8 77.6,50.4 75.9,58.4 C 80.3,61.7 85.6,61.6 89.9,58.3 C 90.2,57.4 90.4,56.4 90.6,55.5 C 91.7,49.6 90.5,45.2 88.2,42 C 85.5,38.4 81,36.4 75.7,36.3 Z M 28.1,61.1 C 29.3,65.7 31.2,70.9 33.9,76.4 L 44.4,76.4 L 48.4,66.3 L 48.4,61.3 C 45.5,63.1 42,64 38.4,64 C 34.8,64 31.1,63 28.1,61.1 Z M 71.9,61.1 C 68.9,63 65.2,64 61.6,64 C 58.1,64 54.5,63.1 51.6,61.3 L 51.6,66.3 L 55.6,76.4 L 66.1,76.4 C 68.8,70.9 70.7,65.7 71.9,61.1 Z M 24.9,61.7 C 20.8,64.2 16,64.6 11.6,62.8 C 13.3,66.9 15.9,71.5 19.5,76.4 L 30.4,76.4 C 27.9,71.1 26.1,66.2 24.9,61.7 Z M 75.1,61.7 C 73.9,66.2 72.1,71.1 69.6,76.4 L 80.5,76.4 C 84.1,71.5 86.7,66.9 88.4,62.8 C 84.1,64.6 79.2,64.2 75.1,61.7 Z M 50,70.9 L 46.1,80.8 L 50,88.7 L 53.9,80.8 Z M 20.8,79.6 L 22.8,87.8 L 29.1,87.8 L 25,83.7 L 29.1,79.6 Z M 36.8,79.6 L 39.8,82.5 L 40.9,83.7 L 36.8,87.8 L 46,87.8 L 42.6,80.9 L 43.1,79.6 Z M 56.9,79.6 L 57.2,80.3 L 57.4,80.9 L 54,87.8 L 63.2,87.8 L 59.1,83.7 L 63.2,79.6 Z M 70.9,79.6 L 73.9,82.5 L 75,83.7 L 70.9,87.8 L 77.2,87.8 L 79.2,79.6 Z M 32.9,80.3 L 29.5,83.7 L 32.9,87.1 L 36.4,83.7 Z M 67.1,80.3 L 63.6,83.7 L 67.1,87.1 L 70.5,83.7 Z M 67.1,80.3',
    },
    V: {
      body: 'M 50,9 C 54.5,13.1 68.2,21.3 77.3,21.3 L 77.3,37.7 C 77.3,54.1 63.6,78.7 50,91 C 36.4,78.7 22.7,54.1 22.7,37.7 L 22.7,21.3 C 31.8,21.3 45.5,13.1 50,9 Z M 50,9',
    },
    G: {
      body: 'M 59.2,12.2 C 58.2,12.5 57.3,12.9 56.5,13.3 C 53,15.2 51.8,18.3 50.4,22 C 49,25.6 47.3,29.8 42.7,32.2 C 38.4,34.4 31.8,35 20.9,32.9 C 21.2,40.5 21.1,54.8 18.9,63.9 C 29.3,65.9 35.3,65.3 38.8,63.6 C 41.8,61.8 43.2,59 44.3,54.8 C 45.7,49.4 46.4,41.9 48.5,32.6 L 51.4,33.4 C 50.1,39 49.4,43.9 48.7,48.2 C 49.7,46.8 51.1,45.6 52.8,44.6 C 56.8,42.4 62.8,41.8 72.6,43.4 C 70.3,39 69.7,33.6 70.3,28.3 C 70.9,22.6 72.8,16.9 75.5,12.5 C 68.1,11.3 63.1,11.3 59.7,12.1 C 59.5,12.1 59.4,12.2 59.2,12.2 Z M 79.4,9 C 79.3,9.1 79.1,9.1 79,9.2 C 78.4,9.5 77.8,10.3 77.6,11.5 L 68.6,91 L 72.2,90 L 81.1,11.3 C 81.2,9.5 80.3,8.8 79.4,9 Z M 79.4,9',
    },
    S: {
      body: 'M49.1 9.0L48.1 11.2L47.1 20.9L44.0 28.9L38.8 35.5L26.4 46.4L30.5 46.4L34.3 47.9L34.3 65.4L39.2 68.3L39.3 90.6L60.0 91.0L60.8 90.4L60.8 68.3L65.7 65.4L65.7 47.9L69.5 46.4L73.6 46.4L73.6 45.7L65.9 40.0L57.0 30.6L52.9 20.8L51.9 11.1L50.9 9.0Z',
      ink: 'M44.3 62.2L49.0 63.6L55.7 62.5L51.7 62.2L49.7 62.9L48.3 62.2ZM48.4 51.4L45.1 54.2L45.0 60.1L42.8 60.7L42.7 61.3L43.8 62.0L45.1 61.3L56.6 61.8L57.4 60.8L54.9 59.9L54.7 53.8L51.4 51.3ZM45.3 48.2L52.7 48.4ZM53.2 47.9L63.0 47.9L63.5 47.4ZM34.5 46.5L35.3 47.8L36.6 47.2L38.1 48.0L44.8 47.9Z',
    },
    D: {
      body: 'M 72.7,11.4 C 74.6,11.5 76.5,12 78.4,12.3 L 67.4,23.4 L 71.2,23.4 C 76.4,23.5 84.5,24.5 89.4,27.2 L 83.9,35.9 L 91,39.4 L 91,49 L 82.8,53.4 L 91,60.2 L 91,65.6 C 86,65.4 80.3,65.7 75.3,64.1 L 69.7,62.3 L 73.5,66.6 C 76.8,70.3 78.8,75.9 82.5,81.4 C 76.9,81 71.3,80.1 65.4,77 L 62.6,75.6 L 64.3,88.6 C 59.7,86.5 55.2,83.7 51.8,80.3 C 47.8,76.3 45.5,71.8 45.9,68.1 L 46,67.9 C 49.2,65.8 51.6,62.7 52.9,58.8 C 54.3,54.1 53.9,48.3 51.7,41.8 C 56.3,41.1 59.9,39.3 61.8,36.7 C 63.9,33.7 64.3,30.1 63.1,27.1 C 62,24.1 59.2,21.7 55.5,21.4 C 51.9,21.2 47.7,23.1 43.2,27.5 C 41.2,28.2 39.4,28.9 37.7,29.5 C 37.3,25.9 38,23.1 39.5,20.6 C 41,18.3 43.6,16.2 46.8,14.1 L 46,21.4 L 48.9,19.5 C 55.4,15.3 64.8,11.1 72.7,11.5 L 72.7,11.4 Z M 55.1,24.6 C 55.2,24.6 55.2,24.6 55.3,24.6 C 57.7,24.7 59.3,26.1 60.1,28.1 C 60.8,30.2 60.6,32.8 59.1,34.9 C 57.5,37 54.7,38.8 49.7,39 L 47.4,39.2 L 48.2,41.2 C 50.8,48 51.1,53.6 49.7,57.9 C 48.4,62.1 45.5,65.1 41.4,66.7 L 41.4,66.7 L 22.3,73.2 C 21.3,71.2 20.2,69.2 19.1,67.2 C 20,67.6 21,67.8 22,67.8 C 26,67.8 29.2,64.7 29.2,60.9 C 29.2,57.1 26,54 22,54 C 18.4,54 15.4,56.6 14.9,60 C 13,56.9 11,53.9 9,50.9 L 27.2,42.1 L 28,41.1 C 28.7,38.9 30,37.2 32.6,35.5 C 35.3,33.8 39.2,32.2 44.6,30.4 L 44.9,30.2 L 45.2,30 C 49.3,25.8 52.7,24.5 55.1,24.6 Z M 34.1,39.7 C 32.7,39.7 31.6,40.8 31.6,42.2 C 31.6,43.6 32.7,44.7 34.1,44.7 C 35.6,44.7 36.7,43.6 36.7,42.2 C 36.7,40.8 35.6,39.7 34.1,39.7 Z M 34.1,39.7',
    },
    L: {
      body: 'M 59.8,9 L 52.6,37.2 C 52.5,37.4 52.4,37.5 52,37.7 C 51.7,37.8 51.2,38 50.6,38 C 50,38 49.5,37.8 49.1,37.7 C 48.8,37.5 48.7,37.4 48.6,37.2 L 41.4,9 Z M 42,26 L 45,38 L 45,38 L 45,38 C 45.4,39.2 46.3,40 47.3,40.5 C 48.3,41 49.5,41.2 50.6,41.2 C 51.7,41.2 52.8,41 53.9,40.5 C 54.9,40 55.8,39.2 56.2,38 L 56.2,38 L 56.2,38 L 59.1,26.5 C 66.3,29 71.8,34.3 74.2,41 C 72,42 69.9,42.9 67.7,43.7 C 62.4,45.7 55.6,47.6 50,47.6 C 44.4,47.5 37.6,45.6 32.3,43.5 C 30.1,42.7 27.9,41.7 25.7,40.7 C 28.3,33.8 34.3,28.3 42,26 Z M 24.1,43.7 C 25.8,44.4 28.1,45.5 30.8,46.5 C 36.3,48.6 43.4,50.8 50,50.8 C 56.5,50.9 63.6,48.7 69.2,46.7 C 71.9,45.6 74.2,44.6 75.9,43.8 C 76,56.1 76.7,67.9 74,76.6 C 72.6,81.2 70.3,84.9 66.5,87.5 C 64.1,89.1 61,90.3 57.1,91 L 57.1,63.1 C 62.8,65.9 70.6,63.6 73.3,57.8 C 71.5,53.9 67.3,52 63.1,52 C 58.2,52 53.5,54.7 53.3,59.9 L 53.3,59.9 L 53.3,75.3 L 46.1,75.3 L 46.1,60.1 C 46.1,60.1 46.1,60.1 46.1,60.1 C 46.1,60 46.1,59.9 46.1,59.9 C 46,54.7 41.2,52 36.3,52 C 32.2,52 27.9,53.9 26.1,57.8 C 28.8,63.6 36.6,65.9 42.4,63.1 L 42.4,91 C 38.4,90.3 35.4,89.1 33.1,87.4 C 29.4,84.8 27.1,81.1 25.8,76.4 C 23.3,67.7 24,55.8 24.1,43.7 Z M 24.1,43.7',
    },
  },

  /** Inline SVG glyph markup for a piece type, in a 100x100 box. The
   * team colour comes from the wrapping <g fill>; the dark outline is
   * the stroke, painted behind the fill. */
  glyph(type) {
    const art = UI.SHAPES[type];
    if (!art) throw new Error('unknown piece type: ' + String(type));
    return '<path d="' + art.body + '" stroke="' + UI.PALETTE.outline +
      '" stroke-width="5.5" stroke-linejoin="round" paint-order="stroke"/>' +
      (art.ink ? '<path d="' + art.ink + '" fill="' + UI.PALETTE.outline + '"/>' : '');
  },

  /** Validate a board array: 64 entries, each null or a real piece. */
  validateBoard(board) {
    if (!Array.isArray(board) || board.length !== 64) {
      throw new Error('board must be an array of 64 squares');
    }
    for (let i = 0; i < 64; i++) {
      const p = board[i];
      if (p === null || p === undefined) continue;
      if (typeof p !== 'object' ||
          (p.color !== 'gold' && p.color !== 'purple') ||
          UI_TYPES.indexOf(p.type) < 0) {
        throw new Error('bad piece on square ' + UI.squareName(i));
      }
    }
  },

  /** Validate a highlight map: square-name keys, known hint kinds
   * ('move' | 'capture' | 'selected'). Only own properties count, so
   * prototype keys like 'toString' are rejected like any bad kind. */
  validateHints(hints) {
    if (typeof hints !== 'object' || hints === null || Array.isArray(hints)) {
      throw new Error('hints must be an object');
    }
    const re = /^[a-h][1-8]$/;
    for (const key of Object.keys(hints)) {
      if (!re.test(key)) throw new Error('bad hint square: ' + key);
      if (!Object.prototype.hasOwnProperty.call(UI.HINT_CLASSES, hints[key])) {
        throw new Error('bad hint kind on ' + key + ': ' + String(hints[key]));
      }
    }
  },

  /** Top-left corner of a square in the 800x800 viewBox. `flipped`
   * puts Purple at the bottom. */
  squareXY(index, flipped) {
    const file = index % 8;
    const rank = Math.floor(index / 8);
    return flipped ? { x: (7 - file) * 100, y: rank * 100 } : { x: file * 100, y: (7 - rank) * 100 };
  },

  /** Render a board as inline-SVG markup (pure string, no DOM).
   * `view` (optional): { flipped, last: [indices of the last move],
   * arrows: [{ from, to }] drawn by the player }. */
  renderBoard(board, hints, view) {
    UI.validateBoard(board);
    if (hints !== undefined && hints !== null) UI.validateHints(hints);
    const flipped = !!(view && view.flipped);
    const last = (view && view.last) || [];
    const arrows = (view && Array.isArray(view.arrows)) ? view.arrows : [];
    const out = [];
    const marks = [];
    const labels = []; // drawn last, so pieces never hide the coordinates
    out.push('<svg class="tc-board" viewBox="0 0 800 800" ' +
      'xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Terra Captus board">');
    for (let i = 0; i < 64; i++) {
      const at = UI.squareXY(i, flipped);
      const dark = (i % 8 + Math.floor(i / 8)) % 2 === 0;
      const name = UI.squareName(i);
      const kind = hints && hints[name];
      const cls = [kind ? UI.HINT_CLASSES[kind] : '', last.indexOf(i) >= 0 ? 'tc-last' : ''].join(' ').trim();
      out.push('<rect data-square="' + name + '" x="' + at.x + '" y="' + at.y +
        '" width="100" height="100" fill="' + (dark ? UI.PALETTE.dark : UI.PALETTE.light) + '"' +
        (cls ? ' class="' + cls + '"' : '') + '/>');
      const ink = UI.PALETTE.cream;
      if (at.x === 0) labels.push('<text x="3" y="' + (at.y + 18) + '" fill="' + ink + '">' + name[1] + '</text>');
      if (at.y === 700) labels.push('<text x="' + (at.x + 97) + '" y="797" text-anchor="end" fill="' + ink + '">' + name[0] + '</text>');
      /* Legal targets, chess.com style: a dot on an empty square, a
       * frame around an occupied one. */
      if (kind && kind !== 'selected') {
        marks.push(board[i]
          ? '<rect class="tc-ring tc-ring-' + kind + '" x="' + (at.x + 4) + '" y="' + (at.y + 4) + '" width="92" height="92"/>'
          : '<rect class="tc-dot tc-ring-' + kind + '" x="' + (at.x + 37) + '" y="' + (at.y + 37) + '" width="26" height="26"/>');
      }
    }
    out.push('<g class="tc-marks">' + marks.join('') + '</g>');
    for (let i = 0; i < 64; i++) {
      const p = board[i];
      if (!p) continue;
      const at = UI.squareXY(i, flipped);
      out.push('<g data-square="' + UI.squareName(i) + '" data-type="' + p.type +
        '" data-color="' + p.color + '" fill="' + UI.PALETTE[p.color] +
        '" transform="translate(' + at.x + ',' + at.y + ')"><g class="tc-piece">' +
        UI.glyph(p.type) + '</g></g>');
    }
    /* Player-drawn arrows sit above the pieces and never catch clicks. */
    const arrowMarks = [];
    for (const a of arrows) {
      if (!a || !Number.isInteger(a.from) || !Number.isInteger(a.to)) continue;
      if (a.from < 0 || a.from > 63 || a.to < 0 || a.to > 63 || a.from === a.to) continue;
      arrowMarks.push(UI.arrowMarkup(a.from, a.to, flipped));
    }
    out.push('<g class="tc-arrows" pointer-events="none" opacity="0.8">' + arrowMarks.join('') + '</g>');
    out.push('<g class="tc-labels">' + labels.join('') + '</g>');
    out.push('</svg>');
    return out.join('');
  },

  /** One arrow from the centre of square `from` to square `to`, as SVG
   * markup: a thick shaft ending in a triangular head just inside the
   * target square. Pure string, coordinates in the 800x800 viewBox. */
  arrowMarkup(from, to, flipped) {
    const a = UI.squareXY(from, flipped);
    const b = UI.squareXY(to, flipped);
    const x1 = a.x + 50, y1 = a.y + 50, x2 = b.x + 50, y2 = b.y + 50;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len; // unit direction
    const nx = -uy, ny = ux; // perpendicular
    const tipX = x2 - ux * 12, tipY = y2 - uy * 12;
    const baseX = tipX - ux * 38, baseY = tipY - uy * 38;
    const startX = x1 + ux * 22, startY = y1 + uy * 22;
    const r = (n) => Math.round(n * 10) / 10;
    const color = UI.PALETTE.arrow;
    return '<line x1="' + r(startX) + '" y1="' + r(startY) + '" x2="' + r(baseX) + '" y2="' + r(baseY) +
      '" stroke="' + color + '" stroke-width="18"/>' +
      '<polygon points="' + r(tipX) + ',' + r(tipY) + ' ' +
      r(baseX + nx * 26) + ',' + r(baseY + ny * 26) + ' ' +
      r(baseX - nx * 26) + ',' + r(baseY - ny * 26) + '" fill="' + color + '"/>';
  },

  /** Mount `board` (plus optional square highlights) into a DOM
   * container (browser only): replaces the container's content with
   * the rendered SVG. Validation runs before anything is assigned, so
   * a rejected board or hint map leaves the container untouched. */
  mountBoard(container, board, hints, view) {
    if (!container || typeof container.innerHTML === 'undefined') {
      throw new Error('container element required');
    }
    container.innerHTML = UI.renderBoard(board, hints, view);
  },

  /** Slide the pieces of the move just applied from where they were to
   * where they are, the way online chess does (browser only). `anim`:
   * { move, victims: [{ index, piece }], byAi }. */
  animate(container, anim, flipped) {
    const svg = container.querySelector && container.querySelector('svg');
    if (!svg || typeof svg.animate !== 'function') return;
    const move = anim.move;
    const slides = [[move.from, move.to]];
    if (move.swap) slides.push([move.to, move.from]);
    if (move.grab !== undefined) slides.push([move.grab, move.drop]);
    const marks = svg.querySelector('.tc-marks');
    for (const [from, to] of slides) {
      const holder = svg.querySelector('g[data-square="' + UI.squareName(to) + '"]');
      if (!holder) continue;
      svg.insertBefore(holder, svg.querySelector('.tc-labels')); // above the other pieces
      const a = UI.squareXY(from, flipped);
      const b = UI.squareXY(to, flipped);
      const far = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 100;
      const duration = anim.byAi ? Math.min(650, 360 + far * 45) : 180;
      const run = holder.firstChild.animate(
        [{ transform: 'translate(' + (a.x - b.x) + 'px,' + (a.y - b.y) + 'px)' },
          { transform: 'translate(0px,0px)' }],
        { duration: duration, easing: 'cubic-bezier(0.3, 0.1, 0.25, 1)' });
      /* A captured piece stays in view until the attacker arrives. */
      for (const victim of anim.victims) {
        if (slides[0][1] !== to) break;
        const at = UI.squareXY(victim.index, flipped);
        const ghost = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g');
        ghost.setAttribute('fill', UI.PALETTE[victim.piece.color]);
        ghost.setAttribute('transform', 'translate(' + at.x + ',' + at.y + ')');
        ghost.innerHTML = UI.glyph(victim.piece.type);
        marks.appendChild(ghost);
        run.addEventListener('finish', function () { ghost.remove(); });
      }
    }
  },

  /** Inline-SVG markup for a captured-piece tray: one glyph per piece
   * in capture order, laid out left to right in the same 100-unit
   * boxes as the board (fill/stroke from the team palette, so the
   * tray reads like the board). An empty tray renders as '' — the
   * container stays bare. Pure and self-contained, like renderBoard. */
  renderTray(pieces) {
    if (!Array.isArray(pieces)) throw new Error('tray must be an array of pieces');
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (typeof p !== 'object' || p === null ||
          (p.color !== 'gold' && p.color !== 'purple') ||
          UI_TYPES.indexOf(p.type) < 0) {
        throw new Error('bad piece in tray at position ' + i);
      }
    }
    if (pieces.length === 0) return '';
    const out = [];
    out.push('<svg class="tc-tray-strip" viewBox="0 0 ' + (pieces.length * 100) + ' 100" ' +
      'xmlns="http://www.w3.org/2000/svg" role="img" aria-label="captured pieces">');
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      out.push('<g data-type="' + p.type + '" data-color="' + p.color +
        '" fill="' + UI.PALETTE[p.color] + '"' +
        ' transform="translate(' + (i * 100) + ',0)">' + UI.glyph(p.type) + '</g>');
    }
    out.push('</svg>');
    return out.join('');
  },

  /** Mount captured pieces into a tray container (browser only);
    * validates before assigning, like mountBoard. */
  mountTray(container, pieces) {
    if (!container || typeof container.innerHTML === 'undefined') {
      throw new Error('container element required');
    }
    container.innerHTML = UI.renderTray(pieces);
  },

  /* Escapes a label for safe inclusion in SVG markup. */
  escapeXml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  /** Inline-SVG markup for a choice panel: one button per option, each a
    * rounded rect with an optional piece glyph and a text label. Options
    * are `{ id, label, glyph?, color? }` — `id` is the button's
    * `data-choice` key (the click target), `glyph` is a piece type whose
    * glyph is drawn in `color`'s fill (promotion buttons), and a plain
    * label needs no glyph (the Sorcerer's grab/swap disambiguation).
    * Pure and self-contained, like renderBoard. */
  renderChooser(options) {
    if (!Array.isArray(options) || options.length === 0) {
      throw new Error('chooser needs at least one option');
    }
    const seen = new Set();
    for (const opt of options) {
      if (typeof opt !== 'object' || opt === null) {
        throw new Error('bad chooser option');
      }
      if (typeof opt.id !== 'string' || opt.id === '' ||
          !/^[A-Za-z][A-Za-z0-9_-]{0,11}$/.test(opt.id)) {
        throw new Error('bad chooser id: ' + String(opt.id));
      }
      if (seen.has(opt.id)) throw new Error('duplicate chooser id: ' + opt.id);
      seen.add(opt.id);
      if (typeof opt.label !== 'string' || opt.label === '' || opt.label.length > 24) {
        throw new Error('bad chooser label');
      }
      if (opt.glyph !== undefined) {
        if (UI_TYPES.indexOf(opt.glyph) < 0) throw new Error('bad chooser glyph: ' + String(opt.glyph));
        if (opt.color !== 'gold' && opt.color !== 'purple') {
          throw new Error('glyph option needs a team colour');
        }
      }
    }
    const out = [];
    out.push('<svg class="tc-chooser" viewBox="0 0 ' + (options.length * 120) + ' 130" ' +
      'xmlns="http://www.w3.org/2000/svg" role="group" aria-label="choice">');
    options.forEach((opt, i) => {
      const x = i * 120;
      out.push('<g data-choice="' + opt.id + '">');
      out.push('<rect x="' + (x + 10) + '" y="5" width="100" height="100" ' +
        'fill="#4a260b" stroke="#c2650c" stroke-width="3"/>');
      if (opt.glyph !== undefined) {
        out.push('<g fill="' + UI.PALETTE[opt.color] + '"' +
          ' transform="translate(' + (x + 10) + ',5)">' + UI.glyph(opt.glyph) + '</g>');
      }
      out.push('<text x="' + (x + 60) + '" y="122" text-anchor="middle" ' +
        'font-size="22" fill="' + UI.PALETTE.cream + '">' + UI.escapeXml(opt.label) + '</text>');
      out.push('</g>');
    });
    out.push('</svg>');
    return out.join('');
  },

  /** Mount a choice panel into a container (browser only); validates
    * before assigning, like mountBoard/mountTray. An empty panel is
    * hidden by CSS (#promo:empty), so closing it means mounting
    * nothing — the caller passes [] for "no choices". */
  mountChooser(container, options) {
    if (!container || typeof container.innerHTML === 'undefined') {
      throw new Error('container element required');
    }
    if (!Array.isArray(options) || options.length === 0) {
      container.innerHTML = ''; // closed: no choices to show
      return;
    }
    container.innerHTML = UI.renderChooser(options);
  },
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = UI;
}
if (typeof window !== 'undefined') {
  window.UI = UI;
}