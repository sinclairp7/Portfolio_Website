'use strict';

/* js/ai-host.js — the AI's transport bridge (TASKS.md: "Run the AI in
 * a Web Worker, falling back to the main thread if the worker cannot
 * start (as on file://)").
 *
 * One entry point, `requestSearch(state, opts)`, always returns a
 * Promise of AI.search's result shape, however the work is carried
 * out:
 *
 * - **Worker path** (the default wherever a Worker can start): the
 *   first request lazily spawns `new Worker('js/ai-worker.js')` and
 *   posts `{ id, state, opts }` — the state is structured-cloned into
 *   the worker, so a 2-second Hard search never blocks the page's
 *   click loop. The worker answers through js/ai-worker.js's protocol
 *   handler and the reply is routed back by request id.
 * - **Fallback path**: when no Worker global exists (Node, old
 *   browsers) or the worker cannot start — on file:// pages Chrome and
 *   Safari refuse `new Worker` with a SecurityError — the search runs
 *   right here via AI.search on the main thread. A worker that starts
 *   but then dies before answering (its script failed to load, or it
 *   crashed) is treated the same way: the in-flight request is re-run
 *   on the main thread and the worker is given up on for the session.
 *
 * The fallback is deliberately sticky (`_broken`): a transport that
 * cannot start will not start on the next move either, so the page
 * stops retrying and simply searches synchronously — the game stays
 * fully playable either way, which is the point of the task.
 *
 * Dual-load like every other file: a <script> tag after js/ai.js
 * exposes `AiHost` on window; `require('./ai-host.js')` exports it
 * under Node, where the Worker global is absent and every request
 * naturally takes the fallback path. */

/* Uniquely named per file: page scripts share one global lexical
 * scope, so a second `cachedAI` declaration (ai.js has one too) would
 * be a SyntaxError at load. */
let hostAI = null;

/** The AI engine: the browser global when ai-host.js is loaded after
 * ai.js, or the module under Node's require. Cached after first use. */
function getAI() {
  if (hostAI) return hostAI;
  if (typeof AI !== 'undefined' && AI && typeof AI.search === 'function') {
    hostAI = AI;
    return hostAI;
  }
  if (typeof require === 'function') {
    const loaded = require('./ai.js');
    if (loaded && typeof loaded.search === 'function') {
      hostAI = loaded;
      return hostAI;
    }
  }
  throw new Error('ai.js must be loaded before the AI host can search');
}

const AiHost = {
  version: '0.0.1',

  /** The worker script's URL, relative to the page (index.html sits at
   * the site root next to js/). Inside the worker, its own
   * importScripts('rules.js', 'ai.js') resolves relative to js/. */
  WORKER_URL: 'js/ai-worker.js',

  _worker: null, // the live Worker, or null until the first request starts one
  _broken: false, // the worker cannot start (or died) — main thread from now on
  _pending: Object.create(null), // request id → { resolve, reject, state, opts }
  _nextId: 1,

  /** True when a Web Worker can be used here: the Worker constructor
   * exists and no worker has failed yet. */
  workerAvailable: function () {
    return !AiHost._broken && typeof Worker === 'function';
  },

  /** Ask for a search of `state` for the side to move (`opts`: the
   * same shape AI.search takes — `level`, `timeMs`, `maxDepth`).
   * Always a Promise: the worker path posts and waits for the answer,
   * the fallback path searches here and resolves at once. Resolves
   * with AI.search's result ({ pass, move, promoteAs, score, depth,
   * nodes, ms, aborted }); rejects when the engine refuses the
   * request (finished game, bad state, unknown level) — the worker's
   * ok:false answers included, as errors carrying the worker's
   * message. */
  requestSearch: function (state, opts) {
    if (!AiHost._broken && typeof Worker === 'function') {
      try {
        return AiHost._viaWorker(state, opts);
      } catch (err) {
        /* The worker cannot start — on a file:// page this is the
         * SecurityError `new Worker` throws — or cannot deliver:
         * give up on it for good and search on the main thread. */
        AiHost._broken = true;
        return AiHost._viaMainThread(state, opts);
      }
    }
    return AiHost._viaMainThread(state, opts);
  },

  /** Start the worker (once) and post the request. Any transport
   * failure throws out of here for requestSearch to catch and fall
   * back; a request already in the worker is re-run on the main
   * thread if the worker dies first (_workerFailed). */
  _viaWorker: function (state, opts) {
    if (!AiHost._worker) {
      const worker = new Worker(AiHost.WORKER_URL);
      worker.onmessage = function (event) { AiHost._answer(event.data); };
      worker.onerror = function () { AiHost._workerFailed(); };
      AiHost._worker = worker;
    }
    const id = String(AiHost._nextId++);
    /* The deferred pair is built before posting, so a postMessage
     * failure can leave no pending residue and still throw out
     * synchronously (a Promise executor would swallow it). */
    let settleResolve;
    let settleReject;
    const settled = new Promise(function (res, rej) { settleResolve = res; settleReject = rej; });
    const entry = { resolve: settleResolve, reject: settleReject, state: state, opts: opts };
    AiHost._pending[id] = entry;
    try {
      AiHost._worker.postMessage({ id: id, state: state, opts: opts });
    } catch (err) {
      delete AiHost._pending[id];
      throw err;
    }
    return settled;
  },

  /** Route one worker answer: by id to the waiting request, or drop
   * it as stale/unknown. An ok:false answer rejects — the controller
   * treats a refused search as "no move this time" and play goes on. */
  _answer: function (data) {
    const id = data && data.id !== undefined ? String(data.id) : null;
    if (id === null) return;
    const entry = AiHost._pending[id];
    if (!entry) return; // a late or unknown answer — nothing waiting
    delete AiHost._pending[id];
    if (data && data.ok === true) {
      entry.resolve(data.result);
    } else {
      entry.reject(new Error('AI worker failed: ' + String((data && data.error) || 'unknown error')));
    }
  },

  /** The worker died before answering (its script failed to load, or
   * it crashed): give up on the worker for the session, terminate it,
   * and re-run everything in flight here — the fallback the task
   * asks for, mid-request included. */
  _workerFailed: function () {
    AiHost._broken = true;
    const worker = AiHost._worker;
    AiHost._worker = null;
    if (worker && typeof worker.terminate === 'function') {
      try { worker.terminate(); } catch (err) { /* nothing to do about it */ }
    }
    const pending = AiHost._pending;
    AiHost._pending = Object.create(null);
    const ids = Object.keys(pending);
    for (const id of ids) {
      const entry = pending[id];
      try {
        entry.resolve(getAI().search(entry.state, entry.opts));
      } catch (err) {
        entry.reject(err);
      }
    }
  },

  /** The main-thread fallback: AI.search runs here, synchronously,
   * and its result (or its rejection) is the Promise's. */
  _viaMainThread: function (state, opts) {
    return new Promise(function (resolve, reject) {
      try {
        resolve(getAI().search(state, opts));
      } catch (err) {
        reject(err);
      }
    });
  },

  /** Forget everything: terminate the worker (if any), clear the
   * in-flight table and the broken flag, reset the id counter. The
   * page never needs this; tests use it to isolate scenarios on a
   * shared instance. */
  reset: function () {
    const worker = AiHost._worker;
    AiHost._worker = null;
    AiHost._pending = Object.create(null);
    AiHost._broken = false;
    AiHost._nextId = 1;
    if (worker && typeof worker.terminate === 'function') {
      try { worker.terminate(); } catch (err) { /* nothing to do about it */ }
    }
  },
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AiHost;
}
if (typeof window !== 'undefined') {
  window.AiHost = AiHost;
}
