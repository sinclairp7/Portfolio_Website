'use strict';

/* js/main.js — Terra Captus entry point and board controller.
 *
 * Wires Rules, AI and UI together once the page is ready, and drives
 * the tap loop (TASKS.md "Board and controls"): tap one of your pieces
 * to select it, its legal destinations are highlighted (moves, captures
 * and the Sorcerer's special squares read differently — js/ui.js
 * HINT_CLASSES), and tapping a highlighted square performs the action.
 * Captured pieces drop into the capturing side's tray (§5/§8 victims
 * only — a promotion replacement is not a capture, §9).
 *
 * The Sorcerer flow (TASKS.md "Sorcerer flow"): selecting the Sorcerer
 * highlights its whole repertoire (§7.6) — every unoccupied square as a
 * teleport ('move'), each diagonal neighbour holding an allied
 * non-Matriarch piece as a grab source ('grab'), and each allied General
 * as a swap partner ('swap'). A plain tap on an empty square teleports;
 * a tap on the swap partner swaps at once; a tap on a grab source stages
 * the grab, and the flow then asks for the destination ('drop' highlights
 * the landing candidates) and the drop square. A square that is BOTH a
 * grab source and the swap partner (the start position's h2 General) is
 * ambiguous, so the tap opens a two-button chooser (Grab / Swap) instead
 * of guessing (§7.6a vs §7.6b).
 *
 * The promotion chooser (TASKS.md, §9): a Milite landing on its promotion
 * zone is held ('pending') and opens a chooser panel (#promo) offering
 * General, Vanguard or Druid; choosing applies the move with that piece
 * (GAME.applyMove's opts.promoteAs) and ends the turn chess-style.
 *
 * The game controls (TASKS.md "Status line, Rex and win banners, new
 * game, choice of first player, move history, single undo, forfeit and
 * draw offer", §1/§12): a status line (#status) reports whose turn it
 * is or an open draw offer; banners (#banner) headline a live Rex siege
 * (§10) and any finished game (§11/§12). Every applied move is recorded
 * in a plain-text move history (#history) and snapshotted for exactly
 * one undo step (undoState — "single undo": the last move, until the
 * next move). New game (#controls "New game") starts the §3 position
 * with the chosen first player (§1: either player may choose to move
 * first; Gold by default). Forfeit and the draw offer (§12 agreement,
 * "either player may offer a draw or forfeit at any time") end the game
 * through Rules.GAME.forfeit / Rules.GAME.agreeDraw: the offer is
 * transient controller state (drawOffer) until the opponent accepts or
 * declines.
 *
 * The AI opponent (TASKS.md "AI opponent"): #controls "AI plays
 * Gold/Purple" hands a side to the AI (js/ai.js searches; js/ai-host.js
 * carries the search in a Web Worker when one can start and on the
 * main thread when it cannot — as on file:// pages), "No AI" returns
 * to human hot-seat and "AI: Easy/Medium/Hard" picks the search budget
 * preset. When the AI's side is to move, maybeAiTurn() asks the host
 * for a move and applies the answer (promotion carries its §9 choice;
 * the §13.4 pass goes through GAME.pass); answers are guarded against
 * a game that moved on while the search was in flight (epoch +
 * game-over + turn checks), so a slow worker can never corrupt the
 * board. The status line marks the AI's side "(AI)".
 *
 * The interaction core (selected/selectedMoves/pending state,
 * tapOnSquare, choosePromotion, chooseSorcerer, hints, refresh, plus
 * the control APIs newGame/undo/forfeit/offerDraw/resolveDrawOffer)
 * never touches the DOM itself, so tests can drive it against a fake
 * DOM in a vm, while init() does the one-way browser wiring.
 */

