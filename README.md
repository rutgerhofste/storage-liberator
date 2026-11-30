# Storage Liberator

A disk-space visualizer in the spirit of Disk Inventory X: a cushion treemap where every tile is a file, sized by bytes and colored by type, next to a sortable folder tree, search and filters. It runs in one small container and opens in your browser on localhost.

The treemap starts drawing within a second and fills in while the scan runs: big folders appear first as coarse blocks, details arrive as the walk goes deeper.

## Run it

```bash
docker compose up --build
```

Then open <http://localhost:8080>. The compose file mounts your home folder read-only at `/scan` and binds the UI to `127.0.0.1` only.

Without compose:

```bash
docker build -t storage-liberator .
docker run --rm --read-only -p 127.0.0.1:8080:8080 \
  -e HOST_ROOT="$HOME" -v "$HOME:/scan:ro" storage-liberator
```

`HOST_ROOT` tells the UI where `/scan` lives on your machine, so copied paths and "Show in Finder" point at real paths.

### Faster on a Mac: run the binary directly

Docker on macOS reads the mounted folder through a VM file share, which is the bottleneck, not the scanner. Measured on one MacBook (M-series, 2.1 million files):

| How | Scan time |
|---|---|
| Native binary | 25 s |
| Docker Desktop | 7 min 19 s |

```bash
go build -o storage-liberator ./cmd/server
./storage-liberator --root "$HOME"      # UI on http://127.0.0.1:8080
```

On Linux (servers, NAS) Docker has no such penalty.

## What you get

- **Treemap**: squarified layout with cushion shading, rendered per pixel on a canvas. Hover for details, click to select, double-click to zoom into a folder, Backspace to go up.
- **Folder tree**: the classic list next to the map, with size, share of parent, file count and date. Sort by any column. Selecting a tile reveals it in the tree and the other way round.
- **Search and filters**: name search, file type, minimum size, "untouched for 30 days / 1 year / 3 years", files only. Matches light up in the treemap; the rest dims. Results list the largest matches first.
- **File types**: totals per category and per extension. Click a category to filter.
- **Show in Finder / Copy path**: a browser cannot open Finder, so this copies an `open -R '<path>'` command to paste in Terminal.
- **Copy for AI**: copies the largest items as plain text (path, size, type, date) for an assistant to advise on what can go. File contents are never read, so they can never be shared.

## Privacy and safety

- Read-only. The scanner only lists directories and reads metadata; it never opens a file's contents and has no code path that writes, moves or deletes.
- No network calls out. No telemetry, no fonts or scripts from CDNs.
- The UI listens on localhost only.
- Cloud-drive folders under `Library/CloudStorage` (Google Drive, OneDrive, Dropbox) are skipped by default, because walking them makes macOS ask for permission per provider and may wake the sync clients. Change with `EXCLUDE` (comma-separated paths under the root, empty to scan everything).
- Folders the process may not read are counted as "unreadable" in the status bar. On a Mac, give Docker Desktop (or your terminal, for the native binary) Full Disk Access to include Photos, Mail and similar protected folders.

## API

All JSON unless noted. `path` is relative to the scan root, e.g. `/Documents`.

| Endpoint | What |
|---|---|
| `GET /api/status` | Scan progress, totals, heap use |
| `POST /api/rescan` | Start a new scan when the last one is done |
| `GET /api/tree?path=&cells=` | Subtree pruned to what fits `cells` tiles; cut-off items merge into one "small items" tile per folder |
| `GET /api/children?path=&sort=` | Direct children, sorted by `size`, `name`, `files` or `mtime` (prefix `-` to reverse) |
| `GET /api/search?path=&q=&kind=&min=&olderDays=&type=files&limit=` | Largest matching files and folders |
| `GET /api/kinds?path=` | Bytes and counts per extension |
| `GET /api/export?...` | Plain-text list for an AI assistant; same filters as search |
| `GET /api/categories` | File categories and colors |

## Development

```bash
go test -race ./...
go run ./cmd/server --root ~/some/folder
```

The UI is plain HTML, CSS and JavaScript in `web/static`, embedded into the binary. There is no frontend build step.

See [ARCHITECTURE.md](ARCHITECTURE.md) for how it fits together.
