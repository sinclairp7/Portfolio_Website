'use strict';

/* js/ai.js — Terra Captus AI opponent.
 *
 * Loaded in the browser by <script src="js/ai.js"> (shared global `AI`)
 * and in Node via require(). Unlike js/ui.js this file is allowed to
 * depend on the rules engine: the search plays real engine moves, so it
 * reaches `Rules` through getRules() — the browser global (rules.js
 * loads first, per index.html) or `require('./rules.js')` under Node.
 *
 * The search (TASKS.md "AI opponent"):
 *
 * - **Minimax with alpha-beta pruning**, written negamax-style: a node's
 *   value is always from the side-to-move's perspective, and each child
 *   is searched through the flipped window (-beta, -alpha). Terminal
 *   scores carry a ply term so a faster win (or slower loss) is preferred
 *   (§11/§12 outcomes outrank any material score).
 * - **Iterative deepening**: depths 1, 2, 3, … up to `opts.maxDepth`.
 *   Only a *completed* iteration yields a move — a timeout mid-iteration
 *   discards its partial result and the best move of the last completed
 *   iteration stands. If not even depth 1 completes, the first-ordered
 *   legal move is returned, so the AI always answers with something the
 *   engine accepts.
 * - **Time limit** (`opts.timeMs`, default 1000 ms): the deadline is
 *   checked between root moves and every 1024 nodes inside the tree.
 * - **Difficulty levels** (`opts.level`: 'easy' | 'medium' | 'hard'):
 *   each level is a pair of search budgets (`AI.LEVELS`) — the same
 *   engine at different strength, Easy one greedy ply, Medium two to
 *   three plies, Hard as deep as the clock allows. Explicit `opts.
 *   timeMs` / `opts.maxDepth` still override the preset, so the
 *   fine-grained API stays available on top of a level.
 * - **Evaluation** (`AI.evaluate(board, color)`): material (§2 values —
 *   the Matriarch counts 0 because she can never be captured by landing,
 *   §5; her fate rides on the terms below), invasion pressure (§11.1:
 *   each Matriarch's Chebyshev distance to the enemy corner), siege
 *   pressure (§10: a besieged Matriarch is at most two turns from
 *   Rex Captum) and promotion proximity (§9: milites near the enemy
 *   promotion zone). The value is antisymmetric in `color` (reading the
 *   same board from the other chair flips the sign) and mirror-
 *   equivariant under the §1 180° rotation (mirroring the board and
 *   switching chairs reads the same game: evaluate(mirror, enemy) ===
 *   evaluate(board, color)) — every term is built from mirrored
 *   geometry, so no side has a built-in bias.
 *
 * Legality (the task's test claim): every move the AI considers comes
 * from `Rules.GAME.legalMoves` for the side to move and is applied on a
 * clone through `Rules.GAME.applyMove` — the same entry point the
 * controller uses — so the returned move is always one the engine
 * accepts. Promotion landings are mandatory (§9) and the only choice is
 * the piece: the search tries all three targets (G/C/D) and keeps the
 * best, reporting it as `promoteAs`. The §13.4 pass path (the besieged
 * defender with no legal action at all) has no decision content and is
 * reported as `{ pass: true, move: null }` rather than invented away.
 *
 * Moves are ordered before search — landing captures first (by victim
 * value), then promotion landings, sandwiches, grabs, and the once-per-
 * game General swap last (§7.6b spends a resource, so it is preferred
 * late) — which is what makes alpha-beta pruning pay off in a game with
 * a branching factor near 200.
 */

let cachedRules = null;

/** The rules engine: the browser global when ai.js is loaded as a
 * script tag after rules.js, or the module under Node's require.
 * Cached after the first success. Throws when neither is available. */
function getRules() {
  if (cachedRules) return cachedRules;
  if (typeof Rules !== 'undefined' && Rules && Rules.GAME) {
    cachedRules = Rules;
    return cachedRules;
  }
  if (typeof require === 'function') {
    const loaded = require('./rules.js');
    if (loaded && loaded.GAME) {
      cachedRules = loaded;
      return cachedRules;
    }
  }
  throw new Error('rules.js must be loaded before the AI can search');
}

/** Chebyshev distance between two square indices (king-style). */
function chebyshev(a, b) {
  return Math.max(
    Math.abs((a % 8) - (b % 8)),
    Math.abs(Math.floor(a / 8) - Math.floor(b / 8))
  );
}