const Main = {
  state: null, // the Rules.GAME state; created by init() in the browser
  firstPlayer: 'gold', // the chosen first player for the next new game (§1: either side may choose; Gold is the document's default)
  history: [], // human-readable lines of every applied move, in order (#history)
  undoState: null, // pre-move snapshot { state, gold, purple, historyLen } of the LAST move only — "single undo": one step, until the next move
  drawOffer: null, // { color } — a §12 draw offer awaiting the opponent's answer; transient, not engine state
  flipped: false, // true puts Purple at the bottom
  lastMove: null, // { from, to, grab, drop } of the latest move, for the square tint
  arrows: [], // player-drawn arrows [{ from, to }]: right-drag draws, a left click clears
  anim: null, // the move refresh() should animate next, consumed once
  dragged: false, // true while a drag-and-drop is being applied (no replay animation)
  notice: '', // one-off message under the board (e.g. the AI declining a draw)
  /* AI pacing in ms. Zero under tests; init() slows it to a human rhythm:
   * `before` lets the player's own move land, `min` is the shortest think. */
  pacing: { before: 0, min: 0 },

  /* The AI opponent (TASKS.md "AI opponent" — js/ai.js searches,
   * js/ai-host.js carries the search in a Web Worker when one can
   * start and on the main thread when it cannot, as on file://):
   * - aiSide: 'gold' | 'purple' | null — the side the AI plays; null
   *   is human hot-seat, the default.
   * - aiLevel: one of AI.LEVELS — the search budget preset for the AI
   *   ('medium' by default: the level tests/levels.test.js proves
   *   beats a random player).
   * - aiThinking: true while an AI search is in flight — a second
   *   trigger is ignored until the answer lands.
   * - aiEpoch: bumped whenever the game or the AI ownership changes
   *   (new game, side set/removed, undo); an answer from an older
   *   epoch is stale and dropped, so a slow worker can never apply a
   *   move to the wrong game.
   * - aiTurn: the in-flight request's Promise (null when idle) —
   *   the page ignores it; tests await it. */
  aiSide: null,
  aiLevel: 'medium',
  aiThinking: false,
  aiEpoch: 0,
  aiTurn: null,
  selected: null, // index of the selected square, or null
  selectedMoves: [], // the selected piece's full legal move list
  captured: { gold: [], purple: [] }, // pieces each side has taken (the opponent's dead pieces)
  views: {
    board: null, trayGold: null, trayPurple: null, promo: null,
    status: null, banner: null, history: null, controls: null,
  }, // DOM containers, browser only

  /* End-of-game reason labels for the status line and banners (§11/§12). */
  RESULT_LABELS: {
    'invasion': 'invasion',
    'rex-captum': 'Rex Captum',
    'forfeit': 'forfeit',
    'stalemate': 'stalemate',
    'move-50': 'the 50-move rule',
    'threefold': 'threefold repetition',
    'agreement': 'agreement',
  },

  /* Held actions awaiting a chooser or a further tap (all cleared
   * together whenever the selection changes or a move applies):
   * - pendingSorcerer: { grab, to } — a staged grab (§7.6a). `to` null
   *   means "source staged, awaiting destination"; a set `to` means
   *   "destination staged, awaiting the drop square".
   * - pendingPromotion: { move, color } — a promotion landing (§9) held
   *   until the chooser says G, V or D.
   * - pendingChoice: { square } — a square that is both a grab source
   *   and a swap partner; the tap opened the Grab/Swap chooser. */
  pendingSorcerer: null,
  pendingPromotion: null,
  pendingChoice: null,

  /** Set up the page: game state, board, trays, the promotion chooser
   * panel, the status line / banners / move history and the control
   * buttons, plus the tap wiring. Safe to call anywhere: does nothing
   * without a #board element. */
  init: function () {
    const el = document.getElementById('board');
    if (el && typeof UI !== 'undefined') {
      Main.views.board = el;
      Main.views.trayGold = document.getElementById('tray-gold');
      Main.views.trayPurple = document.getElementById('tray-purple');
      Main.views.promo = document.getElementById('promo');
      Main.views.status = document.getElementById('status');
      Main.views.banner = document.getElementById('banner');
      Main.views.history = document.getElementById('history');
      Main.views.controls = document.getElementById('controls');
      Main.views.hint = document.getElementById('hint');
      Main.pacing = { before: 350, min: 900 };
      wireBoard(el);
      const promo = Main.views.promo;
      if (promo) {
        /* Only a press that began on the chooser counts: on touch screens
         * the tap that opened it also fires a trailing click here. */
        let pressed = false;
        promo.addEventListener('pointerdown', function () { pressed = true; });
        promo.addEventListener('click', function (event) {
          if (!pressed) return;
          pressed = false;
          const holder = choiceHolder(event.target);
          if (!holder) { // a click beside the buttons cancels the choice
            Main.pendingChoice = null;
            Main.pendingPromotion = null;
            Main.refresh();
            return;
          }
          const id = holder.getAttribute('data-choice');
          if (Main.pendingChoice) Main.chooseSorcerer(id);
          else if (Main.pendingPromotion) Main.choosePromotion(id);
          Main.refresh();
        });
      }
      const controls = Main.views.controls;
      if (controls) {
        controls.addEventListener('click', function (event) {
          const holder = controlHolder(event.target);
          if (!holder) return;
          const control = holder.getAttribute('data-control');
          const player = holder.getAttribute('data-player');
          if (control === 'menu') { openSetup(true); return; }
          if (control === 'forfeit' && !confirmResign(holder)) return;
          Main.handleControl(control, player);
          Main.refresh();
        });
      }
      Main.newGame(); // the position shown behind the setup popup
      Main.refresh();
      wireSetup();
      openSetup(false);
    }
  },

  /** The full legal move list of the piece on `index` for the side to
   * move (§4) — for the Sorcerer that includes teleports, grabs and the
   * swap (§7.6); every other piece returns its plain moves. Promotion
   * landings are included (the chooser resolves them, §9). */
  movesAt: function (state, index) {
    if (!state || Rules.GAME.isOver(state)) return [];
    const piece = state.board[index];
    if (!piece || piece.color !== state.turn) return [];
    return Rules.GAME.legalMoves(state, index);
  },

  /** The highlight map for the current view: square name → 'selected'
   * | 'move' | 'capture' | 'grab' | 'drop' | 'swap'. Derived from the
   * selection and the staged state on every call, so it can never drift
   * from selectedMoves / pendingSorcerer. */
  hints: function () {
    const out = {};
    if (Main.selected === null || !Main.state) return out;
    out[Rules.COORD.nameOf(Main.selected)] = 'selected';

    /* A staged grab keeps its source marked and shows the destination
     * candidates once one is staged (§7.6a flow). */
    if (Main.pendingSorcerer) {
      const staged = Main.pendingSorcerer;
      out[Rules.COORD.nameOf(staged.grab)] = 'grab';
      if (staged.to !== null) {
        out[Rules.COORD.nameOf(staged.to)] = 'selected';
        for (const m of Main.selectedMoves) {
          if (m.grab === staged.grab && m.to === staged.to) {
            out[Rules.COORD.nameOf(m.drop)] = 'drop';
          }
        }
      } else {
        /* Awaiting the destination: only the squares that actually have
         * a drop for the staged source are offered (§7.6.2-§7.6.3), so
         * no highlighted destination is a dead end. */
        for (const m of Main.selectedMoves) {
          if (m.grab === staged.grab) out[Rules.COORD.nameOf(m.to)] = 'move';
        }
      }
      return out;
    }

    /* Otherwise: the Sorcerer's repertoire reads by action kind —
     * teleports are plain moves, grab sources and swap partners have
     * their own highlights (§7.6). */
    for (const m of Main.selectedMoves) {
      if (m.swap) out[Rules.COORD.nameOf(m.to)] = 'swap';
      else if (m.grab !== undefined) out[Rules.COORD.nameOf(m.grab)] = 'grab';
      else out[Rules.COORD.nameOf(m.to)] = m.capture ? 'capture' : 'move';
    }
    return out;
  },

  /** The button options for the chooser panel, or [] when no chooser is
   * open (refresh() mounts [] as "closed"). The promotion chooser offers
   * the §9 targets in the promoting side's colour; the Sorcerer chooser
   * offers the two actions a double-duty square could mean. */
  chooserOptions: function () {
    if (Main.pendingPromotion) {
      const color = Main.pendingPromotion.color;
      return Rules.PROMO.choices().map(function (type) {
        return { id: type, label: { G: 'General', V: 'Vanguard', D: 'Druid' }[type], glyph: type, color: color };
      });
    }
    if (Main.pendingChoice) {
      return [
        { id: 'grab', label: 'Grab' },
        { id: 'swap', label: 'Swap' },
      ];
    }
    return [];
  },

  /** Select the piece on `index` outright (used when a drag starts). */
  selectPiece: function (index) {
    const piece = Main.state && Main.state.board[index];
    if (!piece || piece.color !== Main.state.turn || Main.aiSide === piece.color) return false;
    Main.selected = index;
    Main.selectedMoves = Main.movesAt(Main.state, index);
    Main.clearPending();
    return true;
  },

  /** Start a game from the setup popup. Gold always moves first.
   * config: { mode: 'ai'|'two', side: 'gold'|'purple', level }. */
  startGame: function (config) {
    const vsAi = config.mode === 'ai';
    const side = config.side === 'purple' ? 'purple' : 'gold';
    if (vsAi && config.level) Main.setAiLevel(config.level);
    Main.aiSide = vsAi ? (side === 'gold' ? 'purple' : 'gold') : null;
    Main.flipped = vsAi && side === 'purple';
    Main.firstPlayer = 'gold';
    return Main.newGame('gold');
  },

  /** A besieged human defender with no legal action has nothing to
   * click, so the §13.4 pass happens for them. The AI passes itself. */
  autoPass: function () {
    const st = Main.state;
    if (!st || Rules.GAME.isOver(st) || !st.rex || st.turn !== st.rex.color) return false;
    if (Main.aiSide === st.turn || Rules.GAME.hasLegalMoves(st)) return false;
    const label = teamLabel(st.turn);
    Rules.GAME.pass(st);
    Main.history.push(label + ' passes (no legal action)');
    Main.notice = label + ' had no legal action and passed.';
    return true;
  },

  /** What a tap on `index` does (pure state transition, no DOM):
   * 'select' — one of your pieces was selected; 'move' — the selected
   * piece acted and the turn passed; 'clear' — the selection was
   * dropped; 'grab' — a grab source was staged (the destination is the
   * next tap); 'drop' — the grab's destination was staged (the drop
   * square is the next tap); 'pending' — a chooser is open (promotion
   * or the Sorcerer's grab/swap ambiguity); 'none' — ignored (finished
   * game, bad square, opponent's piece while it is not your turn, ...). */
  tapOnSquare: function (index) {
    if (!Main.state || Rules.GAME.isOver(Main.state)) return 'none';
    if (!Number.isInteger(index) || index < 0 || index > 63) return 'none';
    if (Main.aiSide === Main.state.turn) return 'none'; // the AI's pieces are not yours to move

    /* A staged Sorcerer grab (§7.6a) gets its next step first: source
     * staged → a destination with a drop stages the landing; destination
     * staged → a drop candidate executes, the destination itself steps
     * back. Anything else cancels the staging and falls through to the
     * normal flow. */
    if (Main.pendingSorcerer) {
      const staged = Main.pendingSorcerer;
      if (staged.to === null) {
        /* Only a destination that actually has a drop for the staged
         * source can be staged — the same set hints() highlights. */
        const isDestination = Main.selectedMoves.some(function (m) {
          return m.grab === staged.grab && m.to === index;
        });
        if (isDestination) {
          staged.to = index;
          return 'drop';
        }
        Main.pendingSorcerer = null;
      } else {
        const drop = Main.selectedMoves.find(function (m) {
          return m.grab === staged.grab && m.to === staged.to && m.drop === index;
        });
        if (drop) {
          Main.pendingSorcerer = null;
          return Main.applyAndTray(drop);
        }
        if (index === staged.to) {
          staged.to = null; // step back to "choose a destination"
          return 'grab';
        }
        Main.pendingSorcerer = null;
      }
    }

    /* A highlighted destination of the selected piece wins. */
    if (Main.selected !== null) {
      const piece = Main.state.board[Main.selected];

      /* The Sorcerer's occupied-square actions (§7.6): the swap partner
       * is an allied General anywhere; a grab source is an allied
       * non-Matriarch piece on a diagonal neighbour. A square that is
       * both is ambiguous — open the Grab/Swap chooser rather than
       * guess. */
      if (piece && piece.type === 'S') {
        const swapMove = Main.selectedMoves.find(function (m) { return m.swap && m.to === index; });
        const grabMove = Main.selectedMoves.find(function (m) { return m.grab === index; });
        if (swapMove && grabMove) {
          /* Ambiguous (§7.6a vs §7.6b): open the Grab/Swap chooser.
           * The held states are mutually exclusive — opening one voids
           * the others. */
          Main.pendingSorcerer = null;
          Main.pendingPromotion = null;
          Main.pendingChoice = { square: index };
          return 'pending';
        }
        if (swapMove) return Main.applyAndTray(swapMove);
        if (grabMove) {
          Main.pendingChoice = null;
          Main.pendingPromotion = null;
          Main.pendingSorcerer = { grab: index, to: null };
          return 'grab';
        }
        /* Otherwise fall through: teleports match by `to` below. */
      }

      const match = Main.selectedMoves.find(function (m) { return m.to === index; });
      if (match) {
        if (match.promotion) {
          /* §9: the landing is held until the chooser says G, V or D. */
          Main.pendingSorcerer = null;
          Main.pendingChoice = null;
          Main.pendingPromotion = { move: match, color: Main.state.turn };
          return 'pending';
        }
        return Main.applyAndTray(match);
      }
    }

    /* Tapping the selected square again deselects it. */
    if (Main.selected === index) {
      Main.selected = null;
      Main.selectedMoves = [];
      Main.clearPending();
      return 'clear';
    }

    /* One of your own pieces (the side to move, §4) is selected. */
    const piece = Main.state.board[index];
    if (piece && piece.color === Main.state.turn) {
      Main.selected = index;
      Main.selectedMoves = Main.movesAt(Main.state, index);
      Main.clearPending(); // a new selection voids any held action
      return 'select';
    }

    /* Anything else — an empty square, an enemy piece, a piece of the
     * other team — drops the selection. */
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    return 'clear';
  },

  /** Resolve the promotion chooser (§9): `type` must be one of
   * PROMO.choices(); the held move is applied with it as `promoteAs`
   * and the turn passes (promotion ends the turn, chess-style). Throws
   * when no promotion is held, on a finished game or on a bad target. */
  choosePromotion: function (type) {
    if (!Main.state || Rules.GAME.isOver(Main.state)) throw new Error('game is over');
    if (!Main.pendingPromotion) throw new Error('no promotion pending');
    if (!Rules.PROMO.isChoice(type)) throw new Error('bad promotion choice: ' + String(type));
    const held = Main.pendingPromotion;
    Main.pendingPromotion = null;
    return Main.applyAndTray(held.move, { promoteAs: type });
  },

  /** Resolve the Sorcerer's grab/swap chooser: 'grab' stages the lift
   * (the destination is the next tap, §7.6a), 'swap' performs the
   * once-per-game General trade (§7.6b). Throws when no ambiguity is
   * held, on a finished game or on a bad action. */
  chooseSorcerer: function (action) {
    if (!Main.state || Rules.GAME.isOver(Main.state)) throw new Error('game is over');
    if (!Main.pendingChoice) throw new Error('no Sorcerer choice pending');
    if (action !== 'grab' && action !== 'swap') throw new Error('bad Sorcerer choice: ' + String(action));
    const square = Main.pendingChoice.square;
    if (action === 'swap') {
      const move = Main.selectedMoves.find(function (m) { return m.swap && m.to === square; });
      if (!move) throw new Error('swap is no longer available');
      Main.pendingChoice = null;
      return Main.applyAndTray(move);
    }
    const source = Main.selectedMoves.find(function (m) { return m.grab === square; });
    if (!source) throw new Error('grab is no longer available');
    Main.pendingChoice = null;
    Main.pendingSorcerer = { grab: square, to: null };
    return 'grab';
  },

  /** Choose who moves first in the next new game (§1: "Either player
   * may choose to move first" — Gold by default). The choice applies to
   * the NEXT new game; the game in progress is untouched. Throws on a
   * bad team. */
  setFirstPlayer: function (player) {
    if (player !== 'gold' && player !== 'purple') throw new Error('first player must be gold or purple');
    Main.firstPlayer = player;
    return 'first';
  },

  /** Hand a side over to the AI (`player`: 'gold' | 'purple') or take
   * it back (`null` — human hot-seat). The selection and every held
   * action are dropped (the AI owns that side's decisions now), and
   * any in-flight AI answer is voided by the epoch bump — it may
   * still resolve, but it will be discarded as stale. When the AI's
   * side is to move right now, it answers immediately. */
  setAiSide: function (player) {
    if (player !== null && player !== 'gold' && player !== 'purple') {
      throw new Error('ai side must be gold, purple or null');
    }
    Main.aiEpoch += 1; // void any in-flight answer
    Main.aiSide = player;
    Main.aiThinking = false;
    Main.aiTurn = null;
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    Main.maybeAiTurn(); // the AI takes over the position if its side is to move
    return player === null ? 'ai-off' : 'ai';
  },

  /** Choose the AI's search budget preset (`level`: one of
   * AI.LEVELS — 'easy' | 'medium' | 'hard'). Applies to the AI's
   * next search; the game in progress is untouched. Throws on an
   * unknown level (hasOwnProperty-guarded, so inherited keys can
   * never resolve) or when ai.js is not loaded. */
  setAiLevel: function (level) {
    const known = typeof AI !== 'undefined' && AI &&
      Object.prototype.hasOwnProperty.call(AI.LEVELS, level);
    if (!known) throw new Error('unknown level: ' + String(level));
    Main.aiLevel = level;
    return 'level';
  },

  /** If the AI owns the side to move and no search is in flight, ask
   * the host for one (js/ai-host.js: Web Worker when it can start —
   * e.g. an http:// page — main thread when it cannot, as on
   * file://) and apply the answer when it lands: the move through
   * applyAndTray (promotion carries its §9 choice), the §13.4 pass
   * through GAME.pass. Returns true when a request was started.
   *
   * The answer is guarded three ways before anything is applied: the
   * epoch (a new game, an AI-ownership change or an undo since the
   * request voids it), game-over (a forfeit or agreed draw ended the
   * game meanwhile) and the turn (the position moved on). A stale or
   * refused answer leaves the game alone and play goes on — the AI
   * simply does not move this time. */
  maybeAiTurn: function () {
    if (!Main.state || Rules.GAME.isOver(Main.state)) return false;
    if (!Main.aiSide || Main.state.turn !== Main.aiSide) return false;
    if (Main.aiThinking) return false;
    if (typeof AiHost === 'undefined' || typeof AiHost.requestSearch !== 'function') return false;
    const epoch = Main.aiEpoch;
    const color = Main.aiSide;
    Main.aiThinking = true;
    const pacing = Main.pacing;
    const wait = function (ms) { return new Promise(function (done) { setTimeout(done, ms); }); };
    const search = function () {
      if (epoch !== Main.aiEpoch || Rules.GAME.isOver(Main.state)) return Promise.reject(new Error('stale'));
      const began = Date.now();
      return AiHost.requestSearch(Main.state, { level: Main.aiLevel }).then(function (result) {
        const left = pacing.min - (Date.now() - began);
        return left > 0 ? wait(left).then(function () { return result; }) : result;
      });
    };
    Main.aiTurn = (pacing.before > 0 ? wait(pacing.before).then(search) : search()).then(
      function (result) {
        if (epoch !== Main.aiEpoch) return 'stale'; // the game or the AI ownership moved on
        Main.aiThinking = false;
        if (Rules.GAME.isOver(Main.state)) return 'stale'; // forfeited or drawn meanwhile
        if (Main.state.turn !== color) return 'stale'; // the position moved on
        try {
          if (result.pass) {
            /* §13.4: the besieged defender with no legal action —
             * the only answer is the pass itself. */
            Main.history.push(teamLabel(color) + ' passes (no legal action)');
            Rules.GAME.pass(Main.state);
            Main.maybeAiTurn(); // the same side may be stuck again (rare)
          } else {
            Main.applyAndTray(result.move,
              result.promoteAs ? { promoteAs: result.promoteAs } : undefined);
          }
        } catch (err) {
          return 'ai-error'; // the engine refuses the move: the human keeps playing
        }
        Main.refresh();
        return 'ai';
      },
      function (err) {
        if (epoch !== Main.aiEpoch) return 'stale';
        Main.aiThinking = false;
        return 'ai-error'; // a refused search (bad state, finished game, worker error)
      }
    );
    return true;
  },

  /** Start a new game (§3 position): optionally with `firstPlayer`
   * ('gold' | 'purple', §1), else with the chosen default. Resets the
   * history, the undo snapshot, both trays, the selection, every held
   * action and any open draw offer — and voids any in-flight AI
   * answer (epoch bump), so a slow worker can never move in the new
   * game. When the AI is enabled and its side moves first, it opens
   * the game by itself. */
  newGame: function (firstPlayer) {
    if (firstPlayer !== undefined && firstPlayer !== 'gold' && firstPlayer !== 'purple') {
      throw new Error('first player must be gold or purple');
    }
    Main.aiEpoch += 1; // void any in-flight answer from the old game
    Main.aiThinking = false;
    Main.aiTurn = null;
    Main.state = Rules.GAME.create(firstPlayer === undefined ? Main.firstPlayer : firstPlayer);
    Main.history = [];
    Main.undoState = null;
    Main.captured = { gold: [], purple: [] };
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    Main.drawOffer = null;
    Main.lastMove = null;
    Main.arrows = [];
    Main.anim = null;
    Main.notice = '';
    Main.maybeAiTurn(); // AI-enabled and its side to move? the AI opens
    return 'new';
  },

  /** Take back the last move — the "single undo" of TASKS.md: exactly
   * one step. Restores the pre-move game state and captured trays,
   * forgets the move's history line, and disables undo until the next
   * move is applied. Selection, held actions and any open draw offer
   * are dropped. Throws when there is nothing to undo (fresh game, or
   * already undone). */
  undo: function () {
    if (!Main.state) throw new Error('no game in progress');
    if (!Main.undoState) throw new Error('nothing to undo');
    const saved = Main.undoState;
    Main.state = saved.state;
    Main.captured.gold = saved.gold;
    Main.captured.purple = saved.purple;
    Main.history.length = saved.historyLen; // the undone move leaves the history
    Main.undoState = null; // one step only, until the next move
    Main.lastMove = saved.lastMove || null;
    Main.arrows = [];
    Main.anim = null;
    Main.notice = '';
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    Main.drawOffer = null;
    /* Void any in-flight answer: the position it searched is gone —
     * a reply from before the undo must not land in the restored one. */
    Main.aiEpoch += 1;
    Main.aiThinking = false;
    Main.aiTurn = null;
    Main.maybeAiTurn(); // undone an AI move? the AI answers the position again
    return 'undo';
  },

  /** Forfeit (§12 agreement: "either player may offer a draw or forfeit
   * at any time"): the side to move concedes and the opponent wins
   * (Rules.GAME.forfeit, reason 'forfeit'). A forfeit is a decision,
   * not a move — it is not undoable. Throws once the game is over. */
  forfeit: function () {
    if (!Main.state) throw new Error('no game in progress');
    if (Rules.GAME.isOver(Main.state)) throw new Error('game is over');
    /* Against the AI the human resigns, whoever is to move; in a
     * two-player game the side to move concedes (§12). */
    const loser = Main.aiSide ? (Main.aiSide === 'gold' ? 'purple' : 'gold') : Main.state.turn;
    Rules.GAME.forfeit(Main.state, loser);
    Main.undoState = null;
    Main.drawOffer = null;
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    return 'forfeit';
  },

  /** Offer a draw (§12 agreement): the side to move offers; the offer
   * is transient controller state until the opponent answers through
   * resolveDrawOffer. Offering again replaces the offer. Throws once
   * the game is over. */
  offerDraw: function () {
    if (!Main.state) throw new Error('no game in progress');
    if (Rules.GAME.isOver(Main.state)) throw new Error('game is over');
    if (Main.aiSide) return Main.offerDrawToAi();
    Main.drawOffer = { color: Main.state.turn };
    return 'offered';
  },

  /** The AI answers a draw offer itself: it accepts only when it judges
   * that it stands clearly worse. */
  offerDrawToAi: function () {
    const worse = typeof AI !== 'undefined' && AI.evaluate(Main.state.board, Main.aiSide) < -150;
    if (!worse) {
      Main.notice = 'The AI declines your draw offer.';
      return 'declined';
    }
    Rules.GAME.agreeDraw(Main.state);
    Main.aiEpoch += 1;
    Main.aiThinking = false;
    Main.undoState = null;
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    return 'draw';
  },

  /** Answer an open draw offer: 'accept' ends the game as a draw
   * (Rules.GAME.agreeDraw, reason 'agreement' — like a win it is not
   * undoable); 'decline' withdraws the offer and play goes on. Throws
   * on a bad answer, no open offer or a finished game. */
  resolveDrawOffer: function (answer) {
    if (answer !== 'accept' && answer !== 'decline') throw new Error('bad draw answer: ' + String(answer));
    if (!Main.state) throw new Error('no game in progress');
    if (Rules.GAME.isOver(Main.state)) throw new Error('game is over');
    if (!Main.drawOffer) throw new Error('no draw offer pending');
    if (answer === 'decline') {
      Main.drawOffer = null;
      return 'declined';
    }
    Rules.GAME.agreeDraw(Main.state);
    Main.drawOffer = null;
    Main.undoState = null;
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    return 'draw';
  },

  /** Dispatch one control-button press (never throws — a press that does
   * not apply right now is simply ignored): 'first' chooses the first
   * player (data-player), 'new' starts a game (with data-player when
   * given, else the chosen default), 'undo' takes back the last move,
   * 'forfeit' concedes, 'offer' offers a draw, 'accept'/'decline'
   * answer an open offer, 'ai' hands a side to the AI (data-player),
   * 'ai-off' returns to human hot-seat and 'level' picks the AI's
   * search budget (data-player: 'easy' | 'medium' | 'hard'). Returns
   * what happened, or 'none'. */
  handleControl: function (control, player) {
    const live = Main.state && !Rules.GAME.isOver(Main.state);
    switch (control) {
      case 'first':
        return (player === 'gold' || player === 'purple') ? Main.setFirstPlayer(player) : 'none';
      case 'new':
        return Main.newGame(player === 'gold' || player === 'purple' ? player : undefined);
      case 'undo':
        return Main.undoState ? Main.undo() : 'none';
      case 'forfeit':
        return live ? Main.forfeit() : 'none';
      case 'offer':
        return live ? Main.offerDraw() : 'none';
      case 'accept':
        return Main.drawOffer ? Main.resolveDrawOffer('accept') : 'none';
      case 'decline':
        return Main.drawOffer ? Main.resolveDrawOffer('decline') : 'none';
      case 'ai':
        return (player === 'gold' || player === 'purple') ? Main.setAiSide(player) : 'none';
      case 'ai-off':
        return Main.aiSide ? Main.setAiSide(null) : 'none';
      case 'level':
        if (player !== 'easy' && player !== 'medium' && player !== 'hard') return 'none';
        try {
          return Main.setAiLevel(player); // 'none' when ai.js is not loaded
        } catch (err) {
          return 'none';
        }
      default:
        return 'none';
    }
  },

  /** The status line (#status): whose turn it is, an open draw offer,
   * or the finished-game result. The side the AI plays reads "(AI)" —
   * and while its search is in flight, "is thinking" (§ TASKS.md
   * "AI opponent": the search runs in a Web Worker when it can, so
   * the page stays responsive either way). Pure text derived from the
   * controller state, so tests can assert it without a DOM. */
  statusText: function () {
    if (!Main.state) return '';
    if (Rules.GAME.isOver(Main.state)) return 'Game over — ' + Main.resultBanner(Main.state);
    if (Main.drawOffer) {
      const offerer = teamLabel(Main.drawOffer.color);
      const other = teamLabel(Main.drawOffer.color === 'gold' ? 'purple' : 'gold');
      return offerer + ' offers a draw — ' + other + ' to accept or decline';
    }
    const label = teamLabel(Main.state.turn);
    if (Main.aiSide === Main.state.turn) {
      return Main.aiThinking ? label + ' (AI) is thinking…' : label + ' (AI) to move';
    }
    return label + ' to move';
  },

  /** The banner (#banner): a live Rex siege headlines (§10), a finished
   * game shows its result (§11/§12); anything else is ''. */
  bannerText: function () {
    if (!Main.state) return '';
    if (Rules.GAME.isOver(Main.state)) return Main.resultBanner(Main.state);
    if (Main.state.rex) {
      const defender = teamLabel(Main.state.rex.color);
      const left = Math.max(0, 2 - Main.state.rex.turns);
      return 'Rex! ' + defender + ' Matriarch is under siege — ' +
        left + ' defense turn' + (left === 1 ? '' : 's') + ' left to break it';
    }
    return '';
  },

  /** The finished-game banner line, shared by the status and the banner:
   * "<Team> wins by <reason>" or "<Team> wins — <Team> forfeited", or
   * "Draw by <reason>" (§11/§12). */
  resultBanner: function (state) {
    if (state.winner) {
      const winner = teamLabel(state.winner);
      const loser = teamLabel(state.winner === 'gold' ? 'purple' : 'gold');
      if (state.reason === 'forfeit') return winner + ' wins — ' + loser + ' forfeited';
      const by = Main.RESULT_LABELS[state.reason] || String(state.reason);
      return winner + ' wins by ' + by;
    }
    const label = Main.RESULT_LABELS[state.reason] || String(state.reason);
    return 'Draw by ' + label;
  },

  /** The human-readable history line for `move`, computed BEFORE the
   * move is applied (the board still shows the actors): the moving
   * team, the piece letter, origin and destination ('→' a move, 'x' a
   * landing capture), '++' when the landing sandwiches two enemy
   * Milites (§8), '=G'/=V/=D for a promotion (§9), the grabbed piece
   * in parentheses for a Sorcerer grab (§7.6a) and '↔' for the General
   * swap (§7.6b). */
  notationOf: function (move, opts) {
    if (!Main.state) throw new Error('no game in progress');
    const piece = Main.state.board[move.from];
    const team = teamLabel(Main.state.turn);
    let text;
    if (move.swap) {
      text = piece.type + ' ' + Rules.COORD.nameOf(move.from) + '\u2194' + Rules.COORD.nameOf(move.to);
    } else if (move.grab !== undefined) {
      const grabbed = Main.state.board[move.grab];
      text = piece.type + ' ' + Rules.COORD.nameOf(move.from) + '-' + Rules.COORD.nameOf(move.to) +
        ' (+' + grabbed.type + ' ' + Rules.COORD.nameOf(move.grab) +
        '-' + Rules.COORD.nameOf(move.drop) + ')';
    } else {
      /* 'x' marks a landing capture (the victim sits on `to`); a sandwich
       * landing is an EMPTY square (§8), so it keeps the arrow and gets
       * the '++' suffix for the two victims instead. */
      const sep = move.sandwich ? '-' : (move.capture ? 'x' : '-');
      text = piece.type + ' ' + Rules.COORD.nameOf(move.from) +
        sep + Rules.COORD.nameOf(move.to);
      if (move.sandwich) text += ' ++';
    }
    if (move.promotion) text += ' =' + (opts && opts.promoteAs ? opts.promoteAs : '?');
    return team + ' ' + text;
  },

  /** Apply a move on the game state: validate-and-execute through the
   * engine, record the history line, snapshot the pre-move state for
   * the single undo step, send any victims to the capturer's tray
   * (§5/§8), drop the selection and every held action, and report
   * 'move'. The snapshot is only committed when the engine accepts the
   * move, so a rejected move leaves nothing behind. */
  applyAndTray: function (move, opts) {
    const notation = Main.notationOf(move, opts); // pre-move board: actor, victims, grabbed piece
    const snapshot = {
      state: JSON.parse(JSON.stringify(Main.state)), // JSON-safe: board pieces, flags, rex, clock, repeats
      gold: Main.captured.gold.slice(),
      purple: Main.captured.purple.slice(),
      historyLen: Main.history.length,
      lastMove: Main.lastMove,
    };
    const byAi = Main.aiSide === Main.state.turn;
    const squares = move.sandwich ? move.captured : (move.capture ? [move.to] : []);
    const victims = squares.map(function (i) { return { index: i, piece: Main.state.board[i] }; });
    const result = Rules.GAME.applyMove(Main.state, move, opts);
    for (const victim of result.captured) {
      /* The victim goes to the capturer's tray: a captured purple
       * piece is Gold's trophy, and vice versa (§5/§8). */
      Main.captured[victim.color === 'gold' ? 'purple' : 'gold'].push(victim);
    }
    /* Only a human move is snapshotted: against the AI, undo then takes
     * back your move together with its reply. */
    if (!byAi) Main.undoState = snapshot;
    Main.history.push(notation);
    Main.lastMove = { from: move.from, to: move.to, grab: move.grab, drop: move.drop };
    Main.anim = Main.dragged ? null : { move: move, victims: victims, byAi: byAi };
    Main.notice = '';
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    Main.autoPass();
    Main.maybeAiTurn(); // the AI owns the next turn? it answers asynchronously
    return 'move';
  },

  /** Add an arrow from `from` to `to`, or remove it if it is already
   * drawn (drawing the same arrow twice erases it, as on chess sites). */
  toggleArrow: function (from, to) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return false;
    const at = Main.arrows.findIndex(function (a) { return a.from === from && a.to === to; });
    if (at >= 0) Main.arrows.splice(at, 1);
    else Main.arrows.push({ from: from, to: to });
    return true;
  },

  /** Void every held action (staged grab, promotion hold, chooser) —
   * called whenever the selection changes or a move applies. */
  clearPending: function () {
    Main.pendingSorcerer = null;
    Main.pendingPromotion = null;
    Main.pendingChoice = null;
  },

  /** The history as chess-style rows, [Gold's move, Purple's move] per
   * turn number. Gold always moves first. */
  historyRows: function () {
    const rows = [];
    for (const line of Main.history) {
      const gold = line.indexOf('Gold ') === 0;
      let text = line.slice(line.indexOf(' ') + 1);
      if (text.indexOf('passes') === 0) text = 'pass';
      if (gold || !rows.length || rows[rows.length - 1][1]) rows.push(['', '']);
      rows[rows.length - 1][gold ? 0 : 1] = text;
    }
    return rows;
  },

  /** The line under the board: a notice, or what the Sorcerer needs next. */
  hintText: function () {
    if (!Main.state || Rules.GAME.isOver(Main.state)) return '';
    if (Main.pendingSorcerer) {
      return Main.pendingSorcerer.to === null
        ? 'Grab: now pick where the Sorcerer lands.'
        : 'Now pick the square to drop the grabbed piece on.';
    }
    if (Main.selected !== null && Main.state.board[Main.selected].type === 'S') {
      return 'Sorcerer: teleport, grab a diagonal ally, or swap with your General.';
    }
    return Main.notice;
  },

  /** Re-render the board (with the current highlights), both trays, the
   * chooser panel (closed when nothing is held), the status line, the
   * banner and the move history. No-op until init() has found the
   * containers, so Node require and the scaffold's minimal sandbox stay
   * DOM-free. */
  refresh: function () {
    const v = Main.views;
    if (typeof UI === 'undefined') return;
    if (v.board && Main.state) {
      const last = Main.lastMove
        ? [Main.lastMove.from, Main.lastMove.to, Main.lastMove.grab, Main.lastMove.drop]
          .filter(function (i) { return i !== undefined; })
        : [];
      UI.mountBoard(v.board, Main.state.board, Main.hints(), { flipped: Main.flipped, last: last, arrows: Main.arrows });
      if (Main.anim) UI.animate(v.board, Main.anim, Main.flipped);
      Main.anim = null;
    }
    if (v.hint) v.hint.textContent = Main.hintText();
    if (v.trayGold) UI.mountTray(v.trayGold, Main.captured.gold);
    if (v.trayPurple) UI.mountTray(v.trayPurple, Main.captured.purple);
    if (v.promo) UI.mountChooser(v.promo, Main.chooserOptions());
    if (v.status) v.status.textContent = Main.statusText();
    if (v.banner) v.banner.textContent = Main.bannerText();
    if (v.history) {
      v.history.innerHTML = '<table><thead><tr><th scope="col">#</th><th scope="col">Gold</th>' +
        '<th scope="col">Purple</th></tr></thead><tbody>' +
        Main.historyRows().map(function (row, i) {
          return '<tr><th scope="row">' + (i + 1) + '.</th><td>' + row[0] + '</td><td>' + row[1] + '</td></tr>';
        }).join('') + '</tbody></table>';
      v.history.scrollTop = v.history.scrollHeight;
    }
    updateControls(v.controls);
  },
};

