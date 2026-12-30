'use strict';

/* js/rules.js — Terra Captus rules engine.
 *
 * Loaded in the browser by <script src="js/rules.js"> (top-level `const`
 * creates the shared global binding `Rules`) and in Node via require().
 *
 * Rules engine contents (board, coordinates, FEN, moves, buffs, siege,
 * draws, ...) are filled in by the tasks listed in TASKS.md.
 */

const Rules = {
  version: '0.0.8',
};

/* --- Coordinates (RULES.md §1) -------------------------------------
 * Squares are chess coordinates: files a–h, ranks 1–8.
 * A square is stored as an index: a1 = 0 ... h8 = 63,
 * where index = (rank - 1) * 8 + (file), file a=0 ... h=7.
 */

const FILES = 'abcdefgh';
const RANKS = '12345678';

const COORD = {
  FILES,
  RANKS,

  /** 'a1' -> { file: 0, rank: 0 } (both 0-based) or null if invalid. */
  parse(name) {
    if (typeof name !== 'string' || name.length !== 2) return null;
    const file = FILES.indexOf(name[0].toLowerCase());
    const rank = RANKS.indexOf(name[1]);
    if (file < 0 || rank < 0) return null;
    return { file, rank };
  },

  /** { file: 0, rank: 0 } -> 'a1' (or null if out of range). */
  name(file, rank) {
    if (file < 0 || file > 7 || rank < 0 || rank > 7) return null;
    return FILES[file] + RANKS[rank];
  },

  /** 'a1' -> 0 ... 'h8' -> 63, or null if invalid. */
  index(name) {
    const fr = COORD.parse(name);
    return fr ? fr.rank * 8 + fr.file : null;
  },

  /** Index -> square name, e.g. 0 -> 'a1'. */
  nameOf(index) {
    if (index < 0 || index > 63) return null;
    return COORD.name(index % 8, Math.floor(index / 8));
  },

  /** 180° rotation mirror (RULES.md §1/§3): (f, r) -> (7−f, 7−r). */
  mirror(index) {
    if (index < 0 || index > 63) return null;
    return 63 - index;
  },
};

/* --- Pieces --------------------------------------------------------- */

const PIECE_TYPES = ['M', 'V', 'G', 'S', 'D', 'L'];

const PIECES = {
  /** Uppercase letter for Gold, lowercase for Purple, or null. */
  fromLetter(ch) {
    const type = ch.toUpperCase();
    if (PIECE_TYPES.indexOf(type) < 0) return null;
    return { color: ch === type ? 'gold' : 'purple', type };
  },

  /** Piece -> letter ('M', 'l', ...), or null. */
  letter(piece) {
    if (!piece || PIECE_TYPES.indexOf(piece.type) < 0) return null;
    return piece.color === 'gold' ? piece.type : piece.type.toLowerCase();
  },

  /** Same piece mirrored in colour. */
  mirrorColor(piece) {
    return { color: piece.color === 'gold' ? 'purple' : 'gold', type: piece.type };
  },
};

/* --- Board ------------------------------------------------------------
 * A board is a plain array of 64 entries: null (empty) or a piece
 * { color: 'gold'|'purple', type: 'M'|'V'|'G'|'S'|'D'|'L' }.
 */

const BOARD = {
  empty() {
    return new Array(64).fill(null);
  },

  get(board, index) {
    return board[COORD.index(index)];
  },

  set(board, index, piece) {
    const i = COORD.index(index);
    if (i === null) throw new Error('invalid square: ' + index);
    board[i] = piece;
  },

  /** All occupied squares as { square: 'a1', piece }. */
  occupied(board) {
    const out = [];
    for (let i = 0; i < 64; i++) {
      if (board[i]) out.push({ square: COORD.nameOf(i), piece: board[i] });
    }
    return out;
  },

  /** Piece at a square, or null. */
  pieceAt(board, square) {
    const i = COORD.index(square);
    return i === null ? null : board[i];
  },
};

/* --- FEN (RULES.md §3 setup FEN) -------------------------------------
 * Gold uppercase, Purple lowercase, ranks listed 8 -> 1, digits = empty
 * squares. L = Milite.
 */

const FEN = {
  /** Parse a setup FEN into a 64-entry board array. Throws on bad FEN. */
  parse(text) {
    if (typeof text !== 'string') throw new Error('FEN must be a string');
    const ranks = text.split('/');
    if (ranks.length !== 8) throw new Error('FEN must have 8 ranks');
    const board = new Array(64).fill(null);
    for (let row = 0; row < 8; row++) {
      const rank = 7 - row; // first FEN group is rank 8
      let file = 0;
      for (const ch of ranks[row]) {
        if (ch >= '0' && ch <= '9') {
          const n = parseInt(ch, 10);
          if (n < 1 || n > 8) throw new Error('bad FEN digit: ' + ch);
          file += n;
        } else {
          const piece = PIECES.fromLetter(ch);
          if (!piece) throw new Error('bad FEN piece: ' + ch);
          if (file > 7) throw new Error('FEN rank overflows 8 squares');
          board[rank * 8 + file] = piece;
          file++;
        }
      }
      if (file !== 8) throw new Error('FEN rank ' + (rank + 1) + ' does not cover 8 squares');
    }
    return board;
  },

  /** Serialise a board back to setup FEN (inverse of parse). */
  stringify(board) {
    const rows = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = '';
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const piece = board[rank * 8 + file];
        if (!piece) {
          empty++;
        } else {
          if (empty > 0) { row += empty; empty = 0; }
          row += PIECES.letter(piece);
        }
      }
      rows.push(empty > 0 ? row + empty : row);
    }
    return rows.join('/');
  },
};

