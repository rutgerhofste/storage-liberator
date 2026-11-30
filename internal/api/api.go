// Package api serves the scan tree as JSON. It never touches the filesystem:
// every request is answered from the in-memory tree.
package api

import (
	"container/heap"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/rutgerhofste/storage-liberator/internal/scan"
)

type Server struct {
	mu       sync.RWMutex
	scanner  *scan.Scanner
	root     string
	hostRoot string
	workers  int
	exclude  []string
}

func New(root, hostRoot string, workers int, exclude []string) *Server {
	s := &Server{root: root, hostRoot: hostRoot, workers: workers, exclude: exclude}
	s.scanner = scan.Start(root, workers, exclude...)
	return s
}

func (s *Server) current() *scan.Scanner {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.scanner
}

func (s *Server) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/status", s.status)
	mux.HandleFunc("POST /api/rescan", s.rescan)
	mux.HandleFunc("GET /api/tree", s.tree)
	mux.HandleFunc("GET /api/children", s.children)
	mux.HandleFunc("GET /api/search", s.search)
	mux.HandleFunc("GET /api/kinds", s.kinds)
	mux.HandleFunc("GET /api/export", s.export)
	mux.HandleFunc("GET /api/categories", s.categories)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

func (s *Server) lookup(w http.ResponseWriter, r *http.Request) (*scan.Scanner, *scan.Node, bool) {
	sc := s.current()
	n := sc.Lookup(r.URL.Query().Get("path"))
	if n == nil {
		http.Error(w, "path not found in scan", http.StatusNotFound)
		return nil, nil, false
	}
	return sc, n, true
}

func intParam(r *http.Request, name string, def int64) int64 {
	v, err := strconv.ParseInt(r.URL.Query().Get(name), 10, 64)
	if err != nil {
		return def
	}
	return v
}

type statusOut struct {
	scan.Stats
	HostRoot string `json:"hostRoot"`
	HeapMB   uint64 `json:"heapMB"`
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	writeJSON(w, statusOut{s.current().Stats(), s.hostRoot, m.HeapInuse >> 20})
}

func (s *Server) rescan(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	if s.scanner.Done() {
		s.scanner = scan.Start(s.root, s.workers, s.exclude...)
	}
	st := s.scanner.Stats()
	s.mu.Unlock()
	writeJSON(w, st)
}

// treeNode keys are short because a full-screen treemap can carry ~40k of them.
type treeNode struct {
	Name     string      `json:"n"`
	Size     int64       `json:"s"`
	Files    int64       `json:"f,omitempty"`
	Mtime    int64       `json:"t,omitempty"`
	Dir      bool        `json:"d,omitempty"`
	Pending  bool        `json:"p,omitempty"`
	Rest     bool        `json:"r,omitempty"`
	Children []*treeNode `json:"c,omitempty"`
}

// tree returns the subtree under path, pruned so that nothing smaller than
// area/cells of the total survives; what is cut away per folder becomes one
// "rest" tile. That keeps the payload bounded by screen size, not file count.
func (s *Server) tree(w http.ResponseWriter, r *http.Request) {
	_, n, ok := s.lookup(w, r)
	if !ok {
		return
	}
	cells := intParam(r, "cells", 40000)
	if cells < 100 {
		cells = 100
	}
	minSize := n.Size() / cells
	if minSize < 1 {
		minSize = 1
	}
	writeJSON(w, build(n, minSize, 64))
}

func build(n *scan.Node, minSize int64, depth int) *treeNode {
	t := &treeNode{Name: n.Name, Size: n.Size(), Files: n.Files(), Mtime: n.Mtime, Dir: n.IsDir, Pending: !n.Listed()}
	if !n.IsDir || depth == 0 {
		return t
	}
	var restSize, restFiles int64
	for _, c := range n.Children() {
		cs := c.Size()
		if cs < minSize {
			restSize += cs
			restFiles += c.Files()
			continue
		}
		t.Children = append(t.Children, build(c, minSize, depth-1))
	}
	if restSize > 0 {
		t.Children = append(t.Children, &treeNode{Size: restSize, Files: restFiles, Rest: true})
	}
	return t
}

type entry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Size    int64  `json:"size"`
	Files   int64  `json:"files"`
	Mtime   int64  `json:"mtime"`
	Dir     bool   `json:"dir"`
	Pending bool   `json:"pending,omitempty"`
	HasKids bool   `json:"hasKids,omitempty"`
}

func toEntry(n *scan.Node) entry {
	return entry{
		Name: n.Name, Path: n.Path(), Size: n.Size(), Files: n.Files(), Mtime: n.Mtime,
		Dir: n.IsDir, Pending: !n.Listed(), HasKids: len(n.Children()) > 0,
	}
}

func (s *Server) children(w http.ResponseWriter, r *http.Request) {
	_, n, ok := s.lookup(w, r)
	if !ok {
		return
	}
	kids := n.Children()
	out := make([]entry, 0, len(kids))
	for _, c := range kids {
		out = append(out, toEntry(c))
	}
	sortEntries(out, r.URL.Query().Get("sort"))
	writeJSON(w, map[string]any{"node": toEntry(n), "children": out})
}

func sortEntries(es []entry, by string) {
	desc := !strings.HasPrefix(by, "-")
	key := strings.TrimPrefix(by, "-")
	less := func(a, b entry) bool { return a.Size > b.Size }
	switch key {
	case "name":
		less = func(a, b entry) bool { return strings.ToLower(a.Name) < strings.ToLower(b.Name) }
		desc = !desc
	case "files":
		less = func(a, b entry) bool { return a.Files > b.Files }
	case "mtime":
		less = func(a, b entry) bool { return a.Mtime > b.Mtime }
	}
	sort.SliceStable(es, func(i, j int) bool {
		if desc {
			return less(es[i], es[j])
		}
		return less(es[j], es[i])
	})
}

