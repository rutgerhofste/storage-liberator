# Architecture

## High-level

```
┌─────────────────────────────────────────────────────────────┐
│                    Docker container                         │
│                                                             │
│   ┌──────────────────┐         ┌────────────────────────┐  │
│   │  Go backend      │ ◀─HTTP─▶│  SvelteKit frontend    │  │
│   │  (scanner + API) │ ◀─WS───▶│  (treemap + panels)    │  │
│   └────────┬─────────┘         └────────────────────────┘  │
│            │                                                │
│            │ read-only                                      │
│            ▼                                                │
│        /scan  ◀── bind-mounted from host                    │
└─────────────────────────────────────────────────────────────┘
```

Single container, single port. The Go binary serves the compiled Svelte bundle as static assets and exposes a JSON/WebSocket API under `/api`.

## Why this stack

| Concern | Choice | Reason |
|---|---|---|
| FS walk | Go | `filepath.WalkDir` + goroutines, small static binary, no libc headaches in `scratch`/`distroless` image |
| API | Go stdlib `net/http` + `gorilla/websocket` | No framework needed for this surface |
| Frontend | SvelteKit | Small bundle, good DX, server-less build fits a static-asset container |
| Treemap | D3 `d3-hierarchy.treemap` | Battle-tested squarified layout; we render to Canvas not SVG so 100k+ nodes stay smooth |
| Container | Multi-stage, distroless base | Small image, no shell, read-only rootfs friendly |

Rust was considered for the scanner. Go won on build simplicity and the fact that filesystem I/O, not CPU, is the bottleneck.

## Backend

### Layout

```
backend/
  cmd/server/          main.go — wires scanner + HTTP
  internal/
    scan/              walker, size aggregation, kind detection
    api/               HTTP + WS handlers
    tree/              in-memory node tree, JSON serialization
    kind/              extension → category map
  testdata/
```

### Scanner

- `filepath.WalkDir` on a worker goroutine, emitting `ScanEvent`s on a buffered channel.
- One `Node` per directory entry. Children are a slice (not a map) — cache-friendly for the treemap layout.
- Sizes are `int64` in bytes. We store `SizeOnDisk` (stat-based) not `apparent size`; on macOS/Linux that's `stat.Blocks * 512`.
- Symlinks are not followed. Hardlinks are counted once per inode (track `(dev, inode)` in a `sync.Map`).
- Hidden-file filter is applied at read time, not scan time — the scanner sees everything, the UI toggles visibility.

### API surface

```
POST /api/scans                 { root: "/scan/Users/rutger" }    → { scanId }
GET  /api/scans/:id             → scan metadata + status
GET  /api/scans/:id/tree        → full node tree (paginated by depth)
GET  /api/scans/:id/node/:path  → subtree for drill-down
GET  /api/scans/:id/kinds       → { "mp3": { count, bytes }, ... }
WS   /api/scans/:id/events      → progress stream: { scanned, bytes, currentPath }
DELETE /api/scans/:id           → free the tree from memory
```

A scan lives in memory for the lifetime of the process. Restarting the container clears all scans. Good enough for v1; persistent scan history is a later concern.

### Concurrency model

Single-writer, many-reader. The walker is one goroutine that builds the tree. HTTP handlers read it under an `RWMutex`. Once the walk finishes, the tree is effectively immutable and the mutex becomes uncontended.

## Frontend

### Layout

```
frontend/
  src/
    routes/               SvelteKit routes (/, /scan/[id])
    lib/
      treemap/            Canvas treemap renderer
      api/                typed client for the Go API
      stores/             Svelte stores for selection, scan state
      panels/             FolderTree.svelte, KindList.svelte, Inspector.svelte
```

### The three panels

Mirror the Disk Inventory X layout:

| Panel | What it is | Driven by |
|---|---|---|
| Left | Folder tree (lazy) | `GET /api/scans/:id/node/:path` on expand |
| Center | Treemap (Canvas) | In-memory subtree from the currently-selected folder |
| Right | Kind list with bars | `GET /api/scans/:id/kinds` |

All three are bound to one Svelte store: `selection`. Clicking a tile in the treemap updates the folder tree and highlights the kind. Clicking a kind filters the treemap.

### Treemap

- `d3-hierarchy.treemap().tile(d3.treemapSquarify.ratio(1))` for layout.
- Render to `<canvas>`. One `requestAnimationFrame` per interaction — no per-rect DOM nodes.
- Color by kind (stable hash of extension → HSL). User can switch to "heatmap by age" later.
- Hit testing: keep the layout rects in a flat array, binary-search by x,y.
- A threshold (default: tiles < 2px on the longest side) collapses into an aggregated "small files" rect. Prevents 100k useless 1px tiles.

## Container

Multi-stage `Dockerfile`:

1. **build-frontend** — `node:20-alpine`, `pnpm build`, outputs to `frontend/build`.
2. **build-backend** — `golang:1.22-alpine`, `CGO_ENABLED=0 go build -ldflags="-s -w"`, embeds `frontend/build` via `//go:embed`.
3. **runtime** — `gcr.io/distroless/static-debian12:nonroot`, copy the binary, `ENTRYPOINT ["/server"]`.

Image target: < 20 MB.

The container runs as a non-root user. `/scan` is expected to be bind-mounted read-only; the scanner opens files with `O_RDONLY` regardless.

## Security & privacy

- Read-only mount is a convention, not a lock — but the scanner never calls `Write`, `Rename`, `Remove`, or `Create`. Ever. Greppable and reviewed.
- No telemetry. No outbound HTTP.
- The API has no auth in v1. It binds to `127.0.0.1` by default when run on the host, or to the container's network otherwise. Putting this on a public interface is on you.
- Path traversal: API paths are validated to be under the configured `--root`. `..` is rejected.

## Performance targets

| Scenario | Target |
|---|---|
| 1M files, spinning HDD | Scan in < 5 min, stream progress throughout |
| 1M files, NVMe SSD | Scan in < 30 s |
| Treemap render, 50k visible tiles | < 16 ms per frame after initial layout |
| Memory | ~200 bytes per node → 1M files ≈ 200 MB |

If memory becomes the bottleneck before speed does, the next step is string interning for paths and a flat-array arena for nodes. Not v1.

## Out of scope (explicit)

- File operations (delete, move, rename). Viewer only.
- Cloud storage (S3, GCS). Local filesystem only.
- User accounts, sharing, multi-tenancy.
- Electron or a native wrapper. The browser IS the UI.
- Real-time inotify/FSEvents monitoring.
