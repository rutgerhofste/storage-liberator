# Storage Liberator

A modern, Dockerized spiritual successor to [Disk Inventory X](https://www.derlien.com/) — the classic macOS disk-space visualizer by Tjark Derlien.

Scan any directory (a mounted volume, a server, your whole home dir) and explore it in a browser with an interactive treemap, file-type breakdown, and detail inspector. Runs as a single Docker container. No GUI toolkit, no platform lock-in.

![placeholder — screenshot goes here once UI ships](docs/screenshot.png)

## Why

Disk Inventory X was brilliant — a treemap where every pixel is a byte, every color is a file type, and the biggest offenders in your storage jump out at a glance. But:

- It is Cocoa/Carbon-era macOS only.
- It hasn't seen a real update in years.
- It can't scan remote filesystems, NAS mounts, or containers from a browser.

**Storage Liberator** keeps the ideas — treemap, kind statistics, synchronized selection, inspector — and drops them into a web UI backed by a fast Go scanner in a container.

## Features (target)

- [ ] Treemap visualization sized by bytes, colored by file type
- [ ] Folder tree navigator (left panel)
- [ ] Kind statistics / file-type breakdown (right panel)
- [ ] Synchronized selection across all three panels
- [ ] Inspector with path, size, mtime, kind, permissions
- [ ] Streaming scan progress (WebSocket)
- [ ] Re-scan subtree without rescanning the whole volume
- [ ] "Show in treemap" from kind list (iTunes-style filter)
- [ ] Read-only by design — never writes to the scanned volume

## Quickstart

```bash
docker run --rm \
  -p 8080:8080 \
  -v "$HOME:/scan:ro" \
  ghcr.io/rutgerhofste/storage-liberator:latest
```

Then open <http://localhost:8080> and hit **Scan `/scan`**.

To scan a different path, change the volume mount. To scan your whole machine on macOS:

```bash
docker run --rm -p 8080:8080 -v /:/scan:ro ghcr.io/rutgerhofste/storage-liberator:latest
```

(Docker Desktop may need "Full Disk Access" for this to be meaningful.)

## docker-compose

```yaml
services:
  storage-liberator:
    image: ghcr.io/rutgerhofste/storage-liberator:latest
    ports:
      - "8080:8080"
    volumes:
      - /:/scan:ro
    restart: unless-stopped
```

## Development

```bash
# Backend (Go)
cd backend && go run ./cmd/server --root ./testdata

# Frontend (SvelteKit)
cd frontend && pnpm install && pnpm dev
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full stack layout.

## Non-goals

- File deletion from the UI. This is a viewer, not a file manager. Delete with your own tools, at your own risk.
- Writing to the scanned volume. Ever.
- Real-time FS watching. Scans are snapshots; re-scan when you want fresh data.

## Credits

Inspired by **Disk Inventory X** by Tjark Derlien, which was itself inspired by [WinDirStat](https://windirstat.net/) / [KDirStat](https://kdirstat.sourceforge.net/). This project is an independent reimplementation — no code from DIX is used.

## License

MIT