// filter is shared by search and export: name text, file category,
// minimum size and age.
type filter struct {
	q         string
	category  string
	minSize   int64
	olderThan int64
	files     bool
}

func parseFilter(r *http.Request) filter {
	f := filter{
		q:        strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q"))),
		category: r.URL.Query().Get("kind"),
		minSize:  intParam(r, "min", 0),
		files:    r.URL.Query().Get("type") == "files",
	}
	if days := intParam(r, "olderDays", 0); days > 0 {
		f.olderThan = time.Now().Add(-time.Duration(days) * 24 * time.Hour).Unix()
	}
	return f
}

func (f filter) match(n *scan.Node) bool {
	if n.Size() < f.minSize {
		return false
	}
	if f.files && n.IsDir {
		return false
	}
	if f.olderThan != 0 && n.Mtime > f.olderThan {
		return false
	}
	if f.category != "" && (n.IsDir || Category(n.Name) != f.category) {
		return false
	}
	if f.q != "" && !strings.Contains(strings.ToLower(n.Name), f.q) {
		return false
	}
	return true
}

type bySize []*scan.Node

func (h bySize) Len() int           { return len(h) }
func (h bySize) Less(i, j int) bool { return h[i].Size() < h[j].Size() }
func (h bySize) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *bySize) Push(x any)        { *h = append(*h, x.(*scan.Node)) }
func (h *bySize) Pop() any {
	old := *h
	x := old[len(old)-1]
	*h = old[:len(old)-1]
	return x
}

// largest walks the subtree and keeps the limit biggest matches in a min-heap,
// so memory stays O(limit) even on millions of nodes.
func largest(root *scan.Node, f filter, limit int) ([]*scan.Node, int) {
	h := &bySize{}
	total := 0
	stack := []*scan.Node{root}
	for len(stack) > 0 {
		n := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		for _, c := range n.Children() {
			if c.IsDir {
				stack = append(stack, c)
			}
			if c.Size() < f.minSize && !c.IsDir {
				continue
			}
			if !f.match(c) {
				continue
			}
			total++
			if h.Len() < limit {
				heap.Push(h, c)
			} else if c.Size() > (*h)[0].Size() {
				(*h)[0] = c
				heap.Fix(h, 0)
			}
		}
	}
	out := make([]*scan.Node, h.Len())
	for i := len(out) - 1; i >= 0; i-- {
		out[i] = heap.Pop(h).(*scan.Node)
	}
	return out, total
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	_, n, ok := s.lookup(w, r)
	if !ok {
		return
	}
	limit := int(intParam(r, "limit", 500))
	if limit < 1 || limit > 5000 {
		limit = 500
	}
	nodes, total := largest(n, parseFilter(r), limit)
	out := make([]entry, 0, len(nodes))
	for _, c := range nodes {
		out = append(out, toEntry(c))
	}
	sortEntries(out, r.URL.Query().Get("sort"))
	writeJSON(w, map[string]any{"total": total, "results": out})
}

type kindStat struct {
	Ext      string `json:"ext"`
	Category string `json:"category"`
	Files    int64  `json:"files"`
	Bytes    int64  `json:"bytes"`
}

func (s *Server) kinds(w http.ResponseWriter, r *http.Request) {
	_, n, ok := s.lookup(w, r)
	if !ok {
		return
	}
	stats := map[string]*kindStat{}
	stack := []*scan.Node{n}
	for len(stack) > 0 {
		d := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		for _, c := range d.Children() {
			if c.IsDir {
				stack = append(stack, c)
				continue
			}
			ext := Ext(c.Name)
			k := stats[ext]
			if k == nil {
				k = &kindStat{Ext: ext, Category: Category(c.Name)}
				stats[ext] = k
			}
			k.Files++
			k.Bytes += c.Size()
		}
	}
	out := make([]*kindStat, 0, len(stats))
	for _, k := range stats {
		out = append(out, k)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Bytes > out[j].Bytes })
	if len(out) > 200 {
		out = out[:200]
	}
	writeJSON(w, out)
}

// export is the text an AI assistant gets: path, size, kind and date of the
// largest items. Never file contents; the scanner does not read them at all.
func (s *Server) export(w http.ResponseWriter, r *http.Request) {
	sc, n, ok := s.lookup(w, r)
	if !ok {
		return
	}
	f := parseFilter(r)
	if f.minSize == 0 {
		f.minSize = 100_000_000
	}
	limit := int(intParam(r, "limit", 300))
	nodes, total := largest(n, f, limit)
	st := sc.Stats()
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	fmt.Fprintf(w, "# Disk usage export (names, sizes, kinds and dates only; no file contents)\n")
	fmt.Fprintf(w, "# root: %s  scanned: %s  files: %d  complete: %v\n", path.Join(s.hostRoot, n.Path()), human(n.Size()), st.Files, !st.Running)
	fmt.Fprintf(w, "# showing %d of %d items >= %s\n", len(nodes), total, human(f.minSize))
	fmt.Fprintf(w, "size\tkind\tmodified\tpath\n")
	for _, c := range nodes {
		kind := "folder"
		if !c.IsDir {
			kind = Category(c.Name) + ":" + Ext(c.Name)
		}
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", human(c.Size()), kind, time.Unix(c.Mtime, 0).Format("2006-01-02"), path.Join(s.hostRoot, c.Path()))
	}
}

func human(b int64) string {
	const unit = 1000
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	div, exp := int64(unit), 0
	for x := b / unit; x >= unit; x /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(b)/float64(div), "kMGTPE"[exp])
}
