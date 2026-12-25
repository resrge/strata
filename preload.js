// Safe bridge between the renderer and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('strata', {
  loadEngine: (variant) => ipcRenderer.invoke('engine:load', variant), // 'mt' = shared-memory build
  openFile: (kind) => ipcRenderer.invoke('file:open', kind), // kind: 'any' | 'image'
  saveAs: (bytes, name, kind) => ipcRenderer.invoke('file:saveAs', bytes, name, kind), // kind: 'project' | 'png'
  brushesLoad: () => ipcRenderer.invoke('brushes:load'),
  brushesSave: (json) => ipcRenderer.invoke('brushes:save', json),
  saveFile: (path, bytes) => ipcRenderer.invoke('file:save', path, bytes),
  confirmUnsaved: (name) => ipcRenderer.invoke('doc:confirmUnsaved', name), // 0 save, 1 don't save, 2 cancel
  setDirty: (dirty, name) => ipcRenderer.send('doc:dirty', dirty, name),
  closeWindow: () => ipcRenderer.send('win:close'),
  closeAck: () => ipcRenderer.send('win:close-ack'),
  menuCommands: () => ipcRenderer.invoke('menu:commands'),
  setShortcuts: (overrides) => ipcRenderer.invoke('shortcuts:set', overrides),
  appInfo: () => ipcRenderer.invoke('app:info'),
  reportOpen: (url) => ipcRenderer.invoke('report:open', url),
  reportSave: (text) => ipcRenderer.invoke('report:save', text),
  saveMany: (files) => ipcRenderer.invoke('file:saveMany', files),
  // Strata Link (Send to Metrr Studio / Cutline)
  linkWrite: (id, manifest, bytes) => ipcRenderer.invoke('link:write', id, manifest, bytes),
  linkForget: (id) => ipcRenderer.invoke('link:forget', id),
  linkReveal: () => ipcRenderer.invoke('link:reveal'),
  // Home screen: recent files (only ones this app opened or saved)
  recentList: () => ipcRenderer.invoke('recent:list'),
  recentOpen: (path) => ipcRenderer.invoke('recent:open', path),
  recentThumb: (path, dataUrl) => ipcRenderer.invoke('recent:thumb', path, dataUrl),
  recentRemove: (path) => ipcRenderer.invoke('recent:remove', path), // no path = clear all
  // Crash recovery (autosaved unsaved documents)
  recoveryWrite: (id, meta, bytes) => ipcRenderer.invoke('recovery:write', id, meta, bytes),
  recoveryDelete: (id) => ipcRenderer.invoke('recovery:delete', id),
  recoveryClear: () => ipcRenderer.invoke('recovery:clear'),
  recoveryList: () => ipcRenderer.invoke('recovery:list'),
  recoveryRead: (base) => ipcRenderer.invoke('recovery:read', base),
  recoveryDiscard: (base) => ipcRenderer.invoke('recovery:discard', base),
  writeClipboardImage: (png) => ipcRenderer.invoke('clipboard:writeImage', png),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:readImage'),
  editNative: (role) => ipcRenderer.send('edit:native', role),
  setMenuChecks: (checks) => ipcRenderer.send('menu:checks', checks),
  setTitle: (t) => ipcRenderer.send('title', t),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, cmd) => fn(cmd)),
  // Batch processing: files and an output folder the user picks.
  pickBatchFiles: () => ipcRenderer.invoke('batch:pickFiles'),
  pickBatchFolder: () => ipcRenderer.invoke('batch:pickFolder'),
  readBatchFile: (file) => ipcRenderer.invoke('batch:read', file),
  writeBatchFile: (folder, name, bytes) => ipcRenderer.invoke('batch:write', folder, name, bytes),
  // Files opened from Explorer (double-click, "Open with", drag onto the icon).
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
  takeLaunchFile: () => ipcRenderer.invoke('app:launchFile'),
  // Updates (GitHub releases): state, manual check, install, and the result of the last update.
  updateState: () => ipcRenderer.invoke('update:state'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  updateResult: () => ipcRenderer.invoke('update:result'),
  onUpdateState: (fn) => ipcRenderer.on('update:state', (_e, st) => fn(st)),
});