/* --- The General Buff (RULES.md §6) -----------------------------------
 * A piece adjacent (orthogonally or diagonally) to a friendly General
 * receives +1 square of length on every move vector. The buff is dynamic
 * (board-derived), never stacks, and a General is buffed only by *another*
 * friendly General. The Sorcerer is never buffed.
 * Because the buff is a property of the board, MOVES.pieceMoves applies it
 * automatically: no flag is needed from callers.
 */

const BUFF = {
  /** True when the piece on `index` currently carries the General buff. */
  isBuffed(board, index) {
    if (!Array.isArray(board) || board.length !== 64) return false;
    if (!Number.isInteger(index) || index < 0 || index > 63) return false;
    const piece = board[index];
    if (!piece || piece.type === 'S') return false; // §6: never buffed
    const file = index % 8;
    const rank = Math.floor(index / 8);
    for (const [df, dr] of ALL8) {
      const dest = step(file, rank, df, dr);
      if (dest === null) continue;
      const neighbour = board[dest];
      /* A General's own square is not a neighbour, so this also covers
       * "a General is buffed only by another friendly General". */
      if (neighbour && neighbour.color === piece.color && neighbour.type === 'G') {
        return true;
      }
    }
    return false;
  },
};

/* --- Moves (RULES.md §5, §6, §7.1-§7.6, §8) --------------------------
 * Legal moves for one piece: an array of { from, to, capture } where
 * `from`/`to` are square indices (a1 = 0 ... h8 = 63). `capture` is true
 * when the move lands on an enemy piece. The Sorcerer's §7.6 actions add
 * extra keys (`grab`/`drop`, `swap`) to the same shape; every move is one
 * complete action the engine can apply on its own.
 *
 * Each generator takes a `buffed` flag (§6) and extends its vectors:
 * buffed pieces retain all pre-buff moves — the buff only adds length (§5).
 */

const CARDINAL = [[0, 1], [1, 0], [0, -1], [-1, 0]]; // N, E, S, W
const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]]; // NE, SE, NW, SW
const ALL8 = CARDINAL.concat(DIAGONAL);

/** Square (df, dr) steps from file/rank, or null if off the board. */
function step(file, rank, df, dr) {
  const f = file + df;
  const r = rank + dr;
  if (f < 0 || f > 7 || r < 0 || r > 7) return null;
  return r * 8 + f;
}

/** Landing capture is possible unless the target holds the enemy Matriarch (§5). */
function canLandCapture(board, piece, dest) {
  const victim = board[dest];
  return !!victim && victim.color !== piece.color && victim.type !== 'M';
}

function matriarchMoves(board, piece, from, buffed) {
  /* Buffed Matriarch (rules sheet, "The Matriarch"; §6 table): cardinal
   * moves 1-3 instead of 1-2, and the diagonal capture reaches 1-2 instead
   * of 1. No leaping either way. She never captures cardinally. */
  const maxLen = buffed ? 3 : 2;
  const file = from % 8;
  const rank = Math.floor(from / 8);
  const out = [];
  for (const [df, dr] of CARDINAL) {
    let f = file;
    let r = rank;
    for (let len = 1; len <= maxLen; len++) {
      f += df;
      r += dr;
      if (f < 0 || f > 7 || r < 0 || r > 7) break;
      const stop = r * 8 + f;
      if (board[stop] !== null) break; // no leaping, no cardinal captures
      out.push({ from, to: stop, capture: false });
    }
  }
  for (const [df, dr] of DIAGONAL) {
    const near = step(file, rank, df, dr);
    if (near !== null && canLandCapture(board, piece, near)) {
      out.push({ from, to: near, capture: true });
    }
    if (buffed && near !== null && board[near] === null) {
      const far = step(file, rank, 2 * df, 2 * dr);
      if (far !== null && canLandCapture(board, piece, far)) {
        out.push({ from, to: far, capture: true });
      }
    }
  }
  return out;
}

function generalMoves(board, piece, from, buffed) {
  /* Buffed General (§6 table, §7.2): 1 or 2 squares in all 8 directions;
   * the intermediate square must be empty for the 2-square move. Landing
   * is empty (move) or an enemy (capture, same Matriarch exemption). */
  const maxLen = buffed ? 2 : 1;
  const file = from % 8;
  const rank = Math.floor(from / 8);
  const out = [];
  for (const [df, dr] of ALL8) {
    let f = file;
    let r = rank;
    let blocked = false;
    for (let len = 1; len <= maxLen && !blocked; len++) {
      f += df;
      r += dr;
      if (f < 0 || f > 7 || r < 0 || r > 7) break;
      const stop = r * 8 + f;
      if (board[stop] === null) out.push({ from, to: stop, capture: false });
      else if (canLandCapture(board, piece, stop)) out.push({ from, to: stop, capture: true });
      if (board[stop] !== null) blocked = true; // occupied: no further step
    }
  }
  return out;
}

/* The arm of a Vanguard never starts at zero (§7.3, §13.3): every move is
 * either a cardinal arm stop or a full arm-plus-perpendicular-cap T. */
const VANGUARD_ARMS = [[0, 1], [1, 0], [0, -1], [-1, 0]]; // N, E, S, W
const ARM_MAX = 3;

