# Strata

A layered image editor: an Electron UI on top of a C engine compiled to WebAssembly.

## Install (Windows)

Download `Strata-Setup-<version>-build<date>.exe` from the [releases](https://github.com/resrge/strata/releases) and run it. It installs into Program Files (Windows asks for admin), with Start menu and desktop shortcuts and an uninstaller (Settings › Apps). `.strata` files can open in Strata when double-clicked, and images and PSDs offer "Open with › Strata". If an older Strata (0.16.0 or earlier, installed per user) is on the PC, the installer removes it first so there's only one copy.

The installer isn't code-signed, so Windows SmartScreen may say "Windows protected your PC" the first time: click **More info › Run anyway**.

### Updates

Strata checks for a new release a few seconds after it starts and every 6 hours (or now with **Help › Check for Updates**). A new version downloads in the background; a green **Restart to update** button then appears at the top. Click it, save any changes when asked, and the installer runs quietly and reopens Strata. The download is checked against its SHA-256 before it runs. Updates come from the GitHub releases of `resrge/strata` (the repo must be public for this), with an optional second source (`updates.mirror` in `package.json`, a URL to a `latest.json`).

## Run it from source

```
npm install
npm start
```

`npm test` runs the engine tests in Node (no Electron needed).

## Features

**New in 0.21 — Smart Objects, Artboards, Export As, Type, Live Subathon**
- *Smart Objects* (Layer › Smart Objects, or Filter › Convert for Smart Filters): any layer, text, shape or whole group becomes a Smart Object.
  - Scale, rotate, skew, distort and warp it as often as you like — it's always redrawn from the original, so it never goes blurry. Image Size and canvas turns keep it sharp too.
  - Filters and adjustments on it become **Smart Filters**: listed under the layer, each with an eye, double-click to change, ✕ to remove.
  - **Edit Contents** (double-click the thumbnail) opens the inside in its own tab, layers and editable text included; Ctrl+S there updates it here.
  - **Replace Contents** puts a new photo in the same frame (fill, fit or same scale) — every linked copy updates; **New Smart Object via Copy** makes an independent one.
  - Saved in `.strata` files; PSD export writes them as Photoshop Smart Objects.
- *Artboards* (Layer › New Artboard): several sizes side by side in one document — YouTube thumbnail, Short / Reel 9:16, square post, Twitch panel and banner, X header, Discord banner or your own. **Copy the design** from another artboard and fit / fill it to the new size (text, shapes and Smart Objects stay sharp). Each artboard clips its own layers and has its own background (Layer › Artboard Options).
- *Export As* (Ctrl+Alt+Shift+W): PNG, JPG or WebP (AVIF where the system can encode it) with a quality slider, scale, a live preview and the real file size; every artboard at once into a folder. **Export as PDF**: one page per artboard, sized from the document's resolution.
- *PSD export* keeps pixels outside the canvas, artboards, Smart Objects and more text settings (tracking, leading, underline, caps, warp).
- *Type*:
  - A **Type** tab (and Type menu) with Character and Paragraph settings: font, size, leading, tracking, color, bold, italic, underline, strikethrough, all caps, alignment.
  - A **font picker** with live previews of every installed font, search, favorites ★ and recent fonts.
  - **Text styles** for thumbnails: Bold Outline, YouTube Pop, 3D Block, Gradient Fire, Neon, Chrome, Sticker, Gamer Green, Soft Shadow — the outline, shadow and glow are a layer style you can fine-tune.
  - **Gradient fill** and **3D block** (extrude) for the letters themselves.
  - **Warp Text**: Arc, Arch, Bulge, Flag, Wave, Rise, Fish, Squeeze, Inflate — the text stays editable.
  - **Type on a Path**: text follows a Pen path or a shape's outline; slide it along the path.
- *Live Subathon*: File › Send to Metrr Studio on a Subathon graphic now offers **Live Subathon** — Metrr Studio 0.23 draws the graphic itself with its live subathon timer and your sub, bit or follow count, ticking goals off as they're reached. Change goals, layout or style in Strata and it updates on stream.

**New in 0.20.1 — Subathon generator** (File › Subathon Graphic, or Home › Overlays & alerts)
- Type your goals one per line (`50 Face reveal`, `1k Tattoo`, `$500 Charity`), the current count and unit (subs, bits, $…), and pick a layout: Goal List, Goal Bar, Timer Card, How It Works, or a Full Overlay with all of them on a transparent 1920 × 1080.
- Five styles (Neon, Candy, Clean, Gamer, Cozy) plus your own accent color, with a live preview. Reached goals are ticked off, the next one is highlighted, and the bar fills toward it.
- Everything comes out as editable text and shape layers in one group. Run File › Subathon Graphic again on that document to change the count or goals: the group is rebuilt in place (one undo step) and your other layers stay. The settings are saved in the `.strata` file.
- Send it to Metrr Studio as a Live link and each update shows on stream straight away.

**New in 0.20 — on-device AI, brushes, pro color, settings**
- *AI (runs on this computer — no upload, no account; the models ship with the installer):*
  - Sharper Remove Background and Select Subject (IS-Net, looks at a 1024 px copy instead of 320 px).
  - Remove tool (J): paint over a person, wire, logo or text; when you let go it's filled in.
  - Edit › Fill › Content-Aware has a new **AI (fast)** method (MI-GAN), best for objects and people; Classic is still there for repeating texture.
  - Image › Upscale (AI): 2× or 4× with real added detail (Real-ESRGAN), into a new tab, with progress and Cancel.
  - Edit › Sky Replacement: finds the sky and puts a new one in (Clear Blue, Golden Hour, Sunset, Dusk, Night Stars, Overcast, or your own photo) as a group with an editable mask plus a Foreground Lighting layer that tints the scene to match.
- *Brushes:*
  - Brush presets in the options bar, with stroke previews: Hard/Soft Round, Airbrush, Inking Pen, Pencil, Marker, Chalk, Charcoal, Spatter, Watercolor Wash, Grass, Sparkles.
  - Pen pressure for size and/or opacity, and Smoothing for steady lines.
  - Mixer Brush (B): blends your color with the paint already there (Wet, Load, Mix).
  - Import Photoshop `.abr` brushes (sampled tips, versions 1, 2, 6 and 10) and save your own presets.
- *Pro color:*
  - Channels tab (Red, Green, Blue; Ctrl+2…5): view one channel, Ctrl-click to load it as a selection.
  - Select › Color Range: click colors in the preview (Shift adds, Alt removes) with Fuzziness, or pick Reds…Magentas, Highlights, Midtones, Shadows, Skin Tones.
  - View › Proof Colors (Ctrl+Alt+Y, approximate U.S. Web Coated SWOP) and Gamut Warning (Ctrl+Shift+Y).
  - Opens 16-bit PNGs and TIFFs (8/16-bit, uncompressed, LZW, ZIP, PackBits, tiled), brought into 8 bits with dithering. File › Export as TIFF (8 or 16-bit) and Export as 16-bit PNG.
  - Photos with a Display P3 / Adobe RGB profile are converted to sRGB (or left alone — Preferences › Color), and the status bar says which. PNG exports are tagged sRGB.
- *Learn & settings:*
  - Edit › Preferences (Ctrl+,): General, Interface, Performance, Color and Shortcuts.
  - Custom keyboard shortcuts for every menu command and tool, with conflict checks.
  - Workspaces (top-right, or Window › Workspace): Essentials, Photography, Painting, Streamer, or save your own.
  - A short first-run tour (Help › Take the Tour) and a tip the first time you use each tool.
  - Help › Report a Problem: fills in a GitHub issue with version, system and the recent log (no pictures; user names taken out of paths).

**Speed**
- The engine runs on every CPU core: full recomposites (opening files, changing a group or adjustment layer, zooming out on big images) and Gaussian Blur / Unsharp Mask are split across worker threads that share the engine's memory. The status bar shows how many threads are in use.
- Threaded and single-threaded results are bit-for-bit identical (the tests check this), and small updates such as brush strokes stay on the main thread where they're quickest.
- The blur's vertical pass now reads memory row by row, which makes it about 20% faster even on one thread.

**Photoshop files**
- Open `.psd` files: groups, pixel layers with their positions, names, visibility, opacity, blend modes, layer masks, text layers (editable when the font maps), drop shadow / outer glow / stroke / color overlay, and Brightness/Contrast, Levels, Curves, Hue/Saturation and Invert adjustment layers. Anything unsupported is reported when the file opens.
- File > Export as PSD writes the same things back, including real Photoshop type layers and layer effects, plus a flattened preview.
- Uses [ag-psd](https://github.com/Agamnentzar/ag-psd) (MIT, `renderer/vendor/`).

**Canvas**
- Crop tool (C): drag the area (it can go past the canvas to add space), adjust with handles, Enter to crop. Hold Shift for a square, or pick a ratio on the options bar (Original, 1:1, 4:3, 3:2, 16:9, 9:16, 4:5 and more); handles keep the ratio. A crop applies to every layer, so every animation frame.
- Image Size warns when unticking Constrain proportions would stretch or squish the image.
- Image > Canvas Size (with anchor and a fill color for the new area), Image Size (smooth resampling; text and styles scale too), Crop to Selection, Image Rotation (90° / 180° / flip).
- All of it is undoable, and undo works across size changes.

**Home screen and templates** (File › Home, Ctrl+Alt+H)
- Shown when Strata starts (untick "Show Home when Strata starts" to skip it) and when the last document is closed: New, Open, New from Clipboard, quick sizes, your recent files with previews, and templates.
- Templates are built from real layers — text you retype with the Type tool, shape layers you recolor, gradient backgrounds — so they're quick to make your own. Stream screens (Starting Soon, Be Right Back, Stream Ending, Offline), overlays (webcam frame, alert box, lower third), channel art (Twitch panel, YouTube thumbnail, profile banner, square post, 9:16 clip cover) and blank emote / badge / Discord emoji and sticker canvases that remember what they're for in Export for Stream.

**Documents and tabs**
- Several documents open at once, one tab each, above the canvas. Each has its own layers, undo history and zoom. Ctrl+Tab / Ctrl+Shift+Tab switch, Ctrl+W closes, middle-click a tab closes it, drag tabs to reorder, right-click for Close Others / Close All / Duplicate. Dropping an image on the tab bar opens it as a new document (drop it on the canvas to add it as a layer). Opening a file that's already open switches to it.
- Autosave for crash recovery: unsaved documents are copied to Strata's recovery folder about 30 seconds after they change (Preferences › General sets how often, or turns it off). If Strata or Windows goes down, the Home screen offers them back next time (Restore / Discard). Closing normally removes the copies.
- The canvas stays centered when the window is resized, maximized or snapped; in "fit on screen" it refits.
- New, Open (images or `.strata` projects), Place Image as Layer (or drag and drop), Save / Save As (`.strata`), Export PNG.
- `.strata` keeps every layer, name, blend mode, opacity, visibility, layer mask, editable text, layer style, group and adjustment layer. It's gzip-compressed and stores only non-empty tiles.
- Asks to save unsaved changes when you close a document, and for each unsaved tab when you close the window. Saves go to a temp file first, so a failed save never damages the old file.

**Cutting & background removal**
- Layer › Remove Background (Ctrl+Alt+Shift+K), also a Quick Action: an AI model that runs on this computer (no upload, no account) finds the subject, its edges are sharpened against the full-size image, and the background is hidden with a layer mask you can touch up. Select › Subject uses the same model to make a selection.
- Edit: Cut, Copy, Copy Merged, Paste, Paste in Place. Works with the system clipboard: screenshots, images copied in a browser or another app, and image files copied in File Explorer paste straight in. File > New from Clipboard (Ctrl+Alt+N) opens one as a new document. Images bigger than the canvas are scaled to fit.
- Layer via Copy (Ctrl+J) and Layer via Cut (Ctrl+Shift+J) put the selected pixels on their own layer.
- Magic Eraser (Shift+E): click a color to erase it and everything similar connected to it, e.g. a flat background. Anti-aliased edges.
- Layer > Matting: Defringe (recolors the dark or light rim a cut-out keeps), Remove Black Matte, Remove White Matte.

**Layer masks** (non-destructive background removal)
- Add with the mask button in the Layers panel (reveals the selection if there is one; Alt-click hides it) or Layer > Layer Mask: Reveal All, Hide All, Reveal Selection, Hide Selection.
- Typical flow: Magic Wand the background → Layer > Layer Mask > Hide Selection. Nothing is deleted; paint white on the mask to bring pixels back.
- Click the mask thumbnail to edit the mask: Brush paints (black hides, white reveals; D sets white/black), Eraser paints the background color, Blur tool softens edges, Delete hides the selection, Ctrl+I inverts, Filter > Gaussian Blur feathers the whole mask.
- Shift-click the thumbnail to disable, Alt-click (or `\`) to view the mask, Ctrl-click to load it as a selection. Apply or Delete from Layer > Layer Mask.
- Masks move with the Move tool and Free Transform, and are saved in `.strata` files.

**Gradient tool** (Shift+G, toggles with the Paint Bucket)
- Linear, Radial, Angle, Reflected and Diamond; Foreground→Background, Foreground→Transparent or Black→White; opacity, reverse and dither (no banding).
- Drag to draw; Shift snaps to 45°. On a layer mask it makes a smooth fade. Stays inside the selection.

**Actions & Batch** (Actions tab, File › Automate)
- Record what you do and play it back on other images: New Action starts recording; press Stop when done. Play runs the selected action (or from the selected step). Steps can be switched off with their checkbox or deleted.
- What records: adjustments and filters with their settings, Image Size (proportional sizes adapt to each image), Canvas Size, rotate / flip / crop to selection, layer commands (new, duplicate, delete, merge, flatten, group), opacity and blend mode, fills, selection commands (All, Inverse, Subject, Feather, Expand, Contract, Refine Edge), masks and new adjustment layers. Painting strokes aren't recorded.
- Comes with three examples: Soft Glow, Black & White Punchy, Resize to 1600 px Wide. Actions are kept between sessions; File › Automate › Save / Load Actions shares them as `.strata-actions` files.
- Batch (File › Automate › Batch, or the Batch button): pick an action, the files, an output folder and a format (PNG, JPEG, PSD or Strata project) — each file is opened, processed and saved. Originals are never changed, and existing files are never overwritten.

**Pen & Paths** (P, A)
- Pen (P): click for corner points, drag for smooth curves, click the first point to close; Enter or Esc ends an open path. Click a segment to add a point, a point to delete it, Alt-click a point to turn a curve into a corner (or Alt-drag to pull new handles). Shift snaps to 45°; Ctrl-drag edits points without switching tools.
- Direct Selection (A): drag points and handles (curves stay smooth; Alt-drag a handle to break them), drag a segment to move that part, Delete removes the selected point. Clicking a shape layer picks it.
- Paths panel: the Pen draws into the Work Path (double-click it to save it under a name). Buttons fill the path with the foreground color, stroke it with the Brush, load it as a selection (Ctrl+Enter, or Ctrl-click the path), make a work path from the selection, add or delete paths.
- The Pen's Shape layer mode draws a new shape layer instead of a path.

**Shape layers** (U: Rectangle, Rounded Rectangle, Ellipse, Polygon / Star, Line)
- Drag to draw; Shift for squares and circles, Alt from the center. Fill and stroke colors and stroke width in the options bar; with a shape layer selected, changing them restyles it.
- Shapes stay vector: edit their outline with Direct Selection, move them with the Move tool, resize the image — they stay crisp and editable, and they're saved that way in `.strata` files. Painting, filters or Free Transform turn them into pixels (Layer > Rasterize Type / Shape does it by hand). In PSD exports they're pixel layers.

**Type tool** (T)
- Click to type straight onto the canvas; Enter for new lines; Ctrl+Enter, Esc or clicking elsewhere finishes.
- Text layers stay editable: click the text (or double-click the layer thumbnail) to edit. Font, size, bold, italic, alignment and color in the options bar.
- Moving a text layer keeps it editable; painting, filters or transforms convert it to pixels (one undoable step). Layer > Rasterize Type does it by hand.
- Text stays editable in saved `.strata` files.

**Merging**
- Layer > Merge Down (Ctrl+E): the active layer into the one below. The lower layer keeps its name, opacity and blend mode; the upper layer's blend mode, opacity, mask and style are baked in.
- With a group selected, Ctrl+E merges the whole group into one layer (keeping the group's opacity and blend mode).
- Layer > Merge Visible (Ctrl+Shift+E): all visible layers into one; hidden layers stay as they are.
- Layer > Flatten Image: everything visible onto a white Background layer; hidden layers are discarded.
- Merges bake masks, styles and adjustment layers into pixels, and all of them are undoable.

**Layer groups**
- Folders in the Layers panel: New Group (folder button), Group Layers (Ctrl+G), Ungroup (Ctrl+Shift+G). Collapse/expand with the arrow; drag layers onto a group to put them inside, or above/below to take them out; the up/down buttons step in and out of groups too.
- Groups have their own visibility, opacity, blend mode and mask. The default blend mode is Pass Through (like Photoshop); any other mode composites the group as one image first.
- The Move tool moves a whole group; duplicating a group duplicates everything in it.

**Adjustment layers** (half-circle button or Layer > New Adjustment Layer)
- Brightness/Contrast, Levels, Curves, Hue/Saturation and Invert as layers: non-destructive, they change everything below them (or only inside their group, unless the group is Pass Through).
- Each comes with a mask — paint black to keep the adjustment off an area. Double-click its icon to change the settings; opacity fades it.

**Layer styles** (fx button, double-click a layer, or Layer > Layer Style…)
- Drop Shadow (color, opacity, angle, distance, spread, size), Outer Glow, Stroke (outside / center / inside, rounded corners) and Color Overlay.
- Non-destructive and live: they follow the layer's pixels, mask and text as you edit, move with the layer, and are saved in `.strata` files. Layer > Clear Layer Style removes them.

**Free Transform** (Ctrl+T)
- Scale, rotate and move the layer, or only the selected pixels. Corners keep proportions (Shift frees them), Alt scales from the center, Shift snaps rotation to 15°.
- Live preview; type exact W/H/angle in the options bar; Enter applies, Esc cancels.
- Modes (right-click, the options bar, or Edit > Transform): Scale, Rotate, Skew, Distort, Perspective and Warp. Ctrl-drag a corner to distort, Ctrl+Shift-drag a side to skew, Ctrl+Alt+Shift-drag a corner for perspective, as in Photoshop.
- Warp: a 4×4 grid of points with handles. Drag the points, the corner handles, or the image itself. Styles: Arc, Arch, Bulge, Flag, Wave, Rise, Squeeze, Inflate, with a Bend amount.
- Rotate 180° / 90°, Flip Horizontal / Vertical while transforming, or straight from Edit > Transform to apply them to the layer at once.

**Rulers, guides and grid** (View menu)
- Rulers (Ctrl+R) in pixels, inches, centimeters, millimeters, points or percent — right-click a ruler to switch. The document's resolution (for inches and cm) is set in View > Rulers, Guides & Grid and saved with the document.
- Guides: drag one out of a ruler (Alt switches direction, Shift snaps to the ruler's ticks). With the Move tool drag a guide to move it, drag it off the canvas to delete it, double-click it to type a position; right-click it for more. New Guide, New Guide Layout (columns, rows, gutters, margins), New Guides From Layer, Lock Guides, Clear Guides. Guides are saved with the document and undoable.
- Grid (Ctrl+'): spacing, subdivisions and color in View > Rulers, Guides & Grid.

**Snapping and smart guides**
- Moving layers or selections, drawing marquees, crop boxes and shapes, placing pen points and dragging transform handles all snap to guides, the grid, the canvas edges and center, other layers' edges and centers, and the selection.
- Smart guides: pink lines show what something lined up with while you drag.
- View > Snap (Ctrl+Shift+;) turns snapping off; View > Snap To picks what to snap to.

**Pixels outside the canvas**
- Layers keep what's moved, nudged or transformed past the canvas edge, and drag it back into view later. Rotating, resizing and changing the canvas carry it along.
- Crop has a "Delete cropped pixels" option: turn it off to keep what's cut away on the layers.
- Image > Reveal All grows the canvas to show everything. Saved in `.strata` files.

**Animate** (Layer › Animate, or Animate… on the timeline)
- One click turns the selected layer into an animation: Bounce, Shake, Spin, Pulse, Wiggle, Jelly, Float or Pop in, with a live preview, a strength slider, frame count and frame time. "Keep inside the canvas" shrinks the motion if it would go off the edge (handy for emotes).
- Custom Motion: set where it starts and ends — position, size, angle and opacity — pick the easing (ease in/out, overshoot, bounce…) and ping-pong, and Strata makes the frames in between.
- Works with layer masks, so Remove Background then Bounce makes an animated emote from a photo. Every frame is its own layer; the original stays, hidden; one undo removes it all.
- Onion skin (the button on the timeline, or View › Onion Skin): the frames before and after show faintly while you draw.

**Send to Metrr Studio / Cutline** (File menu)
- Sends the document (every frame, if it's animated) to Metrr Studio as a source, or to Cutline as media. It stays linked: it updates there every time you save here, or a moment after every change in Live mode. File › Linked Graphics… updates, switches or stops links. The links are saved in the .strata file. In Metrr and Cutline, right-click it → Edit in Strata. (How it works: docs/strata-link.md.)

**Find anything**
- Help › Search Commands (Ctrl+K): type a few letters of any menu command, tool, animation or template and press Enter.
- Help › Keyboard Shortcuts (Ctrl+/): every shortcut on one page, with a filter.

**Animation, Twitch emotes and Discord stickers**
- Timeline (View › Timeline, Ctrl+Alt+K): frame animation like Photoshop's. Each frame picks which layers show and how long it stays up; play it, step through, duplicate, delete, reorder (right-click a frame), reverse, set one frame's delay or all of them (in seconds or fps). Make Frames From Layers turns each layer into a frame.
- Open an animated GIF, WebP or PNG and each frame becomes a layer, with its timing kept. Animations are saved in `.strata` files and undo like any other edit.
- File › Save Animated GIF: one shared palette (up to 256 colors), optional dithering, looping, and frames that store only what changed, so files stay small.
- New Document › Stream presets: Twitch emote (448 px), animated emote (224 px, with a timeline), sub badge (288 px), Twitch panel, overlay. Emote and badge presets start transparent.
- File › Export for Stream (Ctrl+Alt+T), also on the timeline. **Twitch** tab: pick emote, animated emote or sub badge, and manual (three sizes) or auto-resize (one file). It resizes cleanly (sharpening the small sizes if you like), pads to a square, keeps animated emotes to 60 frames, and picks the most colors that fit the size limit. You see each size playing at real size in a dark and a light chat line, and a checklist before saving: square, format, sizes, file size against Twitch's limit (1 MB, 512 KB per size for manual animated, 25 KB for badges), frame count, frame timing (GIF steps are 0.01 s, and browsers slow anything under 0.02 s), the loop's length and speed, rapid flashing (more than 3 a second), and a solid background. Files are saved into a folder you pick, named like `name_112.png`.
- **YouTube** (channel emoji, 480 px PNG under 1 MB, 3–10 letter names), **Kick** (500 px PNG or GIF under 1 MB), **7TV** (PNG, or full-color animated PNG, under 7 MB) and **BetterTTV** (112 px PNG or GIF under 1 MB) tabs too.
- **Discord** tab in the same dialog: emoji (128 px PNG, or GIF when animated, under 256 KB) and stickers (exactly 320 × 320, PNG, or APNG when animated, under 512 KB). Checks include the 60 fps sticker limit, with a one-click "Limit to 60 fps" that merges the quickest frames while keeping the loop's length, and the emoji name Discord takes from the file name (2–32 letters, numbers or underscores). Previews show the emoji inline and jumbo, and the sticker at chat size, on Discord's dark and light themes.
- File › Save Animated PNG (APNG): full color with soft transparency, or a palette for smaller files. Frames store only the area that changed.
- Frame delays go down to 0.01 s; when saving a GIF (0.02 s floor) or a Discord sticker (60 fps), quicker frames are merged so the loop keeps its length.
- New Document › Stream presets also include Discord emoji (512 px) and Discord sticker (320 px, with a timeline).
- Image › Trim to Content (All Frames) (Ctrl+Alt+X): crops away the empty space around the artwork using what appears in any frame, as a square (or tight, 16:9, 4:3, 9:16) with padding. One step to make a wide animated GIF into a square emote without squishing it.

**Right-click menus**
- Canvas: depends on the tool. Painting tools get Size and Hardness sliders; the Move tool lists the layers under the pointer so you can pick one; the Eyedropper sets or copies the color (HEX or rgb); the Pen offers Make Selection / Fill / Stroke Path; selection tools offer Deselect, Inverse, Feather, Refine Edge, Make Work Path, Layer via Copy / Cut. Every menu also has Undo / Redo, Free Transform and Transform, Fill, Stroke, Cut / Copy / Paste.
- While transforming: every transform mode, warp styles, rotate / flip, Apply, Cancel.
- Layers panel: rename, Blending Options, show / hide, duplicate, delete, group, rasterize, mask commands, Copy / Paste / Clear Layer Style, Merge Down / Visible, Flatten. Right-click the thumbnail for Select Pixels (also Ctrl-click; Shift adds, Alt subtracts); right-click a mask for the mask commands.
- Paths panel: Make Selection, Fill, Stroke, Save / Rename, Delete. Text fields: Cut, Copy, Paste, Select All.

**Fill and Stroke** (Edit menu)
- Fill (Shift+F5): Foreground, Background, any color, 50% gray, black, white, with blend mode, opacity and Preserve Transparency.
- Content-Aware Fill: select something (with a little margin) and choose Content-Aware: it's replaced with texture from the rest of the image so it looks like it was never there.
- Stroke: draws a line of any width inside, centered on or outside the selection's edge, with color, blend mode and opacity.
- Both can be recorded in actions.

**Smart selections**
- Quick Selection (W, grouped with the Magic Wand): paint over what you want and the selection grows out to its edges. Keep painting to add; Alt-paint removes. [ ] change the brush size.
- Select > Subject (or the Select Subject button on the Quick Selection and Magic Wand options bar): picks out the main subject automatically with an on-device AI model (IS-Net), then snaps the edge to the full-size image. If the model can't load, it falls back to the older color-and-contrast method.
- Select > Refine Edge… (Ctrl+Alt+R): pulls a rough selection onto the real edges nearby, with Radius, Contrast and Shift Edge, and a live preview.

**Selections** (painting, fills, adjustments, filters and Clear all stay inside them)
- Rectangular & Elliptical Marquee (M, Shift+M), Lasso & Polygonal Lasso (L, Shift+L), Magic Wand (W).
- New / Add (Shift) / Subtract (Alt) / Intersect (Shift+Alt); Shift while dragging = square/circle, Alt = from the center.
- Feather option on marquee and lasso tools; Select menu: All, Deselect, Inverse, Feather, Expand, Contract.
- Anti-aliased edges, animated marching ants, full undo.
- Paint Bucket (G) has Anti-alias on by default: the fill blends into the soft edge of brush outlines instead of leaving a light seam inside the line.

**Tools** (grouped tools: right-click or press-and-hold a toolbar button, or Shift+its key, to switch)
- Move (V): drags the layer, or only the selected pixels. Arrow keys nudge (Shift ×10).
- Brush (B), Eraser (E), Blur / Sharpen / Smudge (R), Dodge / Burn (O), Paint Bucket (G), Gradient (Shift+G), Type (T), Eyedropper (I), Hand (H), Zoom (Z).
- Blur tool: paint over pixels to soften them, e.g. jagged cut-out edges. Works on transparent edges too, without dark fringes. Strength 1–100% (number keys set it).

**Looks & Effects** (the button at the top left, or Filter › Looks & Effects Gallery, Ctrl+Shift+F)
- A side panel with live previews of your own image. Pick one, set the Intensity, Apply.
- Quick Actions (one click, one undo): Auto Enhance, Remove Background (a layer mask you can touch up), Blur Background, Color Splash, Brighten Shadows, Add Vignette, Make Square.
- 21 Looks — Vivid, Pop, Warm Glow, Cool Breeze, Golden Hour, Cinematic (teal & orange), Film Fade, Matte, Vintage, Instant, Cross Process, Bleach Bypass, Moody, Pastel, Lomo, Duotones, Sepia, Classic B&W, Noir, Soft B&W. They're added as adjustment layers, so you can hide them, lower their opacity, mask them or change the look later (double-click).
- 21 Effects — Vignette, Soft Glow, Dreamy, HDR Detail, Tilt-Shift, Center Focus, Zoom Burst, Oil Painting, Watercolor, Cartoon, Pencil Sketch, Color Pencil, Pop Art, Neon Edges, Stained Glass, Pixel Art, Glitch, Chromatic, Film Grain, VHS, Poster Duotone.
- Load Color Lookup (.cube): use LUTs from photographers, film emulations or video grading as adjustment layers.
- Effects and looks are recordable in Actions, so you can batch them.

**Image adjustments**
- Brightness/Contrast, Levels (with histogram), Curves (Ctrl+M: drag points, per-channel, histogram behind the curve), Hue/Saturation, Vibrance, Exposure, Color Balance (Ctrl+B), Black & White (Alt+Shift+Ctrl+B, with tint), Photo Filter, Gradient Map, Invert, Posterize, Threshold, Desaturate — all of them also as adjustment layers.
- Auto Tone (Shift+Ctrl+L), Auto Contrast (Alt+Shift+Ctrl+L), Auto Color (Shift+Ctrl+B).

**Filters** (all respect the selection, run on every CPU core, and dialogs have a live preview)
- Blur: Blur, Blur More, Box Blur, Gaussian Blur, Motion Blur, Radial Blur (spin / zoom, movable center), Surface Blur.
- Distort: Pinch, Polar Coordinates (both ways), Ripple, Spherize (normal / horizontal / vertical), Twirl, Wave.
- Noise: Add Noise (uniform / Gaussian, monochromatic), Despeckle, Dust & Scratches, Median.
- Pixelate: Color Halftone, Crystallize, Mosaic.
- Render: Clouds and Difference Clouds (from the foreground and background colors).
- Sharpen: Sharpen, Sharpen More, Unsharp Mask.
- Stylize: Emboss, Find Edges, Solarize.
- Other: High Pass, Maximum, Minimum, Offset (wrap around, repeat edges or transparent).
- Filter > Last Filter (Ctrl+F) runs the last filter again with the same settings; Ctrl+Alt+F reopens its dialog.

**Retouching**
- Spot Healing Brush (J): paint over a blemish, speck or small object; Strata looks around it for the best-matching patch and blends it in so color and lighting match.
- Healing Brush (Shift+J): Alt-click a clean area, then paint over the flaw. The texture comes from the source; color and light come from around the flaw.
- Patch (Shift+J): draw around the problem (or use any selection), then drag the selection onto a clean area. The selection is healed from where you drop it.
- Red Eye (Shift+J): click a red pupil. Pupil size and darken amount in the options bar.
- Clone Stamp (S): Alt-click the source, then paint to copy it exactly. Aligned keeps the same offset between strokes; a crosshair shows where it's copying from.
- All of them can sample the current layer or all layers, and they read the image as it was when the stroke began, so painting over your own source never smears.

**Layers & history**
- 18 blend modes, opacity, visibility, reorder, duplicate, rename, thumbnails.
- History panel: click any step to jump there.

## Known limits

- Animation frames switch layers on and off; motion (Layer › Animate) is made as one layer per frame rather than keyframes you can adjust afterwards. Saving animation is GIF only (WebP and APNG open but don't save).
- GIF has no partial transparency: soft edges on transparent emotes become solid or clear. Twitch's own converter does the same.

- Pixels outside the canvas are kept for pixel layers (not text or shape layers, which redraw from their outlines). A selection moved past the edge is still cut off, layer masks aren't kept outside the canvas, and merging layers can drop hidden pixels. PSD export leaves them out.
- A warp transforms a layer mask only inside the layer's content; the rest of the mask is reset.
- Content-Aware Fill works from the area around the selection (about one and a half times its size) and runs on one thread: a large selection on a big photo can take several seconds.
- The transform preview ignores the layer's blend mode and draws above higher layers until applied.
- Moving or transforming only selected pixels doesn't move the layer mask with them.
- Surface Blur and big-radius Median slow down on very large images (a 6-megapixel photo takes about a second on two cores); the preview waits until you stop dragging.
- Remove Background and Select Subject look at a 1024 × 1024 copy of the image: single hair strands on big photos can still come out soft. Touch up the mask with a brush, or use Select › Refine Edge.
- The Remove tool and AI Content-Aware Fill work at 512 × 512 around the hole: removing something very large from a big photo comes out softer than the rest. Remove big things in a few smaller strokes.
- Upscale (AI) takes images up to 2048 px on the long side; it runs on the CPU, so a 1000 × 1000 image takes about half a minute.
- Sky Replacement looks for a smooth sky joined to the top edge; busy skies (dense trees against sky, fences) may need the Sky mask painted.
- Strata edits in 8 bits per channel. 16-bit files open (dithered) and export, but editing is 8-bit; CMYK proofing is an approximation, not an ICC conversion.
- Custom shortcuts for commands that also work in text boxes (Undo, Copy, Paste…) can't be changed.
- The AI models make the installer about 100 MB bigger.
- Smart Filters on a Smart Object run on its pixels on the canvas: after Image Size, a filtered Smart Object keeps its resampled pixels until it's transformed or edited again.
- Edit Contents updates the original document when you switch back to its tab (not while you're still in the contents tab).
- Text on a path shows straight while you type; 3D block isn't drawn along a path. Gradient, 3D block and path text go into PSD files as pixels (Photoshop has no matching text setting).
- AVIF export depends on the system's encoder; it's greyed out where it isn't available.
- Artboards are laid out left to right; moving or resizing an artboard after it's made isn't supported yet.
- Each open document has its own engine, so many big documents at once use a lot of memory.
- Moving selected pixels leaves a transparent hole, even on the Background layer (Photoshop fills it with the background color).
- Merging a Pass Through group composites it on its own, so blend modes and adjustments inside it stop affecting the layers below (Photoshop does the same; Strata warns you).
- PSD export leaves out Looks, Color Lookup, Color Balance, Photo Filter and Gradient Map adjustment layers (Photoshop stores those differently); it says so when it happens. Vibrance, Exposure, Black & White, Posterize and Threshold layers are exported.
- Export as PNG moved to Ctrl+Alt+Shift+W (Ctrl+Shift+E is Merge Visible, as in Photoshop).
- Multithreading needs a cross-origin isolated page. The Electron app always is (it serves the UI from its own `strata://` protocol with COOP/COEP headers); opened in a plain browser without those headers it falls back to one thread. Add `?threads=1` to the URL to force one thread.

## Building the installer and publishing a release

On Windows, with [Node.js](https://nodejs.org) 22+ and [Inno Setup](https://jrsoftware.org/isdl.php) 6 or 7 installed:

```powershell
.\build-installer.cmd                                   # or double-click it
.\build-installer.ps1 -Publish -Notes "What's new..."    # build and create the GitHub release (needs gh, logged in)
```

It stamps today's date as the build (`buildStamp` in `package.json`), runs the tests, packages the app with electron-builder, sets the exe's icon and version (`scripts/set-exe-info.mjs`), compiles `installer/Strata.iss`, and writes `latest.json` (version, build, download URL, SHA-256, notes). Both land in `installer\Output\`. With `-Publish` they're attached to the GitHub release `v<version>` on `resrge/strata` (an existing release with the same version gets the new build). Other options: `-KeepBuild`, `-Clean`, `-SkipTests`, `-Iscc <path to ISCC.exe>`.

To release a new version: bump `version` in `package.json`, commit and push, then run `.\build-installer.ps1 -Publish -Notes "..."`. Installed copies pick it up within 6 hours.

`npm run pack` makes just the unpacked app (`dist\win-unpacked`) without an installer.

## Rebuilding the engine

`renderer/strata.wasm` (single-threaded) and `renderer/strata-mt.wasm` (shared memory, for worker threads) are prebuilt from the same source. To rebuild after editing `engine/strata.c` you need clang + wasm-ld (LLVM 15+):

```
npm run build:engine
```

On Windows that's easiest from Git Bash or WSL with LLVM installed.
