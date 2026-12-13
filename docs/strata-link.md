# Strata Link

How Strata shares graphics with Metrr Studio and Cutline. Strata writes; the other apps watch and reload.

## Folder

`%APPDATA%\resrge-link\` — Electron's `app.getPath('appData')` + `resrge-link`, the same folder for every app of the same user.

## Files

For each linked graphic (id = a UUID):

- `<id>-<rev>.png` — the picture for revision `rev`: a normal PNG for a still image.
- `<id>-<rev>.apng` — the same, for an animation: an animated PNG, full color with soft transparency. FFmpeg reads it by its extension.
- `<id>.json` — the manifest, naming the current picture:

```json
{
  "version": 1,
  "id": "4f0c…",
  "name": "Starting Soon",
  "source": "strata",
  "target": "metrr",            // "metrr" | "cutline": which app it was sent to
  "file": "4f0c…-7.png",        // the current picture, in the same folder
  "rev": 7,                      // goes up by one every time Strata updates it
  "width": 1920, "height": 1080,
  "animated": false, "frames": 1, "durationMs": 0, "loop": true,
  "strataFile": "C:\\Users\\…\\Starting Soon.strata",   // null if the document was never saved
  "updated": "2026-12-13T14:02:11.000Z",
  "linked": true                 // false after "Stop linking": keep the last picture, expect no more changes
}
```

Each update is a **new file name**, so an app that caches by path (Metrr's engine keys sources by their settings, Cutline by media path) sees a new path and loads it fresh. Strata writes the picture first and the manifest second, each to a `.tmp` name renamed into place, so once a manifest names a file, that file is complete. It keeps the current picture and the one before it, and removes older ones about 10 seconds after an update.

## When Strata writes

- When the user sends it (File › Send to Metrr Studio / Send to Cutline).
- On every save of the document (mode "save"), or about a second after each change (mode "live").
- From File › Linked Graphics › Update now.

The links are stored in the `.strata` file (`header.links`), so they keep working after reopening the document.

## What the other apps do

1. Watch the folder (`fs.watch`, debounced) and read every `*.json`.
2. Offer the graphics as "Strata graphics" (the ones sent to that app first).
3. Remember the link `id` on the source / media item, along with the `rev` it shows.
4. When a manifest's `rev` goes up, point the source / media at the new `file`.
5. "Edit in Strata" opens `strataFile` with the system (Strata is registered for `.strata`).

Metrr Studio: a still is an Image source; an animation is a looping Media source (FFmpeg decodes APNG, alpha kept).
Cutline: a still imports as an image; an animation is converted once per revision to a VP9 WebM with alpha (Cutline's own format for see-through video) in its cache.