function vanguardMoves(board, piece, from, buffed) {
  const file = from % 8;
  const rank = Math.floor(from / 8);
  const out = [];
  const seen = new Set();

  function land(dest) {
    if (seen.has(dest)) return;
    seen.add(dest);
    if (board[dest] === null) out.push({ from, to: dest, capture: false });
    else if (canLandCapture(board, piece, dest)) out.push({ from, to: dest, capture: true });
  }

  /* One T mode: arm = cardinal walk of 1..armMax; every stop is a landing
   * (empty -> move, enemy -> capture which ends the arm, own piece -> the
   * arm ends, §7.3). Only from the END of a full-length arm does the cap
   * turn capLen squares to either side (rules sheet, "The Vanguard": turning
   * after 1 or 2 squares would be a diagonal-looking step, which the
   * diagram does not allow). Every square before the landing must be empty. */
  function tMode(armMax, capLen) {
    for (const [df, dr] of VANGUARD_ARMS) {
      let f = file;
      let r = rank;
      for (let len = 1; len <= armMax; len++) {
        f += df;
        r += dr;
        if (f < 0 || f > 7 || r < 0 || r > 7) break;
        const stop = r * 8 + f;
        if (board[stop] !== null) {
          land(stop);
          break;
        }
        land(stop);
        if (len < armMax) continue; // the T only turns at the end of the arm
        /* Perpendicular to (df, dr) is (dr, df) or (-dr, -df). */
        for (const [cf, cr] of [[dr, df], [-dr, -df]]) {
          let cf2 = f;
          let cr2 = r;
          for (let k = 1; k <= capLen; k++) {
            cf2 += cf;
            cr2 += cr;
            if (cf2 < 0 || cf2 > 7 || cr2 < 0 || cr2 > 7) break;
            const cap = cr2 * 8 + cf2;
            if (board[cap] !== null) {
              if (k === capLen) land(cap); // landing square may capture
              break;                       // cap path blocked otherwise
            }
            if (k === capLen) land(cap);
          }
        }
      }
    }
  }

  /* Unbuffed (§7.3): a 3-square arm + cap 1, or a straight stop on the
   * way. Buffed (§6 table): the unbuffed T stays legal, and the arm may be
   * 4 (cap 1) or the cap may be 2 (arm 3): the union, deduplicated. */
  if (buffed) {
    tMode(ARM_MAX, 1);
    tMode(4, 1);
    tMode(3, 2);
  } else {
    tMode(ARM_MAX, 1);
  }
  return out;
}

/* Knight vectors: the Druid is the only leaper (§5, §7.4); unbuffed it has
 * exactly these 8 jumps. */
const KNIGHT8 = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];

/* Buffed Druid (§6 table, §7.4): the 8 knight vectors plus all (±3,±1)/
 * (±1,±3) jumps (8) and all (±2,±2) jumps (4) — 20 vectors, no (3,2)-type.
 * Still leaps: jumping is inherent, intermediate squares never matter. */
const DRUID31 = [[3, 1], [1, 3], [-3, 1], [-1, 3], [3, -1], [1, -3], [-3, -1], [-1, -3]];
const DRUID22 = [[2, 2], [2, -2], [-2, 2], [-2, -2]];
const DRUID20 = KNIGHT8.concat(DRUID31, DRUID22);

function druidMoves(board, piece, from, buffed) {
  const vectors = buffed ? DRUID20 : KNIGHT8;
  const file = from % 8;
  const rank = Math.floor(from / 8);
  const out = [];
  for (const [df, dr] of vectors) {
    const dest = step(file, rank, df, dr);
    if (dest === null) continue;
    if (board[dest] === null) out.push({ from, to: dest, capture: false });
    else if (canLandCapture(board, piece, dest)) out.push({ from, to: dest, capture: true });
  }
  return out;
}

/* §8 Sandwich flanking squares, relative to the landing square: Gold has
 * East and South, Purple the mirrored West and North. */
const SANDWICH_FLANK = {
  gold: [[1, 0], [0, -1]], // E, S
  purple: [[-1, 0], [0, 1]], // W, N
};

/* Gold Milites march NE/NW/SW (§7.5); Purple is the exact 180° mirror
 * (NE/SE/SW), so every Gold vector (df, dr) becomes (-df, -dr). */
function militeMoves(board, piece, from, buffed, moved) {
  /* §7.5: diagonal steps are moves only — never captures, landing must be
   * empty. Lengths: 1 always; +1 while buffed (§6); the first-move bonus
   * adds one more diagonal tile while the piece has not acted yet
   * (movement only, never captures). `moved` is caller-owned state (§13.6
   * repetition keys): retained across a Sorcerer grab, lost permanently
   * after the piece's first action of any kind. */
  const gold = piece.color === 'gold';
  const sgn = gold ? 1 : -1;
  const file = from % 8;
  const rank = Math.floor(from / 8);
  const out = [];
  const dirs = [[sgn, sgn], [-sgn, sgn], [-sgn, -sgn]]; // Gold: NE, NW, SW
  const maxLen = buffed ? (moved ? 2 : 3) : (moved ? 1 : 2);
  const flank = gold ? SANDWICH_FLANK.gold : SANDWICH_FLANK.purple;
  /* §9: any landing on the mover's own promotion zone promotes — march,
   * sandwich and cardinal capture alike ("landing includes via sandwich";
   * §5 counts a capture as a landing). The flag tells the engine to swap
   * the Milite for the player's choice of G/V/D (§9); promotion ends the
   * turn and the new piece acts from the next one. Only the landing is
   * checked, so a Milite sitting in the zone does not promote until it
   * lands there again. */
  const zone = PROMO_ZONE[piece.color];
  const push = (to, extra) => {
    const move = Object.assign({ from, to, capture: false }, extra);
    if (zone.indexOf(to) >= 0) move.promotion = true; // §9: flag, not false
    out.push(move);
  };
  /* §8 Sandwich: an empty landing captures both enemy Milites when both
   * flanking squares hold one — the Milite squeezes through. Landing
   * geometry only (§13.1): every Milite move counts, diagonal or straight;
   * an off-board flank or any other occupant disqualifies. */
  const land = (stop) => {
    const f = stop % 8;
    const r = Math.floor(stop / 8);
    const captured = [];
    for (const [ff, fr] of flank) {
      const s = step(f, r, ff, fr);
      const p = s === null ? null : board[s];
      if (!p || p.color === piece.color || p.type !== 'L') break;
      captured.push(s);
    }
    if (captured.length === flank.length) push(stop, { capture: true, sandwich: true, captured });
    else push(stop);
  };
  for (const [df, dr] of dirs) {
    let f = file;
    let r = rank;
    for (let len = 1; len <= maxLen; len++) {
      f += df;
      r += dr;
      if (f < 0 || f > 7 || r < 0 || r > 7) break;
      const stop = r * 8 + f;
      if (board[stop] !== null) break; // no diagonal captures, no leaping
      land(stop);
    }
  }
  /* Straight ahead (rules sheet, "Milites"): Gold North/West, Purple
   * South/East — move or capture, 1 square, 2 while buffed with the
   * intermediate empty (§13.7 — only Druids leap). The first-move bonus
   * applies to diagonals only. Landing captures follow §5. */
  const straight = gold ? [[0, 1], [-1, 0]] : [[0, -1], [1, 0]];
  for (const [df, dr] of straight) {
    const near = step(file, rank, df, dr);
    if (near !== null && board[near] === null) land(near);
    if (near !== null && canLandCapture(board, piece, near)) {
      push(near, { capture: true }); // a capture is a landing (§5) → §9 applies
    }
    if (buffed) {
      const far = step(file, rank, 2 * df, 2 * dr);
      if (far !== null && near !== null && board[near] === null && board[far] === null) land(far);
      if (
        far !== null && near !== null &&
        board[near] === null && // intermediate empty
        canLandCapture(board, piece, far)
      ) {
        push(far, { capture: true });
      }
    }
  }
  return out;
}

