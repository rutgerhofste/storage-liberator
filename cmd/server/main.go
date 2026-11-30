package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/rutgerhofste/storage-liberator/internal/api"
	"github.com/rutgerhofste/storage-liberator/web"
)

func main() {
	root := flag.String("root", envOr("SCAN_ROOT", "/scan"), "directory to scan (read-only)")
	hostRoot := flag.String("host-root", os.Getenv("HOST_ROOT"), "path of the scan root on the host, used for 'Show in Finder' and the AI export")
	addr := flag.String("addr", envOr("ADDR", "127.0.0.1:8080"), "listen address")
	workers := flag.Int("workers", 0, "parallel directory readers (0 = 4 x CPU)")
	// Cloud-drive folders (Google Drive, OneDrive, Dropbox) live under
	// Library/CloudStorage; walking them makes macOS ask for permission per provider.
	exclude := flag.String("exclude", envOr("EXCLUDE", "Library/CloudStorage"), "comma-separated paths under root to skip")
	flag.Parse()

	if *hostRoot == "" {
		*hostRoot = *root
	}
	if _, err := os.Stat(*root); err != nil {
		log.Fatalf("scan root: %v", err)
	}

	mux := http.NewServeMux()
	api.New(*root, *hostRoot, *workers, strings.Split(*exclude, ",")).Routes(mux)
	mux.Handle("GET /", http.FileServerFS(web.FS()))

	srv := &http.Server{Addr: *addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	log.Printf("storage-liberator: scanning %s, UI on http://%s", *root, *addr)
	log.Fatal(srv.ListenAndServe())
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
