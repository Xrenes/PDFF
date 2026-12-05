// Holds the open document and its undo/redo history.
// Documents are immutable, so a history entry is just a reference to an older document.

export const HISTORY_LIMIT = 100;

/**
 * @param {{limit?: number, onChange?: (doc: object|null) => void}} [options]
 */
export function createStore({ limit = HISTORY_LIMIT, onChange = () => {} } = {}) {
  let doc = null;
  let saved = null;
  let undoStack = [];
  let redoStack = [];
  let editBase = null;

  function remember(entry) {
    undoStack = [...undoStack, entry].slice(-limit);
    redoStack = [];
  }

  function show(next) {
    doc = next;
    onChange(doc);
  }

  return {
    get doc() {
      return doc;
    },

    /** Starts over with a freshly opened document. */
    load(next, { saved: isSaved = true } = {}) {
      undoStack = [];
      redoStack = [];
      editBase = null;
      saved = isSaved ? next : null;
      show(next);
    },

    /**
     * Replaces the document. Use history:false for live updates (typing, AI streaming).
     * `base` records an older document as the undo step instead of the current one.
     */
    set(next, { history = true, base = null } = {}) {
      if (next === doc) return;
      const entry = base ?? doc;
      if (history && entry) remember(entry);
      show(next);
    },

    /** Remembers the document before a run of live edits, so they undo as one step. */
    beginEdit() {
      editBase ??= doc;
    },

    /** Ends a run of live edits; with commit they become one undo step. Returns the base. */
    endEdit({ commit = true } = {}) {
      const base = editBase;
      editBase = null;
      if (commit && base && base !== doc) remember(base);
      return base;
    },

    undo() {
      if (!undoStack.length) return false;
      editBase = null;
      redoStack = [...redoStack, doc];
      const previous = undoStack[undoStack.length - 1];
      undoStack = undoStack.slice(0, -1);
      show(previous);
      return true;
    },

    redo() {
      if (!redoStack.length) return false;
      editBase = null;
      undoStack = [...undoStack, doc];
      const next = redoStack[redoStack.length - 1];
      redoStack = redoStack.slice(0, -1);
      show(next);
      return true;
    },

    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,

    /** Marks a document (default: the current one) as the version on disk. */
    markSaved(which = doc) {
      saved = which;
    },

    isDirty: () => Boolean(doc) && doc !== saved,
  };
}