/* --- Promotion squares (RULES.md §9) ----------------------------------
 * Milites promote on landing in their team's corner zone: Gold A8/B8/A7/B7,
 * Purple H1/H2/G1/G2. Needed here by §7.6.5 (a grabbed Milite may not be
 * dropped on a promotion square); the promotion task reuses it. The supply
 * of promotion pieces is unlimited (§2, §13.10): the choices never run out
 * and are not tracked against the board inventory. */
const PROMO_ZONE = {
  gold: ['a8', 'b8', 'a7', 'b7'].map((n) => COORD.index(n)),
  purple: ['h1', 'h2', 'g1', 'g2'].map((n) => COORD.index(n)),
};

/* §9: a Milite promotes to one of General, Vanguard or Druid. */
const PROMO_CHOICES = ['G', 'V', 'D'];

const PROMO = {
  /** Promotion squares for `color`'s Milites (§9) as a Set of indices. */
  zone(color) {
    const squares = PROMO_ZONE[color];
    return squares ? new Set(squares) : null;
  },

  /** True when `index` is one of `color`'s promotion squares (§9). */
  isPromotion(color, index) {
    const zone = PROMO.zone(color);
    return !!zone && zone.has(index);
  },

  /** The promotion targets (§9) as a fresh array: 'G', 'V' or 'D'.
   * Unlimited supply (§2): the same array is returned any number of times
   * and never depends on what the board already holds. */
  choices() {
    return PROMO_CHOICES.slice();
  },

  /** True when `type` is a legal promotion target (§9). */
  isChoice(type) {
    return typeof type === 'string' && PROMO_CHOICES.indexOf(type) >= 0;
  },

  /** The piece a Milite becomes after promoting (§9). The promoted piece
   * gets no first-move bonus — that bonus belongs to original Milites only,
   * and G/V/D never consult the `moved` flag (§7.5). Throws on a colour or
   * target outside the rules. */
  promotedPiece(color, type) {
    if (color !== 'gold' && color !== 'purple') {
      throw new Error('invalid team: ' + String(color));
    }
    if (!PROMO.isChoice(type)) {
      throw new Error('invalid promotion target: ' + String(type));
    }
    return { color, type };
  },
};

/* --- The Siege — "Rex" (RULES.md §10) ---------------------------------
 * The Matriarch is captured only by siege (§5, §7.1): she has zero legal
 * moves AND every orthogonally adjacent on-board square holds an enemy
 * piece — friendly pieces never complete a siege, so the start position
 * (both Matriarchs boxed in by friends) is not one. The detector is a
 * pure function of the board; the Rex declaration and the 2-turn defense
 * window are the GAME state machine's business. */

const SIEGE = {
  /** True when `color`'s Matriarch is under siege (§10 "who counts"):
   * zero legal moves and every orthogonally adjacent on-board square
   * holds an enemy piece. Both conditions are required — a Matriarch
   * boxed in by friendlies (the start) or with an empty neighbour is
   * not under siege. A missing Matriarch counts as no siege (a siege
   * cannot complete on an empty board). */
  isSieged(board, color) {
    if (!Array.isArray(board) || board.length !== 64) return false;
    if (color !== 'gold' && color !== 'purple') return false;
    let mIndex = -1;
    for (let i = 0; i < 64; i++) {
      const p = board[i];
      if (p && p.color === color && p.type === 'M') mIndex = i;
    }
    if (mIndex < 0) return false;
    const enemy = color === 'gold' ? 'purple' : 'gold';
    const file = mIndex % 8;
    const rank = Math.floor(mIndex / 8);
    for (const [df, dr] of CARDINAL) {
      const neighbour = step(file, rank, df, dr);
      if (neighbour === null) continue; // off-board side: nothing to check
      const piece = board[neighbour];
      if (!piece || piece.color !== enemy) return false; // friendly/empty blocks the siege
    }
    return MOVES.pieceMoves(board, mIndex).length === 0;
  },
};

/* §7.6 Sorcerer — the two special actions.
 * (a) Teleport (+ optional grab), unlimited: any unoccupied destination,
 *     distance irrelevant, never buffed, never a capture (§7.6.6). With a
 *     grab, one allied piece — never a Matriarch, never an enemy (§7.6.2) —
 *     is lifted from one of the 4 diagonal neighbours and dropped on the
 *     same relative diagonal as the destination or on one of the 2 cardinals
 *     attached to it (§7.6.2). Destination and drop square must both have
 *     been unoccupied before the action (§7.6.3), so all three squares
 *     (Sorcerer's, destination, drop) are distinct; a grabbed Milite keeps
 *     its first-move bonus (§7.6.4 — caller-owned state, like `moved`) and
 *     may not be dropped on a promotion square (§7.6.5).
 * (b) General swap, once per game (§7.6b): trade squares with any allied
 *     General wherever it stands, movement rules irrelevant. The
 *     once-per-game flag is caller-owned: `opts.swapUsed` (default false). */