/* The click-target helpers, shared by the board, chooser and control
 * listeners: the nearest ancestor carrying the relevant data attribute,
 * or null. */
function squareHolder(target) {
  return target && typeof target.closest === 'function'
    ? target.closest('[data-square]') : null;
}
function choiceHolder(target) {
  return target && typeof target.closest === 'function'
    ? target.closest('[data-choice]') : null;
}
function controlHolder(target) {
  return target && typeof target.closest === 'function'
    ? target.closest('[data-control]') : null;
}

/* The board square under a screen point, or null when off the board. */
function squareAt(container, x, y) {
  const svg = container.querySelector('svg');
  if (!svg) return null;
  const box = svg.getBoundingClientRect();
  let col = Math.floor((x - box.left) / box.width * 8);
  let row = Math.floor((y - box.top) / box.height * 8);
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  if (Main.flipped) { col = 7 - col; row = 7 - row; }
  return (7 - row) * 8 + col;
}

/* Click-to-move and drag-and-drop through one set of pointer events. */
function wireBoard(el) {
  let press = null;

  function moveGhost(x, y) {
    press.ghost.style.transform = 'translate(' + (x - press.size / 2) + 'px,' + (y - press.size / 2) + 'px)';
  }
  function liftPiece() {
    const piece = Main.state.board[press.index];
    const size = el.querySelector('svg').getBoundingClientRect().width / 8 * 1.15;
    const ghost = document.createElement('div');
    ghost.className = 'tc-ghost';
    ghost.style.width = ghost.style.height = size + 'px';
    ghost.innerHTML = '<svg viewBox="0 0 100 100"><g fill="' + UI.PALETTE[piece.color] + '">' +
      UI.glyph(piece.type) + '</g></svg>';
    document.body.appendChild(ghost);
    press.ghost = ghost;
    press.size = size;
  }
  function hideSource() {
    const source = el.querySelector('g[data-square="' + Rules.COORD.nameOf(press.index) + '"]');
    if (source) source.classList.add('tc-lifted');
  }
  function release() {
    if (press && press.ghost) press.ghost.remove();
    press = null;
  }
  /* Right-drag draws an arrow between two squares. */
  let arrowStart = null;
  let arrowDrawn = false;

  /* Right-click: put a held piece back and drop the selection. */
  let swallowMenu = false;
  function cancel() {
    release();
    Main.selected = null;
    Main.selectedMoves = [];
    Main.clearPending();
    Main.refresh();
  }
  (el.parentNode || el).addEventListener('contextmenu', function (event) {
    event.preventDefault();
    if (press && press.touch) return; // a long press on a phone is not a right-click
    swallowMenu = false;
    if (arrowDrawn) { arrowDrawn = false; return; } // this right-click drew an arrow
    cancel();
  });
  /* The menu can open off the board if a drag ends there. */
  window.addEventListener('contextmenu', function (event) {
    if (!swallowMenu && !(press && !press.touch)) return;
    event.preventDefault();
    swallowMenu = false;
    if (press) cancel();
  });

  el.addEventListener('pointerdown', function (event) {
    swallowMenu = false;
    if (event.button === 2 && !press) { // right button: maybe the start of an arrow
      arrowStart = squareAt(el, event.clientX, event.clientY);
      arrowDrawn = false;
      return;
    }
    if (event.button !== 0 || !event.isPrimary || press) return;
    if (Main.arrows.length) { // a left click wipes the drawn arrows
      Main.arrows = [];
      Main.refresh();
    }
    const index = squareAt(el, event.clientX, event.clientY);
    if (index === null || !Main.state || Rules.GAME.isOver(Main.state)) return;
    if (Main.aiSide === Main.state.turn) return;
    event.preventDefault();
    const piece = Main.state.board[index];
    const own = !!piece && piece.color === Main.state.turn;
    const hint = Main.hints()[Rules.COORD.nameOf(index)];
    const target = !!hint && hint !== 'selected';
    press = {
      id: event.pointerId, index: index, x: event.clientX, y: event.clientY,
      own: own, target: target, again: Main.selected === index, ghost: null,
      touch: event.pointerType === 'touch',
    };
    if (own && !target && !press.again) {
      Main.selectPiece(index);
      Main.refresh();
    }
  });

  window.addEventListener('pointermove', function (event) {
    if (!press || event.pointerId !== press.id) return;
    if (!press.touch && (event.buttons & 2)) { // right button pressed while holding
      swallowMenu = true;
      cancel();
      return;
    }
    if (!press.own) return;
    if (!press.ghost) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) return;
      if (Main.selected !== press.index) {
        Main.selectPiece(press.index);
        Main.refresh();
      }
      liftPiece();
      hideSource();
    }
    moveGhost(event.clientX, event.clientY);
  });

  window.addEventListener('pointerup', function (event) {
    if (event.button === 2 && arrowStart !== null) {
      const start = arrowStart;
      const end = squareAt(el, event.clientX, event.clientY);
      arrowStart = null;
      if (end !== null && end !== start) {
        Main.toggleArrow(start, end);
        arrowDrawn = true;
        Main.refresh();
      }
      return;
    }
    if (!press || event.pointerId !== press.id) return;
    const done = press;
    const index = squareAt(el, event.clientX, event.clientY);
    release();
    if (done.ghost) {
      const hint = index === null ? null : Main.hints()[Rules.COORD.nameOf(index)];
      if (hint && hint !== 'selected') {
        Main.dragged = true;
        Main.tapOnSquare(index);
        Main.dragged = false;
      }
    } else if (index === done.index && (done.target || done.again || !done.own)) {
      Main.tapOnSquare(index);
    }
    Main.refresh();
  });

  window.addEventListener('pointercancel', function (event) {
    if (!press || event.pointerId !== press.id) return;
    release();
    Main.refresh();
  });
}

