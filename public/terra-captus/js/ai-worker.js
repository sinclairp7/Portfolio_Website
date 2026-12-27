'use strict';

/* js/ai-worker.js — the AI's Web Worker script (TASKS.md: "Run the AI
 * in a Web Worker, falling back to the main thread if the worker cannot
 * start (as on file://)").
 *
 * This file is the worker's entry point: the page side (js/ai-host.js)
 * does `new Worker('js/ai-worker.js')`, and inside the worker the two
 * engine scripts are pulled in with the classic-worker mechanism
 * `importScripts` — relative to *this* file's URL (js/), so
 * 'rules.js' and 'ai.js' resolve to js/rules.js and js/ai.js, in that
 * order (ai.js's getRules() needs the Rules global to exist first;
 * `require` does not exist in a worker scope). Then every message the
 * host posts is answered through the pure protocol handler below.
 *
 * Protocol (host ⇄ worker), one request per message:
 *   request:  { id, state, opts }        — id ties answers to requests
 *   answer:   { id, ok: true, result }   — AI.search's result shape
 *             { id, ok: false, error }   — the engine refused (bad
 *             state, finished game, unknown level, ...): a string, so
 *             it survives the structured clone either way.
 *
 * The protocol handler is deliberately separate from the worker glue:
 * it is pure (request in, answer out, never throws), so it is testable
 * in Node — and the dual-load rule holds here as in every other file:
 * `require('./ai-worker.js')` exports the handler, a page <script> tag
 * exposes it on window and wires nothing (importScripts does not exist
 * on a page), and inside a Worker the glue below runs.
 *
 * On file:// pages the worker usually cannot start at all (Chrome and
 * Safari refuse `new Worker` from a file:// document with a
 * SecurityError) — that failure is the host's business (js/ai-host.js
 * catches it and searches on the main thread); this script only ever
 * runs when a worker did start. */

/* The rules/AI globals: in a worker they arrive via importScripts
 * (top-level `const` in an imported script lands in the shared global
 * lexical scope), on a page they are script-tag globals, under Node
 * they come from require. Cached after the first success, like
 * ai.js's getRules() — and uniquely named: the worker's scope also
 * holds ai.js's own top-level declarations, so a duplicate `cachedAI`
 * would be a SyntaxError at load. */
let workerAI = null;

function getAI() {
  if (workerAI) return workerAI;
  if (typeof AI !== 'undefined' && AI && typeof AI.search === 'function') {
    workerAI = AI;
    return workerAI;
  }
  if (typeof require === 'function') {
    const loaded = require('./ai.js');
    if (loaded && typeof loaded.search === 'function') {
      workerAI = loaded;
      return workerAI;
    }
  }
  throw new Error('ai.js must be loaded before the worker can search');
}

const AiWorker = {
  version: '0.0.1',

  /** The protocol handler — pure, and the only place the worker's
   * behaviour lives. Runs AI.search on the state the host sent (a
   * structured-clone copy: the worker never sees the page's live
   * objects, and the search itself clones per node anyway) and answers
   * { id, ok: true, result } — or { id, ok: false, error } when the
   * engine rejects the request. Never throws: whatever comes in, the
   * host gets an answer it can route or reject. */
  handle: function (request) {
    const id = request && request.id !== undefined ? request.id : null;
    try {
      const result = getAI().search(request && request.state, request && request.opts);
      return { id: id, ok: true, result: result };
    } catch (err) {
      return { id: id, ok: false, error: String((err && err.message) || err) };
    }
  },
};

/* The worker glue: only inside a real Worker context, where
 * importScripts exists and `self` is the worker global. A page <script>
 * tag load skips this entirely (importScripts is undefined there), and
 * under Node require the guard fails too — so the module stays inert
 * outside a worker, per the dual-load rule. */
if (typeof importScripts === 'function') {
  importScripts('rules.js', 'ai.js'); // rules first: ai.js's getRules() needs it
  self.onmessage = function (event) {
    self.postMessage(AiWorker.handle(event.data));
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AiWorker;
}
if (typeof window !== 'undefined') {
  window.AiWorker = AiWorker;
}
