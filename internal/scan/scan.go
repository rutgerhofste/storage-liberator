// Package scan walks a directory tree read-only and builds an in-memory size tree
// that can be read while the walk is still running.
package scan

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

type Node struct {
	Name     string
	Parent   *Node
	Mtime    int64
	IsDir    bool
	size     atomic.Int64
	files    atomic.Int64
	listed   atomic.Bool
	children []*Node
}

func (n *Node) Size() int64  { return n.size.Load() }
func (n *Node) Files() int64 { return n.files.Load() }

// Listed reports whether the directory has been read; until then its size is partial.
func (n *Node) Listed() bool { return !n.IsDir || n.listed.Load() }

// Children is safe to call concurrently with the walk: the slice is published
// once, before listed is set.
func (n *Node) Children() []*Node {
	if !n.IsDir || !n.listed.Load() {
		return nil
	}
	return n.children
}

func (n *Node) Path() string {
	var parts []string
	for p := n; p.Parent != nil; p = p.Parent {
		parts = append(parts, p.Name)
	}
	for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
		parts[i], parts[j] = parts[j], parts[i]
	}
	return "/" + strings.Join(parts, "/")
}

type Scanner struct {
	Root     *Node
	RootPath string
	Started  time.Time

	files    atomic.Int64
	dirs     atomic.Int64
	errors   atomic.Int64
	finished atomic.Int64 // unix nano, 0 while running

	inodes  sync.Map
	q       queue
	exclude map[string]bool
}

type Stats struct {
	Root      string `json:"root"`
	Running   bool   `json:"running"`
	Files     int64  `json:"files"`
	Dirs      int64  `json:"dirs"`
	Errors    int64  `json:"errors"`
	Bytes     int64  `json:"bytes"`
	ElapsedMs int64  `json:"elapsedMs"`
}

func (s *Scanner) Stats() Stats {
	end := time.Now()
	if f := s.finished.Load(); f != 0 {
		end = time.Unix(0, f)
	}
	return Stats{
		Root:      s.RootPath,
		Running:   s.finished.Load() == 0,
		Files:     s.files.Load(),
		Dirs:      s.dirs.Load(),
		Errors:    s.errors.Load(),
		Bytes:     s.Root.Size(),
		ElapsedMs: end.Sub(s.Started).Milliseconds(),
	}
}

func (s *Scanner) Done() bool { return s.finished.Load() != 0 }

// Start begins a walk of root in the background. Workers default to a multiple of
// the CPU count because the walk waits on I/O, not CPU. Excluded paths are
// relative to root; they show up as empty folders and are never opened.
func Start(root string, workers int, exclude ...string) *Scanner {
	if workers <= 0 {
		workers = runtime.NumCPU() * 4
	}
	s := &Scanner{RootPath: root, Started: time.Now(), exclude: map[string]bool{}}
	for _, e := range exclude {
		if e = strings.Trim(e, "/"); e != "" {
			s.exclude[filepath.Join(root, e)] = true
		}
	}
	s.Root = &Node{Name: "", IsDir: true}
	s.q.cond = sync.NewCond(&s.q.mu)
	s.q.push(job{s.Root, root})
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				j, ok := s.q.pop()
				if !ok {
					return
				}
				s.readDir(j)
				s.q.finish()
			}
		}()
	}
	go func() {
		wg.Wait()
		s.finished.Store(time.Now().UnixNano())
	}()
	return s
}

func (s *Scanner) Wait() {
	for !s.Done() {
		time.Sleep(5 * time.Millisecond)
	}
}

func (s *Scanner) readDir(j job) {
	n := j.node
	f, err := os.Open(j.path)
	if err != nil {
		s.errors.Add(1)
		n.listed.Store(true)
		return
	}
	entries, err := f.ReadDir(-1)
	f.Close()
	if err != nil {
		s.errors.Add(1)
	}
	children := make([]*Node, 0, len(entries))
	var sum, count int64
	var subdirs []job
	for _, e := range entries {
		info, err := e.Info()
		if err != nil {
			s.errors.Add(1)
			continue
		}
		c := &Node{Name: e.Name(), Parent: n, Mtime: info.ModTime().Unix()}
		size := info.Size()
		if st, ok := info.Sys().(*syscall.Stat_t); ok {
			size = int64(st.Blocks) * 512
			if !info.IsDir() && uint64(st.Nlink) > 1 {
				key := [2]uint64{uint64(st.Dev), uint64(st.Ino)}
				if _, dup := s.inodes.LoadOrStore(key, struct{}{}); dup {
					size = 0
				}
			}
		}
		c.size.Store(size)
		sum += size
		if info.IsDir() {
			c.IsDir = true
			s.dirs.Add(1)
			p := filepath.Join(j.path, c.Name)
			if s.exclude[p] {
				c.listed.Store(true)
			} else {
				subdirs = append(subdirs, job{c, p})
			}
		} else {
			c.files.Store(1)
			count++
			s.files.Add(1)
		}
		children = append(children, c)
	}
	n.children = children
	n.listed.Store(true)
	for p := n; p != nil; p = p.Parent {
		p.size.Add(sum)
		p.files.Add(count)
	}
	for _, sd := range subdirs {
		s.q.push(sd)
	}
}

// Lookup resolves a slash path relative to the scan root. It only walks the
// in-memory tree, so ".." or absolute host paths can never reach the filesystem.
func (s *Scanner) Lookup(p string) *Node {
	n := s.Root
	for _, part := range strings.Split(p, "/") {
		if part == "" || part == "." {
			continue
		}
		if part == ".." {
			return nil
		}
		var next *Node
		for _, c := range n.Children() {
			if c.Name == part {
				next = c
				break
			}
		}
		if next == nil {
			return nil
		}
		n = next
	}
	return n
}

type job struct {
	node *Node
	path string
}

// queue is FIFO so the walk goes breadth-first: every top-level folder starts
// growing early, which is what makes the first treemap frames meaningful.
type queue struct {
	mu      sync.Mutex
	cond    *sync.Cond
	items   []job
	head    int
	pending int
}

func (q *queue) push(j job) {
	q.mu.Lock()
	q.items = append(q.items, j)
	q.pending++
	q.mu.Unlock()
	q.cond.Signal()
}

func (q *queue) pop() (job, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for q.head == len(q.items) && q.pending > 0 {
		q.cond.Wait()
	}
	if q.head == len(q.items) {
		return job{}, false
	}
	j := q.items[q.head]
	q.items[q.head] = job{}
	q.head++
	if q.head > 4096 && q.head*2 > len(q.items) {
		q.items = append(q.items[:0:0], q.items[q.head:]...)
		q.head = 0
	}
	return j, true
}

func (q *queue) finish() {
	q.mu.Lock()
	q.pending--
	done := q.pending == 0
	q.mu.Unlock()
	if done {
		q.cond.Broadcast()
	}
}