function sorcererMoves(board, piece, from, opts) {
  const out = [];

  /* (a) Plain teleport: { from, to } — any unoccupied square. */
  for (let i = 0; i < 64; i++) {
    if (i !== from && board[i] === null) out.push({ from, to: i, capture: false });
  }

  /* (a) Teleport with grab: { from, to, grab, drop } — `grab` is the lifted
   * piece's square, `drop` its landing. Drop candidates relative to the
   * destination: the same diagonal (df, dr) and the 2 cardinals (df, 0),
   * (0, dr) — NE → NE/N/E, NW → NW/N/W, SE → SE/S/E, SW → SW/S/W (§7.6.2).
   * Purple is the 180° mirror automatically: diagonals and cardinals flip
   * together under (df, dr) → (−df, −dr). */
  const file = from % 8;
  const rank = Math.floor(from / 8);
  const promo = PROMO_ZONE[piece.color];
  for (const [df, dr] of DIAGONAL) {
    const src = step(file, rank, df, dr);
    if (src === null) continue;
    const grabbed = board[src];
    if (!grabbed || grabbed.color !== piece.color || grabbed.type === 'M') continue;
    const dropCandidates = [[df, dr], [df, 0], [0, dr]];
    for (let to = 0; to < 64; to++) {
      if (to === from || board[to] !== null) continue; // §7.6.3: destination unoccupied
      const tf = to % 8;
      const tr = Math.floor(to / 8);
      for (const [cf, cr] of dropCandidates) {
        /* §7.6.3: the drop square must also have been unoccupied before
         * the action. The Sorcerer's own square and the grab source are
         * occupied by definition, so the board check covers them too;
         * every candidate offset is non-zero, so drop ≠ to holds. */
        const drop = step(tf, tr, cf, cr);
        if (drop === null || board[drop] !== null) continue;
        /* §7.6.5: a grabbed Milite may not be dropped on a promotion
         * square (it would promote on landing); any other piece may. */
        if (grabbed.type === 'L' && promo.indexOf(drop) >= 0) continue;
        out.push({ from, to, grab: src, drop, capture: false });
      }
    }
  }

  /* (b) General swap: { from, to, swap: true } — `to` is the allied General's
   * square; the two pieces trade squares. Enemy pieces never swap (§7.6b),
   * and once the swap has been used (opts.swapUsed) none is offered. */
  if (!(opts && opts.swapUsed)) {
    for (let i = 0; i < 64; i++) {
      if (i === from) continue;
      const other = board[i];
      if (other && other.color === piece.color && other.type === 'G') {
        out.push({ from, to: i, capture: false, swap: true });
      }
    }
  }
  return out;
}

const MOVES = {
  /** Legal moves for the piece on `index`, with the General buff (§6)
   * applied automatically — it is derived from the board, so it is always
   * dynamic and never stacks. `opts` is optional: `opts.moved` (boolean,
   * default false) marks that the piece has already acted and is consulted
   * only by the Milite's first-move bonus (§7.5); `opts.swapUsed` (boolean,
   * default false) marks that this team's Sorcerer has already performed
   * its once-per-game General swap (§7.6b). Both flags are caller-owned
    * state. The Sorcerer returns its §7.6 actions in the same move shape,
    * tagged with `grab`/`drop` or `swap`. Milite moves that land on the
    * mover's promotion zone (§9) carry `promotion: true`; the engine then
    * replaces the Milite with the player's choice from `Rules.PROMO.choices()`.
    * Throws for empty squares and invalid indices. */
  pieceMoves(board, index, opts) {
    if (!Array.isArray(board) || board.length !== 64) {
      throw new Error('board must be a 64-square array');
    }
    if (!Number.isInteger(index) || index < 0 || index > 63) {
      throw new Error('invalid square index: ' + index);
    }
    const piece = board[index];
    if (!piece) throw new Error('no piece on square ' + COORD.nameOf(index));
    const buffed = BUFF.isBuffed(board, index);
    const moved = !!(opts && opts.moved);
    if (piece.type === 'M') return matriarchMoves(board, piece, index, buffed);
    if (piece.type === 'G') return generalMoves(board, piece, index, buffed);
    if (piece.type === 'V') return vanguardMoves(board, piece, index, buffed);
    if (piece.type === 'D') return druidMoves(board, piece, index, buffed);
    if (piece.type === 'L') return militeMoves(board, piece, index, buffed, moved);
    if (piece.type === 'S') return sorcererMoves(board, piece, index, opts);
    throw new Error('moves not implemented for piece type: ' + piece.type);
  },
};

/* --- Game state (RULES.md §4 turns, §10 siege, §11 victory) ------------
 * The minimal engine GAME will consume: one board, the side to move, the
 * caller-owned flags (§13.6 — each Milite's first-move flag, per-team
 * Sorcerer-swap use), the Rex countdown and the finished game. applyMove
 * takes a move object from MOVES.pieceMoves and mutates `state`:
 *
 * - the piece (with its first-move flag intact) is relocated; captures
 *   remove the victim; sandwich moves remove both listed victims (§8);
 *   promotion landings replace the Milite with `opts.promoteAs` (§9 —
 *   the promoted piece acts from the next turn on, and carries no
 *   first-move bonus);
 * - the Sorcerer's grab/swap relocate the grabbed/allied piece too (§7.6);
 * - `state.turn` then flips to the opponent (§4).
 *
 * Siege (§10): when the opponent's Matriarch is under siege right after
 * a move, the mover's side declares "Rex" and the defender gets 2 full
 * turns to break it. The siege is re-checked after every move and resets
 * the moment it breaks (§10.4). If the defender's 2nd turn leaves the
 * enemy Matriarch still besieged, the attacker declares "Rex Captum"
 * and wins (§10.3). Invasion (§11.1): landing your Matriarch on the
 * enemy's corner square (empty there — the enemy Matriarch can never be
 * captured by landing, §5) is an instant win. */