/** A search-local copy of the game state: the board array is shallow
 * (piece objects are never mutated — applyMove swaps references and
 * promotion builds fresh pieces), the flags are copied, and `repeats`
 * starts empty so threefold repetition is never declared inside the
 * depth-limited horizon (§12 stays the controller's business). */
function cloneState(state) {
  return {
    board: state.board.slice(),
    turn: state.turn,
    moved: Object.assign({}, state.moved || {}),
    swapUsed: {
      gold: !!(state.swapUsed && state.swapUsed.gold),
      purple: !!(state.swapUsed && state.swapUsed.purple),
    },
    rex: state.rex ? { color: state.rex.color, turns: state.rex.turns } : null,
    winner: state.winner,
    drawn: state.drawn,
    reason: state.reason,
    clock: state.clock,
    repeats: {},
  };
}

/** Every legal action of the side to move (§4), flat — the same list
 * the controller and the fuzz harness build. Only called on live
 * states (legalMoves throws once the game is over). */
function collectMoves(state) {
  const GAME = getRules().GAME;
  const out = [];
  for (let i = 0; i < 64; i++) {
    const p = state.board[i];
    if (!p || p.color !== state.turn) continue;
    for (const m of GAME.legalMoves(state, i)) out.push(m);
  }
  return out;
}

/** Ordering key: landing captures by victim value (§5), sandwich victims
 * summed (§8), promotion landings high (§9 — the piece gained is worth
 * 300+), grabs middling (§7.6a relocates an allied piece), and the
 * once-per-game swap last (§7.6b). */
function orderKey(state, move) {
  let k = 0;
  const VALUES = AI.VALUES;
  if (move.sandwich && Array.isArray(move.captured)) {
    for (const victim of move.captured) {
      const p = state.board[victim];
      if (p) k += VALUES[p.type];
    }
  } else if (move.capture) {
    const p = state.board[move.to];
    if (p) k += VALUES[p.type];
  }
  if (move.promotion) k += 300;
  if (move.grab !== undefined) k += 60;
  if (move.swap) k -= 500;
  return k;
}

function orderMoves(state, moves) {
  return moves.slice().sort((a, b) => orderKey(state, b) - orderKey(state, a));
}

/** Terminal value from `mover`'s perspective: a win outranks everything
 * and prefers the faster one (ply-adjusted); every §12 draw scores 0. */
function terminalScore(state, mover, ply) {
  if (state.winner) {
    return state.winner === mover ? AI.WIN_SCORE - ply : ply - AI.WIN_SCORE;
  }
  return 0;
}

const NEG_INF = -Infinity;

/** Negamax with alpha-beta. `state` is a live (unshared) node the caller
 * owns; every child is searched on a fresh clone. Returns the value of
 * the position from the side-to-move's perspective. On timeout the
 * returned value is garbage — the root discards the whole partial
 * iteration, which is why intermediate nodes may safely unwind with
 * whatever they hold. */
function negamax(state, depth, alpha, beta, ctx, ply) {
  const rules = getRules();
  const GAME = rules.GAME;
  const color = state.turn;

  if (ctx.aborted) return 0;

  ctx.nodes += 1;
  if ((ctx.nodes % AI.CHECK_INTERVAL) === 0 && Date.now() >= ctx.deadline) {
    ctx.aborted = true;
    return 0;
  }

  if (depth === 0) return AI.evaluate(state.board, color);

  const moves = collectMoves(state);
  if (moves.length === 0) {
    /* §13.4: the besieged defender with no legal action passes, and the
     * lost turn still counts toward the two. */
    if (state.rex && state.turn === state.rex.color) {
      const child = cloneState(state);
      GAME.pass(child);
      if (GAME.isOver(child)) return terminalScore(child, color, ply + 1);
      return negamax(child, depth - 1, alpha, beta, ctx, ply + 1);
    }
    /* The rules-silent gap (QUESTIONS.md #27): a stuck *attacker*
     * mid-countdown. Watch, don't invent — score the dead position
     * neutrally and move on. */
    return 0;
  }

  const ordered = orderMoves(state, moves);
  let best = NEG_INF;
  for (const move of ordered) {
    if (ctx.aborted) break;

    if (move.promotion) {
      /* §9: the landing is mandatory; the only choice is the piece.
       * Try every target on its own clone and keep the best — the
       * move's value is the max over its three children. */
      let value = NEG_INF;
      for (const target of rules.PROMO.choices()) {
        const child = cloneState(state);
        GAME.applyMove(child, move, { promoteAs: target });
        const s = GAME.isOver(child)
          ? terminalScore(child, color, ply + 1)
          : -negamax(child, depth - 1, -beta, -alpha, ctx, ply + 1);
        if (s > value) value = s;
        if (value > alpha) alpha = value;
        if (alpha >= beta || ctx.aborted) break;
      }
      if (ctx.aborted) break;
      if (value > best) best = value;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    } else {
      const child = cloneState(state);
      GAME.applyMove(child, move);
      const value = GAME.isOver(child)
        ? terminalScore(child, color, ply + 1)
        : -negamax(child, depth - 1, -beta, -alpha, ctx, ply + 1);
      if (ctx.aborted) break;
      if (value > best) best = value;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break; // beta cutoff
    }
  }
  return best === NEG_INF ? 0 : best;
}

