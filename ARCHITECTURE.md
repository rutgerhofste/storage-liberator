# Architecture

## Goal of v1 (done when)

A working viewer, tested on a real home folder of about 2 million files:

- scan streams into the UI, so the treemap shows coarse blocks within a second and sharpens as the walk goes deeper;
- treemap, folder tree, file-type panel and inspector stay in sync;
- search, filters and sorting work across the whole scan;
- one container on localhost, read-only, no outbound network;
- an export for AI assistants with names, sizes, types and dates only.

## Shape

```
host folder ──(read-only mount)──▶ scanner ──▶ in-memory tree ──▶ HTTP API ──▶ browser (localhost)
                                    workers      atomic sizes       JSON          canvas treemap
```

One Go binary. It serves the UI from `web/static` via `go:embed` and a JSON API under `/api`. Standard library only.

## Scanner (`internal/scan`)

- A FIFO work queue of directories and `4 × CPU` workers. FIFO makes the walk breadth-first, so every top-level folder starts growing early; that is what makes the first treemap frames useful.
- Each worker reads one directory with `ReadDir` (unsorted) and `lstat`s its entries. Sizes are allocated blocks × 512, like `du`. Symlinks are not followed. Hard links are counted once per `(dev, inode)`.
- Sizes and file counts are `atomic.Int64` on each node. When a directory is read, its total is added to every ancestor, so folder sizes are always "what has been seen so far" and can be read at any moment without locks.
- A directory's children slice is published once, before an atomic `listed` flag is set. Readers only touch children after seeing the flag.
- `Lookup` walks the in-memory tree only, so API paths can never reach the filesystem, and `..` is rejected.
- Excluded paths (default `Library/CloudStorage`) appear as empty folders and are never opened.

Measured: 2.1 M files and 277 k folders in 25 s natively on an M-series Mac; about 175 bytes of heap per node (415 MB for 2.36 M nodes).

## API (`internal/api`)

- The UI polls `/api/status` and `/api/tree` every second while a scan runs. Polling instead of a socket keeps the server stateless and needs no dependency; one tree request takes about 0.1 s on 2 M files.
- `/api/tree` prunes by size: nothing smaller than `total / cells` is sent, and what is cut away becomes one "small items" tile per folder. The payload is bounded by screen area (about 25 k nodes, 1.4 MB for a full-screen map), not by file count.
- `/api/search` and `/api/export` walk the subtree with a min-heap of the N largest matches, so memory stays O(N).
- File categories live in `kinds.go` and are served to the UI, so server filters and UI colors cannot drift apart.

## UI (`web/static`)

Plain HTML, CSS and JavaScript, no build step.

- `treemap.js`: squarified layout (Bruls, Huizing, van Wijk) and cushion shading (van Wijk & van de Wetering). Shading is computed per pixel into one `ImageData` buffer, so render cost depends on canvas size, not tile count. Hover, selection and filter dimming are drawn on a second canvas on top, so they never trigger a re-render of the shading.
- `app.js`: state, polling, the virtualized folder tree, results list, file-type panel, inspector and keyboard shortcuts.
- Colors and type come from the Pantalytics brand tokens (dark teal ground, lavender accent, Murecho), without any logo or name. Light and dark follow the OS.

## Docker on macOS

Docker Desktop shares host folders with its Linux VM over a file-sharing layer. Every `lstat` crosses it, so a 2 M-file home scan took 7 min 19 s in Docker against 25 s natively, and more workers do not help (11.5 s at 16 and at 64 workers on a 250 k-file folder, against 1.4 s natively). So the README splits the routes: the binary on a Mac, Docker on Linux, servers and NAS, where the container runs at native speed.

## Out of scope

- Deleting, moving or renaming files. This is a viewer.
- Cloud or network storage clients. Mount what you want to scan.
- Watching the filesystem for changes. Rescan instead.
