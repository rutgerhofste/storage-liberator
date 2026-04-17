# Storage Liberator — Claude Instructions

A Docker-packaged, web-based spiritual successor to Disk Inventory X. Go scanner + SvelteKit UI + D3 treemap, all in one container.

Full background: [README.md](README.md). Stack rationale and module layout: [ARCHITECTURE.md](ARCHITECTURE.md). Read those before changing structural things.

## Ground rules

- **Read-only scanner, forever.** The Go backend must never call `os.Create`, `os.Remove`, `os.Rename`, `os.WriteFile`, or any `O_WRONLY`/`O_RDWR` open. If you find yourself wanting to, stop and ask — it's probably the wrong layer. This is a viewer.
- **No file operations in the UI.** No delete buttons, no "move to trash". Non-goal. If a user asks for it, push back before implementing.
- **One container, one binary.** The Go server embeds the built Svelte assets via `//go:embed`. Do not split into two services or add nginx in front.
- **The `/scan` mount is the only input.** Don't add S3, SMB, or network-FS clients to the scanner. Mount it from the host.

## Code conventions

- **Go**: standard library first. `gorilla/websocket` is the only expected dep beyond stdlib. No ORM, no web framework, no DI container.
- **Svelte**: Svelte stores over prop drilling for the three-panel selection. Canvas treemap, not SVG (hard rule — SVG dies above ~10k nodes).
- **No comments explaining *what*.** Only *why* when it's non-obvious. See the repo-level guidance.
- **Errors**: return them, wrap with `fmt.Errorf("scanning %s: %w", path, err)`. No `log.Fatal` outside `main`.

## Performance-sensitive paths

These are hot paths — measure before changing, don't refactor for elegance:

- `internal/scan` walker loop
- `internal/tree` node struct layout (200 bytes/node budget)
- Frontend `lib/treemap` render loop (16 ms/frame budget at 50k tiles)

## When adding a feature

1. Does it require writing to the scanned volume? → No. Stop.
2. Does it require a new service, sidecar, or external dep? → Probably not. Push back.
3. Does it fit the three-panel + inspector mental model? → If not, say why before building.

## Build & test

```bash
# backend only
cd backend && go test ./... && go build ./cmd/server

# frontend only
cd frontend && pnpm build

# full docker image
docker build -t storage-liberator:dev .
docker run --rm -p 8080:8080 -v "$HOME:/scan:ro" storage-liberator:dev
```

Before declaring a UI task done: actually open the browser, scan a non-trivial directory, click around the three panels. Type checks are not feature checks.

## Commit style

Short imperative subject, body only when the *why* isn't obvious from the diff. No Claude attribution in commits unless the user asks for it.