const GAME = {
  /** A fresh game: the §3 starting position with `firstPlayer` to move
   * (§1: "Either player may choose to move first" — 'gold' by default,
   * the document's assumption; 'purple' is the mirrored choice, same
   * board, Purple simply moves first). The §12 draw machinery lives on
   * the state: `drawn`/`reason` (a draw ends the game exactly like a
   * win), `clock` (plies since the last capture or promotion, §12 50-move
   * rule) and `repeats` (position key → count, seeded with the start
   * position — including the chosen side to move — which counts as one
   * occurrence). */
  create(firstPlayer) {
    if (firstPlayer !== undefined && firstPlayer !== 'gold' && firstPlayer !== 'purple') {
      throw new Error('first player must be gold or purple');
    }
    const state = {
      board: FEN.parse(INITIAL_FEN),
      turn: firstPlayer === 'purple' ? 'purple' : 'gold',
      moved: {}, // per-square first-move flags for Milites (§7.5), caller-owned
      swapUsed: { gold: false, purple: false }, // §7.6b, once per game per team
      rex: null, // { color: <defender>, turns: <defense turns taken> } while a siege is live (§10)
      winner: null, // null, or the winning color (§11)
      drawn: false, // true once a §12 draw is declared
      reason: null, // 'invasion' | 'rex-captum' | 'forfeit' | 'stalemate' | 'move-50' | 'threefold' | 'agreement'
      clock: 0, // plies since the last capture or promotion (§12)
      repeats: {}, // position key → occurrences (§12 threefold, §13.6 key)
    };
    state.repeats[GAME.positionKey(state)] = 1;
    return state;
  },

  /** True when the game has finished — a §11 win or a §12 draw. A draw
   * ends the game exactly like a win: no further moves are accepted. */
  isOver(state) {
    return !!state && (!!state.winner || !!state.drawn);
  },

  /** The §12/§13.6 repetition key of `state`: piece placement (the setup
   * FEN of the board) + side to move + the per-team Sorcerer-swap-used
   * flags + each Milite's first-move flag (the squares currently holding
   * a Milite whose `moved` flag is set — flags on other pieces are not
   * part of the key, and a flag left on an empty square by a captured
   * piece is ignored). Same key → same position, per §13.6. */
  positionKey(state) {
    if (!state) throw new Error('state required');
    const militeFlags = [];
    for (let i = 0; i < 64; i++) {
      const p = state.board[i];
      if (p && p.type === 'L' && state.moved[i]) militeFlags.push(i);
    }
    return FEN.stringify(state.board) + ' | ' + state.turn + ' | ' +
      (state.swapUsed.gold ? 'G' : 'g') + (state.swapUsed.purple ? 'P' : 'p') + ' | ' +
      militeFlags.join(',');
  },

  /** The legal moves of the piece on `index` for the side to move
   * (§4). `opts.promoteAs` ('G'|'V'|'D') must be given for promotion
   * landings (§9 — promotion is mandatory, the only choice is the piece);
   * any other move ignores it. The Milite first-move flag and the
   * team's swap flag are read from `state`. Throws once the game is
   * over — a finished game accepts no moves. */
  legalMoves(state, index, opts) {
    if (!state || GAME.isOver(state)) throw new Error('game is over');
    return MOVES.pieceMoves(state.board, index, {
      moved: !!state.moved[index],
      swapUsed: !!state.swapUsed[state.turn],
    });
  },

  /** Apply `move` (from MOVES.pieceMoves) on `state` and return what
  * happened: { captured, promoted, rex, rexCaptum, winner, reason }.
  * `rex`/`rexCaptum` describe this move's siege events; `winner`/`reason`
  * are the §11 victory flags. Throws on a game over, a malformed move,
  * a move from an empty square, a move of the wrong team's piece and a
  * promotion landing without `opts.promoteAs`. The state is mutated;
  * the board array is the same one throughout. */
  applyMove(state, move, opts) {
    if (!state || GAME.isOver(state)) throw new Error('game is over');
    if (!move || typeof move !== 'object') throw new Error('move must be an object');
    const { from, to } = move;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 63 || to < 0 || to > 63) {
      throw new Error('move squares out of range');
    }
    const piece = state.board[from];
    if (!piece) throw new Error('no piece on square ' + COORD.nameOf(from));
    if (piece.color !== state.turn) throw new Error('not ' + state.turn + "'s turn");
    const enemy = piece.color === 'gold' ? 'purple' : 'gold';
    const moved = !!state.moved[from]; // §7.5: the Milite consults its own flag
    const legal = MOVES.pieceMoves(state.board, from, {
      moved,
      swapUsed: !!state.swapUsed[piece.color],
    });
    const match = legal.find((m) =>
      m.from === from && m.to === to &&
      /* grab/drop compare by VALUE: several grab moves can share a
       * destination (different sources or drops), and a truthiness check
       * would let the wrong one through. swap stays a truthiness compare
       * (the key is present only on swap moves). */
      m.grab === move.grab &&
      m.drop === move.drop &&
      !!m.swap === !!move.swap
    );
    if (!match) throw new Error('illegal move: ' + COORD.nameOf(from) + '→' + COORD.nameOf(to));
    /* §9: a promotion landing needs the player's choice — validated before
     * anything is mutated, so a rejected move leaves the state untouched. */
    if (match.promotion && !(opts && PROMO.isChoice(opts.promoteAs))) {
      throw new Error('promotion landing needs opts.promoteAs (G, V or D)');
    }

    const result = { captured: [], promoted: null, rex: false, rexCaptum: false, winner: null, drawn: false, reason: null };

    if (match.swap) {
      /* §7.6b General swap: the two pieces trade squares — `to` holds the
       * allied General, so there is no capture and no relocation through an
       * empty destination. The first-move flags travel with the pieces
       * (inert for a General and a Sorcerer, correct for any Milite that
       * could conceivably be the partner). */
      const general = state.board[to];
      const holder = state.board[from];
      const fromFlag = !!state.moved[from];
      const toFlag = !!state.moved[to];
      state.board[from] = general;
      state.board[to] = holder;
      state.moved[from] = toFlag;
      state.moved[to] = fromFlag;
      state.swapUsed[piece.color] = true; // once per game (§7.6b)
    } else {
      /* §8 Sandwich: one landing removes both flanking victims. */
      if (match.sandwich) {
        for (const victim of match.captured) {
          result.captured.push(state.board[victim]);
          state.board[victim] = null;
        }
      } else if (match.capture) {
        /* Plain landing capture (§5): the victim sits on the destination.
         * The enemy Matriarch can never be captured by landing, so the
         * move generator never offers one. */
        result.captured.push(state.board[to]);
        state.board[to] = null; // cleared before relocation below
      }

      /* Relocate the acting piece — its first-move flag travels with it
       * (§7.6.4: a grabbed Milite keeps its bonus). */
      const acting = state.board[from];
      state.board[from] = null;
      state.board[to] = acting;
      state.moved[to] = true; // §7.5: lost permanently after any action, whatever it was
      delete state.moved[from]; // the square is empty now; the flag lives on the piece's new square

      /* §7.6 Sorcerer grab: the grabbed piece (never a Matriarch) travels
       * from `grab` to `drop`; its flag travels with it, so a grabbed
       * Milite keeps its first-move bonus (§7.6.4). */
      if (match.grab !== undefined) {
        const grabbed = state.board[match.grab];
        state.board[match.grab] = null;
        state.board[match.drop] = grabbed;
        state.moved[match.drop] = !!state.moved[match.grab];
        delete state.moved[match.grab];
      }
    }

    /* §9 Promotion: the landing Milite is replaced by the player's choice
     * and acts from the next turn on — no first-move flag is set. */
    if (match.promotion) {
      const choice = opts && opts.promoteAs;
      if (!PROMO.isChoice(choice)) {
        throw new Error('promotion landing needs opts.promoteAs (G, V or D)');
      }
      const promoted = PROMO.promotedPiece(piece.color, choice);
      state.board[to] = promoted;
      result.promoted = promoted; // the Milite is gone; this piece acts from next turn on
      delete state.moved[to]; // §9: the promoted piece gets no first-move bonus
    }

    /* §4: the turn passes to the opponent. */
    state.turn = enemy;

    /* §11.1 Invasion: landing your Matriarch on the enemy's corner
     * (a8 Gold, h1 Purple) wins instantly — the square was necessarily
     * empty, since the enemy Matriarch can never be captured by
     * landing (§5). The invasion check runs before the siege check: a
     * Matriarch on the enemy corner cannot itself be under siege. */
    const corner = enemy === 'purple' ? COORD.index('a8') : COORD.index('h1'); // a8 for Gold, h1 for Purple (§11.1)
    if (piece.type === 'M' && state.board[to] === piece && to === corner) {
      state.winner = piece.color;
      state.reason = 'invasion';
      result.winner = piece.color;
      result.reason = 'invasion';
      return result;
    }

    /* §10 Siege lifecycle, re-evaluated after every move:
     * - the opponent's Matriarch is besieged → the mover declares "Rex"
     *   and the defense window opens (count 0);
     * - an active siege whose conditions broke (§10.4) resets — by either
     *   side's move, and Rex may be declared again later;
     * - the defender's 2nd turn leaving the enemy Matriarch still besieged
     *   completes "Rex Captum" (§10.3). Turns keep alternating during the
     *   window, so only the defender's own moves advance the count; a
     *   defender with no legal action at all passes and the countdown
     *   continues (§13.4, via GAME.pass). */
    if (state.winner) return result; // defensive: no victory path reaches here today
    const target = state.rex ? state.rex.color : enemy; // whose Matriarch the siege is about
    const besieged = SIEGE.isSieged(state.board, target);
    if (state.rex) {
      if (!besieged) {
        state.rex = null; // broken at any point: the count resets (§10.4)
      } else if (piece.color === state.rex.color) {
        // The defender just used one of their 2 turns (§10.2).
        state.rex = { color: state.rex.color, turns: state.rex.turns + 1 };
        if (state.rex.turns >= 2) {
          /* §10.3: after the defender's 2nd turn the siege stands —
           * "Rex Captum", the attacking side wins. */
          const attacker = state.rex.color === 'gold' ? 'purple' : 'gold';
          state.winner = attacker;
          state.reason = 'rex-captum';
          result.winner = attacker;
          result.reason = 'rex-captum';
          result.rexCaptum = true;
          state.rex = null;
        }
      }
      // The attacker's move during the window changes nothing but the turn.
    } else if (besieged) {
      /* The side that just moved besieges the opponent's Matriarch. */
      state.rex = { color: enemy, turns: 0 };
      result.rex = true; // "Rex" declared after this move (§10.1)
    }

    /* Draws (§12), evaluated only while the game continues — a win above
     * has already returned. Stalemate, the 50-move rule and threefold
     * repetition are checked in that order; any of them ends the game
     * exactly like a win (§12). Hand-built states may lack the bookkeeping
     * fields; they default like a fresh game's. */
    if (state.winner) return result;
    if (!state.clock) state.clock = 0;
    if (!state.repeats) state.repeats = {};

    /* §12 stalemate: the side to move has no legal action at all and no
     * Rex countdown is active → draw. During a countdown a stuck defender
     * passes instead (§13.4), so stalemate never fires while `rex` lives. */
    if (!state.rex && !GAME.hasLegalMoves(state)) {
      state.drawn = true;
      state.reason = 'stalemate';
      result.drawn = true;
      result.reason = 'stalemate';
      return result;
    }

    /* §12 50-move rule (§13.5: chess convention — 100 plies): the clock
     * counts plies since the last capture or promotion; any capture
     * (sandwich included — `capture` is true for those) or promotion
     * resets it. Reaching 100 quiet plies → draw. */
    if (match.capture || match.promotion) {
      state.clock = 0;
    } else {
      state.clock += 1;
    }
    if (state.clock >= 100) {
      state.drawn = true;
      state.reason = 'move-50';
      result.drawn = true;
      result.reason = 'move-50';
      return result;
    }

    /* §12 threefold repetition (§13.6 position key): piece placement +
     * side to move + swap-used flags + each Milite's first-move flag.
     * The third occurrence of any position ends the game. */
    const key = GAME.positionKey(state);
    state.repeats[key] = (state.repeats[key] || 0) + 1;
    if (state.repeats[key] >= 3) {
      state.drawn = true;
      state.reason = 'threefold';
      result.drawn = true;
      result.reason = 'threefold';
    }
    return result;
  },

  /** True when the side to move has at least one legal action anywhere
   * (§12/§13.4: a player with no legal action at all). False for a
   * finished game (win or draw) and for a missing state. */
  hasLegalMoves(state) {
    if (!state || GAME.isOver(state)) return false;
    for (let i = 0; i < 64; i++) {
      const p = state.board[i];
      if (!p || p.color !== state.turn) continue;
      if (MOVES.pieceMoves(state.board, i, {
        moved: !!state.moved[i],
        swapUsed: !!state.swapUsed[state.turn],
      }).length > 0) return true;
    }
    return false;
  },

  /** Consume the current player's turn without a move — only during an
   * active Rex countdown, only for the besieged defender, and only when
   * they have no legal action at all (§13.4: "a defender with no legal
   * action passes, and the countdown continues"). The lost turn still
   * counts toward the 2 (§12), so two passes complete "Rex Captum".
   * Outside a countdown this throws: a stuck player outside Rex is a
   * stalemate draw, detected automatically after the previous move (§12)
   * — nobody chooses it. The board is unchanged, so no draw check runs
   * here (stalemate cannot occur during Rex, §12) and the 50-move clock
   * does not advance (a pass is not a move). Returns the same result
   * shape as applyMove. */
  pass(state) {
    if (!state || GAME.isOver(state)) throw new Error('game is over');
    if (!state.rex) throw new Error('pass is only allowed during a Rex countdown');
    const defender = state.rex.color;
    if (state.turn !== defender) throw new Error('only the besieged defender may pass');
    if (GAME.hasLegalMoves(state)) throw new Error('the defender still has legal moves');
    const result = { captured: [], promoted: null, rex: false, rexCaptum: false, winner: null, reason: null };
    /* The board is unchanged, so the siege can neither break nor tighten;
     * the lost turn advances the countdown (§12/§13.4). */
    state.rex = { color: defender, turns: state.rex.turns + 1 };
    if (state.rex.turns >= 2) {
      const attacker = defender === 'gold' ? 'purple' : 'gold';
      state.winner = attacker;
      state.reason = 'rex-captum';
      result.winner = attacker;
      result.reason = 'rex-captum';
      result.rexCaptum = true;
      state.rex = null;
    }
    state.turn = defender === 'gold' ? 'purple' : 'gold';
    return result;
  },

  /** §12 agreement: `color` forfeits and the opponent wins — either
   * player may forfeit at any time during a live game, whatever the
   * board looks like or whose turn it is. The game ends exactly like any
   * other win: `winner` is set, `reason` is 'forfeit', and every entry
   * point then throws. Returns the same result shape as applyMove. */
  forfeit(state, color) {
    if (!state || GAME.isOver(state)) throw new Error('game is over');
    if (color !== 'gold' && color !== 'purple') throw new Error('bad forfeiting color: ' + String(color));
    const winner = color === 'gold' ? 'purple' : 'gold';
    state.winner = winner;
    state.reason = 'forfeit';
    return { captured: [], promoted: null, rex: false, rexCaptum: false, winner: winner, drawn: false, reason: 'forfeit' };
  },

  /** §12 agreement: both players accept a draw — the game ends exactly
   * like any other draw: `drawn` is true, `reason` is 'agreement',
   * `winner` stays null. The offer itself is transient UI state (js/main.js);
   * this is the accepted outcome. Throws once the game is over. Returns
   * the same result shape as applyMove. */
  agreeDraw(state) {
    if (!state || GAME.isOver(state)) throw new Error('game is over');
    state.drawn = true;
    state.reason = 'agreement';
    return { captured: [], promoted: null, rex: false, rexCaptum: false, winner: null, drawn: true, reason: 'agreement' };
  },
};

const INITIAL_FEN = 'msdll3/gvll4/dll5/ll5L/l5LL/5LLD/4LLVG/3LLDSM';

Rules.COORD = COORD;
Rules.PIECES = PIECES;
Rules.BOARD = BOARD;
Rules.FEN = FEN;
Rules.BUFF = BUFF;
Rules.PROMO = PROMO;
Rules.SIEGE = SIEGE;
Rules.GAME = GAME;
Rules.MOVES = MOVES;
Rules.INITIAL_FEN = INITIAL_FEN;
Rules.initialBoard = () => FEN.parse(INITIAL_FEN);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Rules;
}
if (typeof window !== 'undefined') {
  window.Rules = Rules;
}