'use strict';

/* js/konami.js — the easter-egg listener (TASKS.md task 21: "a
 * standalone listener that opens the game in a fullscreen overlay").
 *
 * Standalone means exactly that: this file needs no other game script
 * to load or run. It can be dropped into any page with a single
 * <script src="js/konami.js"> tag (see konami-demo.html), and it
 * carries its own overlay stylesheet — the host page's css/styles.css
 * is never touched, so the egg travels with the file.
 *
 * The classic code is ↑ ↑ ↓ ↓ ← → ← → B A. `listen()` watches
 * document keydown events, tracks the longest matching prefix, and
 * the moment the code completes it calls the opener (default:
 * `openGameOverlay()`, which mounts the game — the §3 starting
 * position rendered through Rules + UI when both globals are on the
 * page, a plain placeholder otherwise — in a fullscreen overlay) and
 * resets the tracker, so the code can be typed again.
 *
 * Fullscreen is a best-effort enhancement, in the spirit of
 * js/ai-host.js: the overlay already covers the viewport via CSS
 * (position: fixed; inset: 0), so when `requestFullscreen()` is
 * missing (older browsers), refuses (file:// SecurityError) or
 * rejects, the egg still works — it just is not hardware-fullscreen.
 *
 * Pure core, DOM edge: SEQUENCE, normalizeKey and createTracker are
 * dependency-free and testable under plain Node; listen,
 * openGameOverlay and closeOverlay guard on `document` and no-op
 * (return null/false) where there is none, so `require` stays
 * DOM-free like every other file. Dual-load as usual: a <script>
 * tag exposes `window.Konami`; `require('./konami.js')` exports it. */

/* Uniquely named per file: page scripts share one global lexical
 * scope (the task-19 lesson), so every top-level name is prefixed. */
let konamiOverlay = null;
let konamiDoc = null;
let konamiStyleDone = false;

const KONAMI_STYLE_ID = 'tc-konami-style';

const KONAMI_CSS = `
.tc-konami-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  padding: 1rem;
  background: rgba(20, 16, 32, 0.88);
  color: #f5f2ea;
  overflow: auto;
}
.tc-konami-frame {
  flex: 1;
  width: 100%;
  max-width: 64rem;
  border: 4px solid #3dff8a;
  background: #0b0f1a;
}
.tc-konami-close {
  min-height: 44px;
  min-width: 44px;
  padding: 0.5rem 1rem;
  border: 2px solid #2a2438;
  border-radius: 8px;
  background: #f5f2ea;
  color: #2a2438;
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}`;

const konamiScript = typeof document !== 'undefined' && document.currentScript;