const AI = {
  version: '0.0.3',

  DEFAULT_TIME_MS: 1000,
  DEFAULT_MAX_DEPTH: 6,
  WIN_SCORE: 100000, // far above any material+positional total; ply keeps fast wins first
  CHECK_INTERVAL: 1024, // nodes between deadline checks

  /* Difficulty presets (TASKS.md "AI opponent"). A level is a pair of
   * search budgets — the same engine at different strength:
   *   Easy   — one ply of greedy search: captures what it can see,
   *            nothing more (instant, beatable).
   *   Medium — two to three plies, a third of a second per move: sees
   *            sieges and promotions coming, shuffles less.
   *   Hard   — as deep as two seconds allow.
   * The budgets are the only knob — no randomness, no evaluation
   * fudging (QUESTIONS.md #41) — and they are ordered easy < medium <
   * hard in both time and depth. Measured on the start position
   * (branching ≈ 200): depth 1 ≈ 13 ms, depth 2 ≈ 350 ms, depth 3 ≈
   * 5.5 s, so Medium's clock usually binds before its depth cap. */
  LEVELS: {
    easy: { timeMs: 50, maxDepth: 1 },
    medium: { timeMs: 300, maxDepth: 3 },
    hard: { timeMs: 2000, maxDepth: 12 },
  },

  /* Material values (§2). The Matriarch is 0: she can never be captured
   * by landing (§5), so a material number for her is meaningless — her
   * fate rides on the invasion and siege terms below. */
  VALUES: { M: 0, L: 100, D: 300, C: 320, G: 340, S: 420 },

  /* Positional weights: INV_W per step of a Matriarch toward the enemy
   * corner (§11.1, max 7 steps), SIEGE_W while a Matriarch is besieged
   * (§10 — at most two turns from Rex Captum), PROMO_W per step of a
   * Milite toward its promotion zone (§9, max 6 steps). */
  INV_W: 40,
  SIEGE_W: 2000,
  PROMO_W: 25,

  /** Evaluate `board` from `color`'s perspective — positive is good for
   * `color`. Pure: board in, number out, no state machinery. Terms:
   * material (§2, Matriarch exempt per §5), invasion pressure (§11.1),
   * siege pressure (§10) and promotion proximity (§9). An empty board
   * scores 0. Two structural invariants hold exactly: the value is
   * antisymmetric in `color` — evaluate(board, enemy) ===
   * -evaluate(board, color) — and mirror-equivariant under the §1 180°
   * rotation, which is an isomorphism of the game: evaluate(mirror-
   * Board(board), enemy) === evaluate(board, color). */
  evaluate(board, color) {
    if (!Array.isArray(board) || board.length !== 64) {
      throw new Error('board must be an array of 64 squares');
    }
    if (color !== 'gold' && color !== 'purple') {
      throw new Error('color must be gold or purple');
    }
    const enemy = color === 'gold' ? 'purple' : 'gold';
    const rules = getRules();

    let score = 0;
    let goldM = -1;
    let purpleM = -1;
    for (let i = 0; i < 64; i++) {
      const p = board[i];
      if (!p) continue;
      if (p.type === 'M') {
        if (p.color === 'gold') goldM = i;
        else purpleM = i;
      } else if (p.color === color) {
        score += AI.VALUES[p.type];
      } else {
        score -= AI.VALUES[p.type];
      }
    }

    /* Every positional term below is relative to `color`: the sign
     * variable flips the whole board's reading for the other side
     * (evaluate(board, enemy) === -evaluate(board, color)), and each
     * term's geometry is mirror-symmetric, so mirroring the board and
     * switching chairs reads the same game (§1 isomorphism). */
    const sign = color === 'gold' ? 1 : -1;

    /* §11.1 invasion pressure: Chebyshev distance to the enemy corner
     * (a8 = 56 for Gold, h1 = 7 for Purple), max 7 steps. A missing
     * Matriarch contributes nothing. */
    if (goldM >= 0) score += sign * AI.INV_W * (7 - chebyshev(goldM, 56));
    if (purpleM >= 0) score -= sign * AI.INV_W * (7 - chebyshev(purpleM, 7));

    /* §10 siege pressure: a besieged Matriarch is at most two turns
     * from Rex Captum — near-game-over weight in either direction. */
    if (rules.SIEGE.isSieged(board, enemy)) score += AI.SIEGE_W;
    if (rules.SIEGE.isSieged(board, color)) score -= AI.SIEGE_W;

    /* §9 promotion proximity: each Milite is worth up to PROMO_W per
     * step of Chebyshev distance toward its own promotion zone (Gold:
     * a8/b8/a7/b7 — files 0–1, ranks 6–7; Purple the mirror, files 6–7,
     * ranks 0–1). Max distance 6, so the term is in [0, 150]. */
    for (let i = 0; i < 64; i++) {
      const p = board[i];
      if (!p || p.type !== 'L') continue;
      const file = i % 8;
      const rank = Math.floor(i / 8);
      let d;
      if (p.color === 'gold') {
        d = Math.max(file > 1 ? file - 1 : 0, rank < 6 ? 6 - rank : 0);
        score += sign * AI.PROMO_W * (6 - d);
      } else {
        d = Math.max(file < 6 ? 6 - file : 0, rank > 1 ? rank - 1 : 0);
        score -= sign * AI.PROMO_W * (6 - d);
      }
    }

    return score;
  },

  /** Search the position for the side to move and return its best
   * action. `opts` (all optional): `level` — one of the `AI.LEVELS`
   * names ('easy' | 'medium' | 'hard'), a preset pair of search
   * budgets; `timeMs` — the deadline budget (default 1000, or the
   * level's); `maxDepth` — the iterative-deepening cap (default 6, or
   * the level's). Explicit budgets override the level. Throws on a
   * missing state, a finished game (§11/§12 accept no moves), an
   * unknown level or bad options.
   *
   * Returns `{ pass, move, promoteAs, score, depth, nodes, ms,
   * aborted }`:
   * - `move` — one entry of `Rules.GAME.legalMoves(state, …)` for the
   *   side to move, always; `null` only on the §13.4 pass path, where
   *   `pass` is true and the besieged defender's only action is to pass
   *   (no decision content — the board cannot change);
   * - `promoteAs` — the §9 target ('G'|'C'|'D') when `move` is a
   *   promotion landing, else null;
   * - `score` — the value of the best line from the side-to-move's
   *   perspective (null on the pass path or when not even depth 1
   *   completed);
   * - `depth` — the last completed iterative-deepening depth (0 =
   *   fallback);
   * - `nodes` / `ms` — work done and wall time;
   * - `aborted` — true when the time limit cut an iteration short (the
   *   move still comes from the last completed iteration, or the
   *   fallback). */
  search(state, opts) {
    const rules = getRules();
    const GAME = rules.GAME;
    if (!state || typeof state !== 'object') throw new Error('state required');
    if (GAME.isOver(state)) throw new Error('game is over');
    if (!Array.isArray(state.board) || state.board.length !== 64) {
      throw new Error('state must carry a 64-square board');
    }

    /* `opts.level` selects one of the AI.LEVELS presets; an explicit
     * timeMs/maxDepth still wins over the preset. hasOwnProperty keeps
     * inherited keys ('toString', …) out of the table. */
    const level = opts && opts.level;
    const preset = level === undefined ? null
      : (Object.prototype.hasOwnProperty.call(AI.LEVELS, level) ? AI.LEVELS[level] : null);
    if (level !== undefined && preset === null) {
      throw new Error('unknown level: ' + String(level));
    }

    const timeMs = opts && opts.timeMs !== undefined ? opts.timeMs
      : (preset ? preset.timeMs : AI.DEFAULT_TIME_MS);
    const maxDepth = opts && opts.maxDepth !== undefined ? opts.maxDepth
      : (preset ? preset.maxDepth : AI.DEFAULT_MAX_DEPTH);
    if (!Number.isFinite(timeMs) || timeMs <= 0) throw new Error('timeMs must be a positive number');
    if (!Number.isInteger(maxDepth) || maxDepth < 1) throw new Error('maxDepth must be a positive integer');

    const start = Date.now();
    const deadline = start + timeMs;
    const color = state.turn;

    const moves = collectMoves(state);
    if (moves.length === 0) {
      /* §13.4: the besieged defender with no legal action passes. */
      if (state.rex && state.turn === state.rex.color) {
        return { pass: true, move: null, promoteAs: null, score: null, depth: 0, nodes: 0, ms: Date.now() - start, aborted: false };
      }
      /* Outside a countdown this cannot happen on a consistent state —
       * applyMove declares the stalemate draw (§12) the moment it
       * occurs — so a hand-built stuck state is rejected, not played. */
      throw new Error('no legal moves');
    }

    const ordered = orderMoves(state, moves);
    let bestMove = null;
    let bestChoice = null;
    let bestScore = null;
    let bestDepth = 0;
    let totalNodes = 0;
    let aborted = false;

    for (let depth = 1; depth <= maxDepth; depth++) {
      const ctx = { deadline, nodes: 0, aborted: false };
      let alpha = NEG_INF;
      let iterMove = null;
      let iterChoice = null;
      let iterScore = null;

      for (const move of ordered) {
        if (Date.now() >= ctx.deadline) {
          ctx.aborted = true;
          break;
        }

        if (move.promotion) {
          /* §9: mandatory landing, the piece is the choice — try all
           * three targets and keep the best for the mover. */
          let value = NEG_INF;
          let choice = null;
          for (const target of rules.PROMO.choices()) {
            const child = cloneState(state);
            GAME.applyMove(child, move, { promoteAs: target });
            const s = GAME.isOver(child)
              ? terminalScore(child, color, 1)
              : -negamax(child, depth - 1, NEG_INF, -alpha, ctx, 1);
            if (s > value) {
              value = s;
              choice = target;
            }
            if (value > alpha) alpha = value;
            if (ctx.aborted) break;
          }
          if (ctx.aborted) break;
          if (iterScore === null || value > iterScore) {
            iterScore = value;
            iterMove = move;
            iterChoice = choice;
          }
        } else {
          const child = cloneState(state);
          GAME.applyMove(child, move);
          const value = GAME.isOver(child)
            ? terminalScore(child, color, 1)
            : -negamax(child, depth - 1, NEG_INF, -alpha, ctx, 1);
          if (ctx.aborted) break;
          if (iterScore === null || value > iterScore) {
            iterScore = value;
            iterMove = move;
            iterChoice = null;
          }
        }
      }

      totalNodes += ctx.nodes;
      if (!ctx.aborted) {
        bestMove = iterMove;
        bestChoice = iterChoice;
        bestScore = iterScore;
        bestDepth = depth;
        /* A proven win needs no deeper look: the ply term already
         * prefers the fastest one, and deeper iterations only risk
         * the clock. */
        if (bestScore >= AI.WIN_SCORE - maxDepth) break;
      } else {
        aborted = true;
        break;
      }
    }

    if (bestMove === null) {
      /* Not even depth 1 completed (a tiny budget on a huge branching
       * factor): answer with the first-ordered legal move rather than
       * nothing — the engine will accept it. */
      bestMove = ordered[0];
      bestChoice = bestMove.promotion ? rules.PROMO.choices()[0] : null;
      bestScore = null;
      bestDepth = 0;
    }

    return {
      pass: false,
      move: bestMove,
      promoteAs: bestChoice,
      score: bestScore,
      depth: bestDepth,
      nodes: totalNodes,
      ms: Date.now() - start,
      aborted: aborted,
    };
  },
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AI;
}
if (typeof window !== 'undefined') {
  window.AI = AI;
}