/* Grey out or hide the buttons that do not apply right now. */
function updateControls(controls) {
  if (!controls || typeof controls.querySelector !== 'function' || !Main.state) return;
  const over = Rules.GAME.isOver(Main.state);
  const button = function (name) { return controls.querySelector('[data-control="' + name + '"]'); };
  if (button('undo')) button('undo').disabled = !Main.undoState;
  if (button('forfeit')) button('forfeit').disabled = over;
  if (button('offer')) button('offer').disabled = over || !!Main.drawOffer;
  const answering = !!Main.drawOffer && !over;
  if (button('accept')) button('accept').hidden = !answering;
  if (button('decline')) button('decline').hidden = !answering;
}

/* Resign takes two clicks. */
function confirmResign(button) {
  if (button.getAttribute('data-armed')) {
    button.removeAttribute('data-armed');
    button.textContent = 'Resign';
    return true;
  }
  button.setAttribute('data-armed', '1');
  button.textContent = 'Confirm?';
  setTimeout(function () {
    button.removeAttribute('data-armed');
    button.textContent = 'Resign';
  }, 3000);
  return false;
}

/* The setup popup: opponent, side and difficulty. */
function openSetup(canCancel) {
  const setup = document.getElementById('setup');
  if (!setup) return;
  document.getElementById('setup-cancel').hidden = !canCancel;
  setup.hidden = false;
  document.getElementById('setup-start').focus();
}
function wireSetup() {
  const setup = document.getElementById('setup');
  if (!setup) return;
  const form = document.getElementById('setup-form');
  const value = function (name) { return form.querySelector('input[name="' + name + '"]:checked').value; };
  const sync = function () {
    const vsAi = value('mode') === 'ai';
    document.getElementById('setup-side').hidden = !vsAi;
    document.getElementById('setup-level').hidden = !vsAi;
    document.getElementById('setup-two').hidden = vsAi;
  };
  form.addEventListener('change', sync);
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    setup.hidden = true;
    Main.startGame({ mode: value('mode'), side: value('side'), level: value('level') });
    Main.refresh();
  });
  document.getElementById('setup-cancel').addEventListener('click', function () { setup.hidden = true; });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !document.getElementById('setup-cancel').hidden) setup.hidden = true;
  });
  sync();
}

/* 'gold' -> 'Gold' (screen-facing team label). */
function teamLabel(color) {
  return color === 'gold' ? 'Gold' : 'Purple';
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    Main.init();
  });
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = Main;
}
if (typeof window !== 'undefined') {
  window.Main = Main;
}