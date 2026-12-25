// Strata — Electron main process: window, menus and file access.
const { app, BrowserWindow, Menu, dialog, ipcMain, clipboard, ClipboardItem, protocol, net, shell } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { pathToFileURL } = require('url');

// The UI is served from strata://app/ rather than file:// so it can be cross-origin
// isolated (COOP + COEP). That unlocks SharedArrayBuffer, which the multi-threaded
// engine needs. Must be registered before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: 'strata', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
const RENDERER_DIR = path.join(__dirname, 'renderer');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self'";

function serveRenderer() {
  protocol.handle('strata', async (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(RENDERER_DIR, rel);
    if (url.host !== 'app' || (file !== RENDERER_DIR && !file.startsWith(RENDERER_DIR + path.sep))) {
      return new Response('Not found', { status: 404 });
    }
    try {
      const body = await fs.readFile(file);
      return new Response(body, {
        headers: {
          'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Content-Security-Policy': CSP,
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

let win;
let dirty = false;
let closeAsked = 0;
let docName = 'Untitled';
let forceClose = false;
// The renderer may only overwrite files the user picked in a dialog this session.
const approvedPaths = new Set();

const send = (cmd) => win && win.webContents.send('menu', cmd);

// Custom keyboard shortcuts (Edit › Preferences › Shortcuts): { command: accelerator | '' }.
const SHORTCUTS_FILE = () => path.join(app.getPath('userData'), 'shortcuts.json');
let shortcutOverrides = {};
const defaultAccels = {}; // command -> the built-in accelerator
const menuChecks = {};    // remembered so a rebuilt menu keeps its check marks
const ACCEL_OK = /^((CmdOrCtrl|Alt|Shift)\+)*([A-Z0-9]|F\d{1,2}|Plus|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Backspace|Space|Enter|Esc|Tab|num\d|[=\-,./;'[\]\\`])$/;
function loadShortcuts() {
  try {
    const v = JSON.parse(require('fs').readFileSync(SHORTCUTS_FILE(), 'utf8'));
    shortcutOverrides = Object.fromEntries(Object.entries(v ?? {}).filter(([k, a]) => typeof k === 'string' && typeof a === 'string' && (a === '' || ACCEL_OK.test(a))));
  } catch { shortcutOverrides = {}; }
}
const accelFor = (cmd, accelerator) => {
  if (cmd && !(cmd in defaultAccels)) defaultAccels[cmd] = accelerator ?? null;
  return cmd && cmd in shortcutOverrides ? shortcutOverrides[cmd] || undefined : accelerator;
};

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const item = (label, accelerator, cmd, extra = {}) => ({ label, accelerator: extra.registerAccelerator === false ? accelerator : accelFor(cmd, accelerator), id: cmd, click: () => send(cmd), ...extra });
  // Shortcuts that also mean something inside text fields are handled by the
  // renderer instead, so they're shown in the menu but not registered here.
  const shown = { registerAccelerator: false };
  // A checkbox item; the renderer owns the state and reports it back (menu:checks).
  const check = (label, accelerator, cmd) => ({ label, accelerator: accelFor(cmd, accelerator), type: 'checkbox', id: cmd, checked: !!menuChecks[cmd], click: () => send(cmd) });
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '&File',
      submenu: [
        item('&New…', 'CmdOrCtrl+N', 'new'),
        item('New from &Clipboard', 'CmdOrCtrl+Alt+N', 'new-from-clipboard'),
        item('Su&bathon Graphic…', undefined, 'subathon'),
        item('&Open…', 'CmdOrCtrl+O', 'open'),
        item('&Home', 'CmdOrCtrl+Alt+H', 'home'),
        item('&Place Image as Layer…', 'CmdOrCtrl+Shift+P', 'place'),
        { type: 'separator' },
        item('&Close', 'CmdOrCtrl+W', 'close-doc'),
        item('Close A&ll', 'CmdOrCtrl+Alt+W', 'close-all'),
        item('Next Document', 'Ctrl+Tab', 'next-doc'),
        item('Previous Document', 'Ctrl+Shift+Tab', 'prev-doc'),
        { type: 'separator' },
        item('&Save', 'CmdOrCtrl+S', 'save'),
        item('Save &As…', 'CmdOrCtrl+Shift+S', 'save-as'),
        item('&Export As…', 'CmdOrCtrl+Alt+Shift+W', 'export-as'),
        item('Export as P&NG…', undefined, 'export'),
        item('Save Animated &GIF…', undefined, 'export-gif'),
        item('Save Animated &PNG (APNG)…', undefined, 'export-apng'),
        item('Export for &Stream…', 'CmdOrCtrl+Alt+T', 'export-twitch'),
        { type: 'separator' },
        item('Send to &Metrr Studio…', undefined, 'send-metrr'),
        item('Send to C&utline…', undefined, 'send-cutline'),
        item('Lin&ked Graphics…', undefined, 'links'),
        item('Export as P&SD…', undefined, 'export-psd'),
        item('Export as &TIFF…', undefined, 'export-tiff'),
        item('Export as 16-bit PN&G…', undefined, 'export-png16'),
        item('Export as P&DF…', undefined, 'export-pdf'),
        { type: 'separator' },
        { label: 'A&utomate', submenu: [
          item('&Batch…', undefined, 'batch'),
          { type: 'separator' },
          item('&Save Actions…', undefined, 'actions-save'),
          item('&Load Actions…', undefined, 'actions-load'),
        ] },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        item('&Undo', 'CmdOrCtrl+Z', 'undo', shown),
        item('&Redo', 'CmdOrCtrl+Shift+Z', 'redo', shown),
        { type: 'separator' },
        item('Cu&t', 'CmdOrCtrl+X', 'cut', shown),
        item('&Copy', 'CmdOrCtrl+C', 'copy', shown),
        item('Copy &Merged', 'CmdOrCtrl+Shift+C', 'copy-merged', shown),
        item('&Paste', 'CmdOrCtrl+V', 'paste', shown),
        item('Paste in Pl&ace', 'CmdOrCtrl+Shift+V', 'paste-in-place', shown),
        { type: 'separator' },
        item('&Fill with Foreground', 'Alt+Backspace', 'fill-fg', shown),
        item('Fill with &Background', 'CmdOrCtrl+Backspace', 'fill-bg', shown),
        item('C&lear', 'Delete', 'clear', shown),
        item('F&ill…', 'Shift+F5', 'fill-dialog'),
        item('Sk&y Replacement…', undefined, 'sky-replace'),
        item('&Stroke…', undefined, 'stroke-dialog'),
        { type: 'separator' },
        item('Free &Transform', 'CmdOrCtrl+T', 'free-transform'),
        {
          label: 'Transfor&m',
          submenu: [
            item('&Scale', undefined, 'tf-scale'),
            item('&Rotate', undefined, 'tf-rotate'),
            item('S&kew', undefined, 'tf-skew'),
            item('&Distort', undefined, 'tf-distort'),
            item('&Perspective', undefined, 'tf-perspective'),
            item('&Warp', undefined, 'tf-warp'),
            { type: 'separator' },
            item('Rotate &180°', undefined, 'tf-rot180'),
            item('Rotate 90° &Clockwise', undefined, 'tf-rot-cw'),
            item('Rotate 90° C&ounter Clockwise', undefined, 'tf-rot-ccw'),
            { type: 'separator' },
            item('Flip &Horizontal', undefined, 'tf-flip-h'),
            item('Flip &Vertical', undefined, 'tf-flip-v'),
          ],
        },
        { type: 'separator' },
        item('Pr&eferences…', 'CmdOrCtrl+,', 'preferences'),
      ],
    },
    {
      label: '&Image',
      submenu: [
        item('Canvas Si&ze…', 'CmdOrCtrl+Alt+C', 'canvas-size'),
        item('Reveal A&ll', undefined, 'reveal-all'),
        item('&Image Size…', 'CmdOrCtrl+Alt+I', 'image-size'),
        item('&Crop to Selection', undefined, 'crop-selection'),
        item('&Trim to Content (All Frames)…', 'CmdOrCtrl+Alt+X', 'trim-content'),
        item('&Upscale (AI)…', undefined, 'upscale-ai'),
        {
          label: 'Image &Rotation',
          submenu: [
            item('180°', undefined, 'rotate-180'),
            item('90° &Clockwise', undefined, 'rotate-cw'),
            item('90° C&ounter Clockwise', undefined, 'rotate-ccw'),
            { type: 'separator' },
            item('Flip Canvas &Horizontal', undefined, 'flip-h'),
            item('Flip Canvas &Vertical', undefined, 'flip-v'),
          ],
        },
        { type: 'separator' },
        {
          label: '&Adjustments',
          submenu: [
            item('&Brightness/Contrast…', undefined, 'adj-brightness'),
            item('&Levels…', 'CmdOrCtrl+L', 'adj-levels'),
            item('&Curves…', 'CmdOrCtrl+M', 'adj-curves'),
            item('&Hue/Saturation…', 'CmdOrCtrl+U', 'adj-huesat'),
            { type: 'separator' },
            { type: 'separator' },
            item('&Vibrance…', undefined, 'adj-vibrance'),
            item('E&xposure…', undefined, 'adj-exposure'),
            item('Color B&alance…', 'CmdOrCtrl+B', 'adj-colorbalance'),
            item('Black && &White…', 'CmdOrCtrl+Alt+Shift+B', 'adj-blackwhite'),
            item('&Photo Filter…', undefined, 'adj-photofilter'),
            item('&Gradient Map…', undefined, 'adj-gradientmap'),
            { type: 'separator' },
            item('&Invert', 'CmdOrCtrl+I', 'adj-invert'),
            item('P&osterize…', undefined, 'adj-posterize'),
            item('&Threshold…', undefined, 'adj-threshold'),
            item('&Desaturate', 'CmdOrCtrl+Shift+U', 'adj-desaturate'),
          ],
        },
        { type: 'separator' },
        item('Auto &Tone', 'CmdOrCtrl+Shift+L', 'auto-tone'),
        item('Auto C&ontrast', 'CmdOrCtrl+Alt+Shift+L', 'auto-contrast'),
        item('Auto Co&lor', 'CmdOrCtrl+Shift+B', 'auto-color'),
        { type: 'separator' },
        { label: '&Quick Actions', submenu: [
          item('Auto &Enhance', undefined, 'quick-enhance'),
          item('&Remove Background', undefined, 'quick-remove-bg'),
          item('&Blur Background', undefined, 'quick-blur-bg'),
          item('&Color Splash', undefined, 'quick-splash'),
          item('Brighten &Shadows', undefined, 'quick-brighten'),
          item('Add &Vignette', undefined, 'quick-vignette'),
          item('Make S&quare', undefined, 'quick-square'),
        ] },
      ],
    },
    {
      label: '&Layer',
      submenu: [
        item('&New Layer', 'CmdOrCtrl+Shift+N', 'layer-new'),
        item('Remove &Background', 'CmdOrCtrl+Alt+Shift+K', 'remove-bg'),
        {
          label: 'A&nimate',
          submenu: [
            item('&Bounce', undefined, 'animate-bounce'),
            item('&Shake', undefined, 'animate-shake'),
            item('S&pin', undefined, 'animate-spin'),
            item('P&ulse', undefined, 'animate-pulse'),
            item('&Wiggle', undefined, 'animate-wiggle'),
            item('&Jelly', undefined, 'animate-jelly'),
            item('&Float', undefined, 'animate-float'),
            item('Pop &In', undefined, 'animate-pop'),
            { type: 'separator' },
            item('&Custom Motion…', undefined, 'animate-custom'),
          ],
        },
        {
          label: 'New &Adjustment Layer',
          submenu: [
            item('&Brightness/Contrast…', undefined, 'new-adj-brightness'),
            item('&Levels…', undefined, 'new-adj-levels'),
            item('&Curves…', undefined, 'new-adj-curves'),
            item('&Hue/Saturation…', undefined, 'new-adj-huesat'),
            item('&Invert', undefined, 'new-adj-invert'),
          ],
        },
        item('New &Group', undefined, 'new-group'),
        item('Make &Frames From Layers', undefined, 'frames-from-layers'),
        item('&Group Layers', 'CmdOrCtrl+G', 'layer-group'),
        item('&Ungroup Layers', 'CmdOrCtrl+Shift+G', 'layer-ungroup'),
        { type: 'separator' },
        item('&Duplicate Layer', undefined, 'layer-dup'),
        item('D&elete Layer', undefined, 'layer-del'),
        { type: 'separator' },
        item('&Merge Down', 'CmdOrCtrl+E', 'merge-down'),
        item('Merge &Visible', 'CmdOrCtrl+Shift+E', 'merge-visible'),
        item('&Flatten Image', undefined, 'flatten'),
        { type: 'separator' },
        item('Layer via &Copy', 'CmdOrCtrl+J', 'layer-via-copy'),
        item('Layer via Cu&t', 'CmdOrCtrl+Shift+J', 'layer-via-cut'),
        item('&Rasterize Type / Shape', undefined, 'rasterize-type'),
        { type: 'separator' },
        item('New Art&board…', undefined, 'artboard-new'),
        item('Artboard O&ptions…', undefined, 'artboard-options'),
        {
          label: 'Smart &Objects',
          submenu: [
            item('&Convert to Smart Object', undefined, 'smart-convert'),
            item('New Smart Object via &Copy', undefined, 'smart-copy'),
            { type: 'separator' },
            item('&Edit Contents', undefined, 'smart-edit'),
            item('&Replace Contents…', undefined, 'smart-replace'),
            item('E&xport Contents…', undefined, 'smart-export'),
            { type: 'separator' },
            item('Show / Hide Smart &Filters', undefined, 'smart-filters-toggle'),
            item('R&asterize', undefined, 'smart-rasterize'),
          ],
        },
        { type: 'separator' },
        item('Layer St&yle…', undefined, 'layer-style'),
        item('C&lear Layer Style', undefined, 'clear-style'),
        { type: 'separator' },
        item('Move Layer &Up', 'CmdOrCtrl+]', 'layer-up'),
        item('Move Layer Do&wn', 'CmdOrCtrl+[', 'layer-down'),
        { type: 'separator' },
        {
          label: 'Layer Mas&k',
          submenu: [
            item('&Reveal All', undefined, 'mask-reveal-all'),
            item('&Hide All', undefined, 'mask-hide-all'),
            item('Reveal &Selection', undefined, 'mask-reveal-sel'),
            item('Hide S&election', undefined, 'mask-hide-sel'),
            { type: 'separator' },
            item('&Delete', undefined, 'mask-delete'),
            item('&Apply', undefined, 'mask-apply'),
            item('Disable / E&nable', undefined, 'mask-toggle'),
          ],
        },
        {
          label: '&Matting',
          submenu: [
            item('&Defringe…', undefined, 'defringe'),
            item('Remove &Black Matte', undefined, 'matte-black'),
            item('Remove &White Matte', undefined, 'matte-white'),
          ],
        },
      ],
    },
    {
      label: 'T&ype',
      submenu: [
        item('&Character && Paragraph', undefined, 'type-panel'),
        { type: 'separator' },
        item('&Warp Text…', undefined, 'type-warp'),
        item('Type on &Path', undefined, 'type-on-path'),
        item('&Remove from Path', undefined, 'type-off-path'),
        { type: 'separator' },
        item('Rasteri&ze Type Layer', undefined, 'rasterize-type'),
      ],
    },
    {
      label: '&Select',
      submenu: [
        item('&All', 'CmdOrCtrl+A', 'select-all', shown),
        item('&Deselect', 'CmdOrCtrl+D', 'deselect'),
        item('&Inverse', 'CmdOrCtrl+Shift+I', 'select-inverse'),
        item('&Load Selection from Mask', undefined, 'mask-load-sel'),
        { type: 'separator' },
        item('&Subject', undefined, 'select-subject'),
        item('Color &Range…', undefined, 'color-range'),
        item('&Refine Edge…', 'CmdOrCtrl+Alt+R', 'refine-edge'),
        { type: 'separator' },
        item('&Feather…', 'Shift+F6', 'feather'),
        item('&Expand…', undefined, 'expand'),
        item('&Contract…', undefined, 'contract'),
      ],
    },
    {
      label: 'Fil&ter',
      submenu: [
        item('Looks && &Effects Gallery…', 'CmdOrCtrl+Shift+F', 'gallery'),
        item('Load &Color Lookup (.cube)…', undefined, 'load-cube'),
        item('Convert for &Smart Filters', undefined, 'smart-convert'),
        { type: 'separator' },
        item('&Last Filter', 'CmdOrCtrl+F', 'filter-last'),
        item('Last Filter with &Dialog…', 'CmdOrCtrl+Alt+F', 'filter-last-dialog'),
        { type: 'separator' },
        { label: '&Blur', submenu: [
          item('&Blur', undefined, 'filter-blurlite'),
          item('Blur &More', undefined, 'filter-blurmore'),
          item('B&ox Blur…', undefined, 'filter-boxblur'),
          item('&Gaussian Blur…', undefined, 'filter-blur'),
          item('Mo&tion Blur…', undefined, 'filter-motionblur'),
          item('&Radial Blur…', undefined, 'filter-radialblur'),
          item('&Surface Blur…', undefined, 'filter-surfaceblur'),
        ] },
        { label: '&Distort', submenu: [
          item('&Pinch…', undefined, 'filter-pinch'),
          item('P&olar Coordinates…', undefined, 'filter-polar'),
          item('&Ripple…', undefined, 'filter-ripple'),
          item('&Spherize…', undefined, 'filter-spherize'),
          item('&Twirl…', undefined, 'filter-twirl'),
          item('&Wave…', undefined, 'filter-wave'),
        ] },
        { label: '&Noise', submenu: [
          item('&Add Noise…', undefined, 'filter-addnoise'),
          item('D&especkle', undefined, 'filter-despeckle'),
          item('&Dust & Scratches…', undefined, 'filter-dust'),
          item('&Median…', undefined, 'filter-median'),
        ] },
        { label: '&Pixelate', submenu: [
          item('Color &Halftone…', undefined, 'filter-halftone'),
          item('&Crystallize…', undefined, 'filter-crystallize'),
          item('&Mosaic…', undefined, 'filter-mosaic'),
        ] },
        { label: '&Render', submenu: [
          item('&Clouds', undefined, 'filter-clouds'),
          item('&Difference Clouds', undefined, 'filter-diffclouds'),
        ] },
        { label: '&Sharpen', submenu: [
          item('&Sharpen', undefined, 'filter-sharpenlite'),
          item('Sharpen &More', undefined, 'filter-sharpenmore'),
          item('&Unsharp Mask…', undefined, 'filter-unsharp'),
        ] },
        { label: 'S&tylize', submenu: [
          item('&Emboss…', undefined, 'filter-emboss'),
          item('&Find Edges', undefined, 'filter-findedges'),
          item('&Solarize', undefined, 'filter-solarize'),
        ] },
        { label: '&Other', submenu: [
          item('&High Pass…', undefined, 'filter-highpass'),
          item('Ma&ximum…', undefined, 'filter-maximum'),
          item('M&inimum…', undefined, 'filter-minimum'),
          item('&Offset…', undefined, 'filter-offset'),
        ] },
      ],
    },
    {
      label: '&View',
      submenu: [
        item('Zoom &In', 'CmdOrCtrl+=', 'zoom-in'),
        { ...item('Zoom In', 'CmdOrCtrl+Plus', 'zoom-in'), visible: false },
        item('Zoom &Out', 'CmdOrCtrl+-', 'zoom-out'),
        item('&Fit on Screen', 'CmdOrCtrl+0', 'fit'),
        item('&Actual Size (100%)', 'CmdOrCtrl+1', 'actual'),
        { type: 'separator' },
        check('&Rulers', 'CmdOrCtrl+R', 'view-rulers'),
        check('&Timeline', 'CmdOrCtrl+Alt+K', 'view-timeline'),
        check('&Onion Skin', undefined, 'onion-skin'),
        { type: 'separator' },
        check('&Proof Colors (CMYK)', 'CmdOrCtrl+Alt+Y', 'proof-colors'),
        check('Gamut &Warning', 'CmdOrCtrl+Shift+Y', 'gamut-warning'),
        {
          label: '&Channel',
          submenu: [
            { ...check('&RGB', 'CmdOrCtrl+2', 'channel-rgb'), checked: true },
            check('R&ed', 'CmdOrCtrl+3', 'channel-r'),
            check('&Green', 'CmdOrCtrl+4', 'channel-g'),
            check('&Blue', 'CmdOrCtrl+5', 'channel-b'),
          ],
        },
        {
          label: '&Show',
          submenu: [
            check('&Guides', 'CmdOrCtrl+;', 'view-guides'),
            check('G&rid', "CmdOrCtrl+'", 'view-grid'),
            check('&Smart Guides', undefined, 'view-smart-guides'),
          ],
        },
        { type: 'separator' },
        check('S&nap', 'CmdOrCtrl+Shift+;', 'view-snap'),
        {
          label: 'Snap &To',
          submenu: [
            check('&Guides', undefined, 'snap-to-guides'),
            check('G&rid', undefined, 'snap-to-grid'),
            check('&Layers', undefined, 'snap-to-layers'),
            check('&Document Bounds', undefined, 'snap-to-doc'),
            check('&Selection', undefined, 'snap-to-selection'),
            { type: 'separator' },
            item('&All', undefined, 'snap-to-all'),
            item('&None', undefined, 'snap-to-none'),
          ],
        },
        { type: 'separator' },
        check('&Lock Guides', 'CmdOrCtrl+Alt+;', 'lock-guides'),
        item('&Clear Guides', undefined, 'clear-guides'),
        item('New &Guide…', undefined, 'new-guide'),
        item('New Guide La&yout…', undefined, 'new-guide-layout'),
        item('New Guides From La&yer', undefined, 'guides-from-layer'),
        item('Rulers, Guides && Gr&id…', undefined, 'grid-settings'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools', accelerator: 'F12' },
      ],
    },
    {
      label: '&Window',
      submenu: [
        {
          label: '&Workspace',
          submenu: [
            item('&Essentials', undefined, 'workspace-essentials'),
            item('&Photography', undefined, 'workspace-photo'),
            item('P&ainting', undefined, 'workspace-painting'),
            item('&Streamer', undefined, 'workspace-streamer'),
            { type: 'separator' },
            item('&New Workspace…', undefined, 'workspace-save'),
            item('&Manage Workspaces…', undefined, 'workspace-manage'),
          ],
        },
        { type: 'separator' },
        item('&Layers', 'F7', 'show-layers'),
        item('&History', undefined, 'show-history'),
        item('&Channels', undefined, 'show-channels'),
        item('&Paths', undefined, 'show-paths'),
        item('&Actions', 'Alt+F9', 'show-actions'),
      ],
    },
    {
      label: '&Help',
      submenu: [
        item('&Search Commands…', 'CmdOrCtrl+K', 'command-search'),
        item('&Keyboard Shortcuts', 'CmdOrCtrl+/', 'shortcuts'),
        { type: 'separator' },
        item('Take the &Tour', undefined, 'tour'),
        check('Show Tool &Tips', undefined, 'tips-toggle'),
        item('&Report a Problem…', undefined, 'report-problem'),
        { type: 'separator' },
        item('Check for &Updates…', undefined, 'check-updates'),
        { label: '&Release Notes', click: () => shell.openExternal(`https://github.com/${pkg.updates.owner}/${pkg.updates.repo}/releases`) },
        { type: 'separator' },
        { label: '&About Strata', click: () => dialog.showMessageBox(win, {
          type: 'info', title: 'About Strata', icon: path.join(__dirname, 'renderer', 'icon.png'),
          message: `Strata v${pkg.version}${pkg.buildStamp ? ` build ${pkg.buildStamp}` : ''}`,
          detail: `A layered image editor by resrge.\ngithub.com/${pkg.updates.owner}/${pkg.updates.repo}\n\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
        }) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function askToSave(name) {
  return dialog.showMessageBoxSync(win, {
    type: 'warning',
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    title: 'Strata',
    message: `Save changes to "${name}" before closing?`,
    detail: 'Your changes will be lost if you don’t save them.',
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#1b1b1d',
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    title: 'Strata',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    if (forceClose) return;
    // The renderer asks about each unsaved tab, clears crash-recovery files, then closes us.
    // If it doesn't answer (hung page), close anyway on a second try.
    e.preventDefault();
    if (closeAsked && Date.now() - closeAsked > 3000) { forceClose = true; win.close(); return; } // page never answered
    closeAsked = Date.now();
    send('close-request');
  });
  win.loadURL('strata://app/index.html');
}

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'tif', 'tiff'];
const OPEN_FILTERS = {
  any: [
    { name: 'Strata projects, PSDs & images', extensions: ['strata', 'psd', ...IMAGE_EXT] },
    { name: 'Strata projects', extensions: ['strata'] },
    { name: 'Photoshop documents', extensions: ['psd'] },
    { name: 'Images', extensions: IMAGE_EXT },
    { name: 'All Files', extensions: ['*'] },
  ],
  image: [
    { name: 'Images', extensions: IMAGE_EXT },
    { name: 'All Files', extensions: ['*'] },
  ],
  actions: [{ name: 'Strata actions', extensions: ['strata-actions', 'json'] }],
  cube: [{ name: 'Color lookup tables', extensions: ['cube'] }],
  abr: [{ name: 'Photoshop brushes', extensions: ['abr'] }],
};
const SAVE_FILTERS = {
  project: [{ name: 'Strata project', extensions: ['strata'] }],
  png: [{ name: 'PNG image', extensions: ['png'] }],
  psd: [{ name: 'Photoshop document', extensions: ['psd'] }],
  pdf: [{ name: 'PDF document', extensions: ['pdf'] }],
  jpeg: [{ name: 'JPEG image', extensions: ['jpg', 'jpeg'] }],
  webp: [{ name: 'WebP image', extensions: ['webp'] }],
  avif: [{ name: 'AVIF image', extensions: ['avif'] }],
  gif: [{ name: 'Animated GIF', extensions: ['gif'] }],
  tiff: [{ name: 'TIFF image', extensions: ['tif', 'tiff'] }],
  actions: [{ name: 'Strata actions', extensions: ['strata-actions', 'json'] }],
};

// User brush presets and imported tips live in userData/brushes.json.
const BRUSHES_FILE = () => path.join(app.getPath('userData'), 'brushes.json');
ipcMain.handle('brushes:load', async () => { try { return await fs.readFile(BRUSHES_FILE(), 'utf8'); } catch { return null; } });
ipcMain.handle('brushes:save', async (_e, json) => {
  if (typeof json !== 'string' || json.length > 64 * 1024 * 1024) throw new Error('Brush library too large');
  const tmp = BRUSHES_FILE() + '.tmp';
  await fs.writeFile(tmp, json);
  await fs.rename(tmp, BRUSHES_FILE());
  return true;
});

ipcMain.handle('engine:load', (_e, variant) =>
  fs.readFile(path.join(RENDERER_DIR, variant === 'mt' ? 'strata-mt.wasm' : 'strata.wasm')));

ipcMain.handle('file:open', async (_e, kind) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: OPEN_FILTERS[kind] || OPEN_FILTERS.any });
  if (r.canceled || !r.filePaths.length) return null;
  const file = r.filePaths[0];
  if (/\.strata$/i.test(file)) approvedPaths.add(file);
  noteRecent(file);
  return { name: path.basename(file), path: file, bytes: await fs.readFile(file) };
});

// ---- Files opened from Explorer: "Open with", double-clicking a .strata file, dropping onto the icon ----
const OPENABLE = /\.(strata|psd|png|jpe?g|webp|gif|bmp|avif|tiff?)$/i;
function fileFromArgs(argv) {
  return argv.slice(1).find((a) => !a.startsWith('-') && OPENABLE.test(a)) ?? null;
}
async function readForRenderer(file) {
  try {
    const bytes = await fs.readFile(file);
    if (/\.strata$/i.test(file)) approvedPaths.add(file);
    noteRecent(file);
    return { name: path.basename(file), path: file, bytes };
  } catch {
    return null;
  }
}
let launchFile = fileFromArgs(process.argv);
ipcMain.handle('app:launchFile', async () => {
  const f = launchFile;
  launchFile = null;
  return f ? readForRenderer(f) : null;
});

// ---- Batch: the renderer may only read the files and write into the folder the user picked ----
const batchReadable = new Set();
const batchFolders = new Set();
ipcMain.handle('batch:pickFiles', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose images to process', properties: ['openFile', 'multiSelections'], filters: OPEN_FILTERS.any });
  if (r.canceled) return [];
  r.filePaths.forEach((f) => batchReadable.add(f));
  return r.filePaths.map((f) => ({ name: path.basename(f), path: f }));
});
ipcMain.handle('batch:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose where to save the results', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  batchFolders.add(r.filePaths[0]);
  return r.filePaths[0];
});
ipcMain.handle('batch:read', async (_e, file) => {
  if (!batchReadable.has(file)) throw new Error('That file was not chosen for the batch');
  return fs.readFile(file);
});
ipcMain.handle('batch:write', async (_e, folder, name, bytes) => {
  if (!batchFolders.has(folder)) throw new Error('That folder was not chosen for the batch');
  const base = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'image';
  const ext = path.extname(base), stem = base.slice(0, base.length - ext.length);
  let target = path.join(folder, base);
  for (let i = 2; await fs.access(target).then(() => true, () => false); i++) target = path.join(folder, `${stem} (${i})${ext}`);
  await fs.writeFile(target, Buffer.from(bytes));
  return path.basename(target);
});

ipcMain.handle('file:saveAs', async (_e, bytes, suggestedName, kind) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: suggestedName || 'Untitled',
    filters: SAVE_FILTERS[kind] || SAVE_FILTERS.png,
  });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, Buffer.from(bytes));
  approvedPaths.add(r.filePath);
  if (kind === 'project') noteRecent(r.filePath);
  return { name: path.basename(r.filePath), path: r.filePath };
});

// ---- Recent files (the Home screen). Only paths this process opened or saved get in, and the
// renderer can only reopen what's on the list. ----
const recentFile = () => path.join(app.getPath('userData'), 'recent.json');
let recent = null; // [{ path, name, time, thumb }]
async function loadRecent() {
  if (recent) return recent;
  try { recent = JSON.parse(await fs.readFile(recentFile(), 'utf8')).filter((r) => r && typeof r.path === 'string'); } catch { recent = []; }
  return recent;
}
let recentWrite = Promise.resolve();
const saveRecent = () => (recentWrite = recentWrite.then(() => fs.writeFile(recentFile(), JSON.stringify(recent))).catch(() => {}));
async function noteRecent(file) {
  if (!OPENABLE.test(file)) return;
  await loadRecent();
  const old = recent.find((r) => r.path === file);
  recent = [{ path: file, name: path.basename(file), time: Date.now(), thumb: old?.thumb ?? null }, ...recent.filter((r) => r.path !== file)].slice(0, 24);
  saveRecent();
  try { app.addRecentDocument(file); } catch { /* not on every platform */ }
}
ipcMain.handle('recent:list', async () => {
  await loadRecent();
  return Promise.all(recent.map(async (r) => ({ ...r, missing: await fs.access(r.path).then(() => false, () => true) })));
});
ipcMain.handle('recent:open', async (_e, file) => {
  await loadRecent();
  return recent.some((r) => r.path === file) ? readForRenderer(file) : null;
});
ipcMain.handle('recent:thumb', async (_e, file, dataUrl) => {
  await loadRecent();
  const r = recent.find((x) => x.path === file);
  if (!r || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/') || dataUrl.length > 200000) return;
  r.thumb = dataUrl;
  saveRecent();
});
ipcMain.handle('recent:remove', async (_e, file) => {
  await loadRecent();
  recent = file ? recent.filter((r) => r.path !== file) : [];
  if (!file) try { app.clearRecentDocuments(); } catch { /* ignore */ }
  saveRecent();
});

// ---- Strata Link: graphics shared with Metrr Studio and Cutline through %APPDATA%\resrge-link
// (docs/strata-link.md). Each update is a new picture file, <id>-<rev>.png (or .apng when
// animated), so the other apps see a new path and reload it; <id>.json, the manifest, names the
// current one. Files are written to a temp name and renamed into place, picture first, so a
// watcher never sees half a file. Older pictures are removed a little later. ----
const linkDir = () => path.join(app.getPath('appData'), 'resrge-link');
const LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function writeAtomic(file, data) {
  await fs.writeFile(`${file}.tmp`, data);
  await fs.rename(`${file}.tmp`, file);
}
// Keep the current picture and the one before it (an app may still be loading that one).
async function pruneLinkFiles(id, keep) {
  try {
    const re = new RegExp(`^${id}-(\\d+)\\.(png|apng)$`, 'i');
    const old = (await fs.readdir(linkDir())).map((f) => [f, re.exec(f)]).filter(([, m]) => m && Number(m[1]) < keep - 1);
    await Promise.all(old.map(([f]) => fs.rm(path.join(linkDir(), f), { force: true })));
  } catch { /* folder gone */ }
}
ipcMain.handle('link:write', async (_e, id, manifest, bytes) => {
  if (!LINK_ID.test(id) || !manifest || typeof manifest !== 'object') throw new Error('Bad link');
  if (bytes.length > 200 * 1024 * 1024) throw new Error('That graphic is too big to link');
  const rev = Math.max(1, Math.floor(Number(manifest.rev) || 1));
  const file = `${id}-${rev}.${manifest.animated ? 'apng' : 'png'}`;
  await fs.mkdir(linkDir(), { recursive: true });
  await writeAtomic(path.join(linkDir(), file), Buffer.from(bytes));
  await writeAtomic(path.join(linkDir(), `${id}.json`), JSON.stringify({ ...manifest, id, rev, file, linked: true }, null, 2));
  setTimeout(() => pruneLinkFiles(id, rev), 10000);
  return true;
});ipcMain.handle('link:forget', async (_e, id) => {
  if (!LINK_ID.test(id)) return;
  const file = path.join(linkDir(), `${id}.json`);
  try {
    const m = JSON.parse(await fs.readFile(file, 'utf8'));
    await writeAtomic(file, JSON.stringify({ ...m, linked: false, updated: new Date().toISOString() }, null, 2));
  } catch { /* already gone */ }
});
ipcMain.handle('link:reveal', async () => {
  await fs.mkdir(linkDir(), { recursive: true });
  return shell.openPath(linkDir());
});

// ---- Crash recovery: the renderer autosaves unsaved documents here; a clean exit deletes them,
// so whatever is left at startup came from a session that crashed. ----
const recoveryDir = () => path.join(app.getPath('userData'), 'recovery');
const SESSION = `${Date.now()}-${process.pid}`;
const recName = (base) => (/^[\w-]+$/.test(base) ? path.join(recoveryDir(), base) : null);
ipcMain.handle('recovery:write', async (_e, id, meta, bytes) => {
  if (!Number.isInteger(id)) return false;
  await fs.mkdir(recoveryDir(), { recursive: true });
  const base = path.join(recoveryDir(), `${SESSION}-${id}`);
  await fs.writeFile(`${base}.strata.tmp`, Buffer.from(bytes));
  await fs.rename(`${base}.strata.tmp`, `${base}.strata`);
  await fs.writeFile(`${base}.json`, JSON.stringify({ ...meta, time: Date.now() }));
  return true;
});
ipcMain.handle('recovery:delete', async (_e, id) => {
  if (!Number.isInteger(id)) return;
  const base = path.join(recoveryDir(), `${SESSION}-${id}`);
  await Promise.all([fs.rm(`${base}.strata`, { force: true }), fs.rm(`${base}.json`, { force: true })]);
});
ipcMain.handle('recovery:clear', async () => {
  try {
    for (const f of await fs.readdir(recoveryDir())) if (f.startsWith(`${SESSION}-`)) await fs.rm(path.join(recoveryDir(), f), { force: true });
  } catch { /* no folder */ }
});
ipcMain.handle('recovery:list', async () => {
  let names = [];
  try { names = await fs.readdir(recoveryDir()); } catch { return []; }
  const out = [];
  for (const f of names) {
    if (!f.endsWith('.json') || f.startsWith(`${SESSION}-`)) continue;
    const base = f.slice(0, -5);
    try {
      const meta = JSON.parse(await fs.readFile(path.join(recoveryDir(), f), 'utf8'));
      const st = await fs.stat(path.join(recoveryDir(), `${base}.strata`));
      out.push({ base, meta, size: st.size });
    } catch { /* half-written: skip */ }
  }
  return out.sort((a, b) => (b.meta.time ?? 0) - (a.meta.time ?? 0));
});
ipcMain.handle('recovery:read', async (_e, base) => {
  const p = recName(base);
  return p ? fs.readFile(`${p}.strata`) : null;
});
ipcMain.handle('recovery:discard', async (_e, base) => {
  const p = recName(base);
  if (p) await Promise.all([fs.rm(`${p}.strata`, { force: true }), fs.rm(`${p}.json`, { force: true })]);
});

ipcMain.handle('file:save', async (_e, filePath, bytes) => {
  if (!approvedPaths.has(filePath)) return null;
  // Write to a temporary file first so a failed save never destroys the old file.
  const tmp = `${filePath}.saving`;
  await fs.writeFile(tmp, Buffer.from(bytes));
  await fs.rename(tmp, filePath);
  return { name: path.basename(filePath), path: filePath };
});

// System clipboard images travel as PNG bytes.
//
// Electron 45 replaced the old synchronous clipboard calls (readImage, writeImage, readBuffer, …)
// with an async, W3C-style API: clipboard.read() gives ClipboardItems whose `types` are MIME types,
// plus every raw OS format as `electron application/osclipboard;format="<name>"`.

ipcMain.handle('clipboard:writeImage', async (_e, png) => {
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(png)], { type: 'image/png' }) })]);
});
ipcMain.handle('clipboard:readImage', () => readClipboardImage());

// What's on the system clipboard that Strata can paste, as { name, bytes, source } or null.
// Apps put images there in several ways, so try each in turn:
//   1. an image (Chromium turns a Windows bitmap or the registered "PNG" format into image/png)
//   2. image files copied in File Explorer (CF_HDROP / FileNameW) or a file manager (text/uri-list)
//   3. an <img> in copied HTML whose source is a data: URL, a local file or a web address
const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const OS_FORMAT = /^electron application\/osclipboard;format="(.*)"$/;
const osName = (type) => OS_FORMAT.exec(type)?.[1] ?? null;

async function blobBytes(item, type) {
  try {
    const b = await item.getType(type);
    return b && typeof b.arrayBuffer === 'function' ? Buffer.from(await b.arrayBuffer()) : null;
  } catch { return null; }
}

// File paths from the raw clipboard formats Windows Explorer and Linux/macOS file managers use.
function pathsFromFormat(name, buf) {
  const cut0 = (t) => t.replace(/\0[\s\S]*$/, '');
  if (/^(CF_HDROP|15)$/i.test(name) && buf.length > 20) { // DROPFILES header, then a double-null-terminated list
    const off = buf.readUInt32LE(0), wide = buf.readUInt32LE(16);
    const list = buf.subarray(off).toString(wide ? 'utf16le' : 'latin1');
    return list.split('\0').filter(Boolean);
  }
  if (/^FileNameW$/i.test(name)) return [cut0(buf.toString('utf16le'))];
  if (/^FileName$/i.test(name)) return [cut0(buf.toString('latin1'))];
  if (/uri-list|copied-files|file-url/i.test(name)) {
    const out = [];
    for (const line of buf.toString('utf8').split(/\r?\n/)) {
      const t = line.replace(/\0/g, '').trim();
      if (t.startsWith('file://')) {
        try { out.push(require('url').fileURLToPath(t)); } catch { /* not a local file */ }
      }
    }
    return out;
  }
  return [];
}

async function readClipboardImage() {
  let items;
  try { items = await clipboard.read(); } catch { return null; }
  for (const item of items) {
    const types = item.types ?? [];
    // 1. an image
    const imgType = types.includes('image/png') ? 'image/png' : types.find((t) => /^(web )?image\//.test(t));
    if (imgType) {
      const bytes = await blobBytes(item, imgType);
      if (bytes?.length) return { name: 'Pasted Image.png', bytes, source: imgType };
    }
    // 2. copied image files
    const fileTypes = types.filter((t) => t === 'text/uri-list' || /^(CF_HDROP|15|FileNameW?|x-special\/gnome-copied-files|public\.file-url)$/i.test(osName(t) ?? ''));
    for (const t of fileTypes) {
      const buf = await blobBytes(item, t);
      if (!buf) continue;
      for (const p of pathsFromFormat(osName(t) ?? t, buf)) {
        if (!IMAGE_RE.test(p)) continue;
        try { return { name: path.basename(p), bytes: await fs.readFile(p), source: 'file' }; } catch { /* gone or unreadable */ }
      }
    }
    // 3. an image inside copied HTML
    if (types.includes('text/html')) {
      const html = (await blobBytes(item, 'text/html'))?.toString('utf8') ?? '';
      const src = /<img[^>]+src\s*=\s*["']([^"']+)["']/i.exec(html)?.[1]?.replace(/&amp;/g, '&');
      if (src?.startsWith('data:image/')) {
        const m = /^data:image\/[\w+.-]+;base64,(.*)$/s.exec(src);
        if (m) return { name: 'Pasted Image.png', bytes: Buffer.from(m[1], 'base64'), source: 'html' };
      } else if (src?.startsWith('file:')) {
        try {
          const p = require('url').fileURLToPath(src);
          if (IMAGE_RE.test(p)) return { name: path.basename(p), bytes: await fs.readFile(p), source: 'html-file' };
        } catch { /* not readable */ }
      } else if (/^https?:\/\//i.test(src ?? '')) {
        // An image copied together with web page text: fetch it, briefly.
        try {
          const res = await net.fetch(src, { signal: AbortSignal.timeout(8000) });
          if (res.ok && /^image\//.test(res.headers.get('content-type') ?? '')) {
            return { name: 'Pasted Image', bytes: Buffer.from(await res.arrayBuffer()), source: 'html-url' };
          }
        } catch { /* offline or blocked */ }
      }
    }
  }
  return null;
}

// Cut / Copy / Paste / Select All for text fields (the renderer's right-click menu).
ipcMain.on('edit:native', (e, role) => {
  if (['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'delete'].includes(role)) e.sender[role]();
});

ipcMain.handle('doc:confirmUnsaved', (_e, name) => askToSave(String(name)));

ipcMain.on('doc:dirty', (_e, isDirty, name) => {
  dirty = !!isDirty;
  docName = String(name || 'Untitled');
  if (win && process.platform === 'darwin') win.setDocumentEdited(dirty); // macOS only
});

ipcMain.on('win:close-ack', () => { closeAsked = 0; });

// Every menu command with its place in the menus and its shortcut (command search, shortcut sheet).
ipcMain.handle('menu:commands', () => {
  const out = [];
  const walk = (items, trail) => {
    for (const it of items) {
      if (it.type === 'separator' || !it.visible) continue;
      const label = (it.label || '').replace(/&(?!&)/g, '').replace(/&&/g, '&');
      if (it.submenu) walk(it.submenu.items, [...trail, label]);
      else if (it.id && !it.role && !out.some((o) => o.id === it.id)) {
        out.push({ id: it.id, label, path: trail, accel: it.accelerator ?? null, def: defaultAccels[it.id] ?? it.accelerator ?? null,
          fixed: it.registerAccelerator === false, type: it.type, checked: !!it.checked, enabled: it.enabled });
      }
    }
  };
  const menu = Menu.getApplicationMenu();
  if (menu) walk(menu.items, []);
  return out;
});

ipcMain.handle('shortcuts:set', async (_e, overrides) => {
  const clean = {};
  for (const [k, a] of Object.entries(overrides ?? {})) if (typeof k === 'string' && k.length < 80 && typeof a === 'string' && (a === '' || ACCEL_OK.test(a))) clean[k] = a;
  shortcutOverrides = clean;
  await fs.writeFile(SHORTCUTS_FILE(), JSON.stringify(clean, null, 2));
  buildMenu();
  return true;
});

// Help › Report a Problem
ipcMain.handle('app:info', () => ({
  version: pkg.version, build: pkg.buildStamp ?? '', electron: process.versions.electron, chrome: process.versions.chrome,
  os: `${process.platform} ${require('os').release()} (${process.arch})`, cpu: `${require('os').cpus()[0]?.model ?? '?'} × ${require('os').cpus().length}`,
  memory: `${Math.round(require('os').totalmem() / 1073741824)} GB (${Math.round(require('os').freemem() / 1073741824)} GB free)`,
  gpu: Object.entries(app.getGPUFeatureStatus?.() ?? {}).filter(([k]) => /gpu_compositing|webgl|webgpu|rasterization|video_decode/.test(k)).map(([k, v]) => `${k}=${v}`).join(', '),
}));
ipcMain.handle('report:open', (_e, url) => {
  const ok = typeof url === 'string' && url.startsWith(`https://github.com/${pkg.updates.owner}/${pkg.updates.repo}/issues/new?`) && url.length < 16000;
  if (ok) shell.openExternal(url);
  return ok;
});
// Export As with several files: pick a folder once, then write them all (never overwriting silently).
ipcMain.handle('file:saveMany', async (_e, files) => {
  if (!Array.isArray(files) || !files.length || files.length > 200) return null;
  const r = await dialog.showOpenDialog(win, { title: 'Export to folder', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  let count = 0;
  for (const f of files) {
    const base = path.basename(String(f.name || 'export.png')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-');
    let target = path.join(dir, base), n = 2;
    const ext = path.extname(base), stem = base.slice(0, base.length - ext.length);
    while (await fs.access(target).then(() => true, () => false)) target = path.join(dir, `${stem} (${n++})${ext}`);
    await fs.writeFile(target, Buffer.from(f.bytes));
    count++;
  }
  return { count, folder: path.basename(dir) };
});

ipcMain.handle('report:save', async (_e, text) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: 'Strata problem report.txt', filters: [{ name: 'Text', extensions: ['txt'] }] });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, String(text));
  return path.basename(r.filePath);
});

ipcMain.on('win:close', () => {
  forceClose = true;
  if (win) win.close();
});

ipcMain.on('menu:checks', (_e, checks) => {
  const menu = Menu.getApplicationMenu();
  for (const [id, on] of Object.entries(checks ?? {})) {
    menuChecks[id] = !!on;
    const it = menu?.getMenuItemById(id);
    if (it) it.checked = !!on;
  }
});
ipcMain.on('title', (_e, title) => win && win.setTitle(String(title)));

// One Strata at a time: a second copy would fight the first over Chromium's cache
// folder ("Unable to move the cache: Access is denied"). Focus the open window instead.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const file = fileFromArgs(argv);
    if (file) readForRenderer(file).then((f) => f && win.webContents.send('open-file', f));
  });
}

// ---------------------------------------------------------------------------
// Updates: GitHub releases of resrge/strata (then the optional mirror), installed builds only.
// The new installer downloads in the background; "Restart to update" runs it and quits.
// ---------------------------------------------------------------------------

const pkg = require('./package.json');
const { Updater } = require('./updater');
const { isNewer } = require('./version');

const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
const updater = new Updater({ ...(pkg.updates || {}), version: pkg.version, build: pkg.buildStamp || '' });
updater.on('state', (st) => {
  if (win && !win.isDestroyed()) win.webContents.send('update:state', { ...st, packaged: app.isPackaged });
});
const updateMarker = () => path.join(app.getPath('userData'), 'update-pending.json');

ipcMain.handle('update:state', () => ({ ...updater.state, packaged: app.isPackaged }));
ipcMain.handle('update:check', () => updater.check().then((st) => ({ ...st, packaged: app.isPackaged })).catch((err) => ({ status: 'error', error: err.message })));
ipcMain.handle('update:install', async () => {
  // The renderer has already asked about unsaved work.
  if (updater.state.status !== 'ready') return { ok: false, reason: 'The update isn’t ready yet.' };
  if (!(await updater.installAndRestart(updateMarker()))) return { ok: false, reason: updater.state.error || 'Couldn’t start the installer.' };
  // Quit; the installer waits for Strata to close, installs and reopens it.
  forceClose = true;
  setTimeout(() => app.quit(), 300);
  return { ok: true };
});

/** After an update attempt: did it go in? (Shown once, on the next start.) */
ipcMain.handle('update:result', async () => {
  let marker;
  try {
    marker = JSON.parse(await fs.readFile(updateMarker(), 'utf8'));
  } catch {
    return null;
  }
  await fs.rm(updateMarker(), { force: true }).catch(() => {});
  if (!marker?.to) return null;
  if (!isNewer({ version: marker.to, build: marker.toBuild || '' }, { version: pkg.version, build: pkg.buildStamp || '' })) return { ok: true, version: pkg.version };
  // Still on the old version: say why, from the installer's own log.
  let detail = '';
  try {
    const lines = (await fs.readFile(marker.log, 'utf8')).split(/\r?\n/).filter(Boolean);
    detail = lines.filter((l) => /error|abort|cancel|fail|denied/i.test(l)).slice(-3).join(' ') || lines.slice(-2).join(' ');
  } catch {
    detail = 'The installer didn’t run (the admin prompt may have been cancelled).';
  }
  return { ok: false, version: marker.to, detail: detail.slice(0, 400), log: marker.log };
});

function scheduleUpdateChecks() {
  if (!app.isPackaged) return; // no update checks while developing
  setTimeout(() => updater.check().catch(() => {}), 10_000);
  setInterval(() => updater.check().catch(() => {}), UPDATE_EVERY_MS);
}

if (process.platform === 'win32') app.setAppUserModelId('com.resrge.strata');

app.whenReady().then(() => {
  serveRenderer();
  loadShortcuts();
  buildMenu();
  createWindow();
  scheduleUpdateChecks();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