const Konami = {
  version: '0.0.2',

  /* index.html one folder above this script, wherever the game is hosted. */
  gameUrl: konamiScript && konamiScript.src
    ? new URL('../index.html', konamiScript.src).href : 'index.html',

  /* The code, in order. Arrow-key names as `KeyboardEvent.key`
   * spells them; the letters are matched case-insensitively by
   * normalizeKey. */
  SEQUENCE: Object.freeze([
    'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown',
    'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight',
    'b', 'a',
  ]),

  /** Canonical form of a key for matching: single characters fold to
   * lower case ('B' -> 'b'), anything longer passes through
   * ('ArrowUp'). Non-strings and empty strings are null — ignored,
   * they never advance or reset the tracker. */
  normalizeKey(key) {
    if (typeof key !== 'string' || key.length === 0) return null;
    return key.length === 1 ? key.toLowerCase() : key;
  },

  /** The pure heart of the listener: a prefix tracker. `feed(key)`
   * returns the length of the longest matching prefix after the key
   * ('ArrowUp' after the first ↑ is 1); a wrong key restarts the
   * match — unless the key itself starts the code (↑ after a wrong
   * key is prefix 1, not 0). A completed feed returns SEQUENCE.length
   * and resets, so the same tracker fires again on the next full
   * code. No DOM, no timers, no state outside the tracker. */
  createTracker() {
    const seq = Konami.SEQUENCE;
    let matched = 0;
    return {
      feed(key) {
        const norm = Konami.normalizeKey(key);
        if (norm === null) return matched; // unknown key: ignored
        if (norm === seq[matched]) {
          matched += 1;
          if (matched === seq.length) {
            matched = 0; // fired: the code can be typed again
            return seq.length;
          }
          return matched;
        }
        matched = norm === seq[0] ? 1 : 0; // restart, or forget
        return matched;
      },
      matched() {
        return matched;
      },
      reset() {
        matched = 0;
      },
    };
  },

  /** Attach the listener. opts (all optional):
   *  - document: the document to watch (default: the global one;
   *    missing/null -> no listener, return null);
   *  - onComplete: what runs when the code completes (default:
   *    openGameOverlay() — the game in a fullscreen overlay).
   * Returns the keydown handler so a page can detach it later
   * (doc.removeEventListener('keydown', handle)), or null when it
   * could not attach. Accepts event objects or bare key strings —
   * tests feed strings, browsers fire events. */
  listen(opts) {
    const doc = (opts && opts.document) ||
      (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.addEventListener !== 'function') return null;
    const onComplete = (opts && opts.onComplete) || Konami.openGameOverlay;
    const tracker = Konami.createTracker();
    function onKeyDown(ev) {
      const key = typeof ev === 'string' ? ev : (ev && ev.key);
      if (tracker.feed(key) === Konami.SEQUENCE.length) onComplete();
    }
    doc.addEventListener('keydown', onKeyDown);
    return onKeyDown;
  },

  /** Open the game in a fullscreen overlay (the default opener).
   *  opts (all optional):
   *  - document: where to build it (default: the global document);
   *    with no usable document this is a no-op returning null.
   *  - markup: pre-built HTML for the overlay body (a string);
   *    without it the §3 starting position is rendered through the
   *    Rules and UI globals when the page has them, and a plain
   *    placeholder otherwise — the file never *requires* the engine.
   * One overlay at a time: an open overlay is closed first. The
   * stylesheet is injected once per document (idempotent), a Close
   * button and an Escape key close it, and requestFullscreen() is
   * attempted but never required — the CSS overlay already covers
   * the viewport, so a refused or missing fullscreen API degrades
   * instead of breaking (the ai-host fallback philosophy). */
  openGameOverlay(opts) {
    const doc = (opts && opts.document) ||
      (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function' || !doc.body) {
      return null; // Node, or a page without a body yet
    }
    Konami.closeOverlay(); // idempotent: one overlay at a time
    konamiDoc = doc;

    const overlay = doc.createElement('div');
    overlay.className = 'tc-konami-overlay';
    overlay.innerHTML = Konami.overlayMarkup(opts);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tc-konami-close';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', Konami.closeOverlay);
    overlay.appendChild(closeBtn);

    Konami.injectStyle(doc);
    doc.body.appendChild(overlay);
    konamiOverlay = overlay;

    /* Escape closes the egg — registered on the document while the
     * overlay is open, removed by closeOverlay. */
    function onOverlayKey(ev) {
      const key = typeof ev === 'string' ? ev : (ev && ev.key);
      if (key === 'Escape') Konami.closeOverlay();
    }
    overlay._escapeHandler = onOverlayKey;
    doc.addEventListener('keydown', onOverlayKey);

    /* Best effort: hardware fullscreen on top of the CSS overlay. */
    if (typeof overlay.requestFullscreen === 'function') {
      try {
        const p = overlay.requestFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (err) { /* file:// SecurityError & friends: stay CSS-fullscreen */ }
    }
    return overlay;
  },

  /** Overlay body markup: the caller's `opts.markup` when given,
   * otherwise the playable game page in a frame. */
  overlayMarkup(opts) {
    if (opts && typeof opts.markup === 'string') return opts.markup;
    const src = (opts && opts.src) || Konami.gameUrl;
    return '<iframe class="tc-konami-frame" title="Terra Captus" src="' + src + '"></iframe>';
  },

  /** Inject the overlay stylesheet once per document. The egg owns
   * its CSS so konami.js stays standalone on any host page. */
  injectStyle(doc) {
    if (!doc || typeof doc.createElement !== 'function') return;
    if (typeof doc.getElementById === 'function' &&
        doc.getElementById(KONAMI_STYLE_ID)) {
      konamiStyleDone = true; // already there: nothing to do
      return;
    }
    const style = doc.createElement('style');
    style.id = KONAMI_STYLE_ID;
    style.textContent = KONAMI_CSS;
    const host = doc.head || doc.body;
    if (host && typeof host.appendChild === 'function') host.appendChild(style);
    konamiStyleDone = true;
  },

  /** Close the open overlay, if any: detach it from the document,
   * drop the Escape handler, and leave hardware fullscreen if the
   * browser entered it. Returns true when an overlay was closed,
   * false when nothing was open (never throws). */
  closeOverlay() {
    const overlay = konamiOverlay;
    const doc = konamiDoc;
    konamiOverlay = null;
    konamiDoc = null;
    if (!overlay) return false;

    if (typeof overlay.remove === 'function') {
      overlay.remove();
    } else if (overlay.parentNode && typeof overlay.parentNode.removeChild === 'function') {
      overlay.parentNode.removeChild(overlay);
    }
    if (doc && overlay._escapeHandler &&
        typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('keydown', overlay._escapeHandler);
    }
    /* Leaving hardware fullscreen is also best effort. */
    if (doc && doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      try { doc.exitFullscreen(); } catch (err) { /* nothing to do about it */ }
    }
    return true;
  },

  /** Test/teardown helper (ai-host style): close any open overlay
   * and forget the style flag, so scenarios on one required instance
   * stay isolated. */
  reset() {
    Konami.closeOverlay();
    konamiStyleDone = false;
  },
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Konami;
}
if (typeof window !== 'undefined') {
  window.Konami = Konami;
}