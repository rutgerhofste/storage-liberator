# Storage Liberator — Claude Instructions

A Docker-packaged, web-based spiritual successor to Disk Inventory X. Go scanner + plain JS canvas treemap, all in one binary and one container.

Full background: [README.md](README.md). Stack rationale and module layout: [ARCHITECTURE.md](ARCHITECTURE.md). Read those before changing structural things.

## Ground rules

- **Read-only scanner, forever.** The Go backend must never call `os.Create`, `os.Remove`, `os.Rename`, `os.WriteFile`, or any `O_WRONLY`/`O_RDWR` open. If you find yourself wanting to, stop and ask — it's probably the wrong layer. This is a viewer.
- **No file operations in the UI.** No delete buttons, no "move to trash". Non-goal. If a user asks for it, push back before implementing.
- **One container, one binary.** The Go server embeds `web/static` via `//go:embed`. Do not split into two services or add nginx in front.
- **The `/scan` mount is the only input.** Don't add S3, SMB, or network-FS clients to the scanner. Mount it from the host.

## Code conventions

- **Go**: standard library only. No ORM, no web framework, no DI container.
- **UI**: plain JS, no build step. Canvas treemap, not SVG (hard rule: SVG dies above ~10k nodes).
- **No comments explaining *what*.** Only *why* when it's non-obvious. See the repo-level guidance.
- **Errors**: return them, wrap with `fmt.Errorf("scanning %s: %w", path, err)`. No `log.Fatal` outside `main`.

## Performance-sensitive paths

These are hot paths — measure before changing, don't refactor for elegance:

- `internal/scan` walker loop
- `scan.Node` struct layout (200 bytes/node budget, ~175 measured)
- `web/static/treemap.js` render loop (per-pixel cushion shading)

## When adding a feature

1. Does it require writing to the scanned volume? → No. Stop.
2. Does it require a new service, sidecar, or external dep? → Probably not. Push back.
3. Does it fit the three-panel + inspector mental model? → If not, say why before building.

## Build & test

```bash
go test -race ./... && go build ./cmd/server

# full docker image
docker build -t storage-liberator:dev .
docker run --rm --read-only -p 127.0.0.1:8080:8080 -e HOST_ROOT="$HOME" -v "$HOME:/scan:ro" storage-liberator:dev
```

Before declaring a UI task done: actually open the browser, scan a non-trivial directory, click around the three panels. Type checks are not feature checks.

## Commit style

Short imperative subject, body only when the *why* isn't obvious from the diff. No Claude attribution in commits unless the user asks for it.
