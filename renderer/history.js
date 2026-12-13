// Undo/redo stack. Each entry is { label, undo(), redo(), dispose() }.
// Pixel edits hold an engine patch; layer-structure edits hold small snapshots.


export class History {
  static limit = 60; // Preferences › Performance › History states
  constructor(onChange) {
    this.entries = [];
    this.index = 0; // number of entries currently applied
    this.onChange = onChange;
  }

  push(entry) {
    for (const e of this.entries.splice(this.index)) e.dispose?.();
    this.entries.push(entry);
    while (this.entries.length > History.limit) this.entries.shift().dispose?.();
    this.index = this.entries.length;
    this.onChange();
  }

  get canUndo() { return this.index > 0; }
  get canRedo() { return this.index < this.entries.length; }

  undo() {
    if (!this.canUndo) return;
    this.entries[--this.index].undo();
    this.onChange();
  }

  redo() {
    if (!this.canRedo) return;
    this.entries[this.index++].redo();
    this.onChange();
  }

  // Jump so that `count` entries are applied.
  goTo(count) {
    while (this.index > count) this.entries[--this.index].undo();
    while (this.index < count) this.entries[this.index++].redo();
    this.onChange();
  }

  // Forget everything. When the engine heap was reset (new document), the old
  // patches no longer exist, so they must not be disposed.
  reset({ dispose = true } = {}) {
    if (dispose) for (const e of this.entries) e.dispose?.();
    this.entries = [];
    this.index = 0;
    this.onChange();
  }
}
