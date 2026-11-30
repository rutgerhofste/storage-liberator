package scan

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func blocks(t *testing.T, p string) int64 {
	t.Helper()
	var st syscall.Stat_t
	if err := syscall.Lstat(p, &st); err != nil {
		t.Fatal(err)
	}
	return int64(st.Blocks) * 512
}

func TestTotalsHardlinksAndSymlinks(t *testing.T) {
	root := t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(root, "a", "b", "c"), 0o755))
	must(os.WriteFile(filepath.Join(root, "a", "big.bin"), make([]byte, 1<<20), 0o644))
	must(os.WriteFile(filepath.Join(root, "a", "b", "c", "small.txt"), []byte("hi"), 0o644))
	must(os.Link(filepath.Join(root, "a", "big.bin"), filepath.Join(root, "a", "b", "hard.bin")))
	must(os.Symlink(filepath.Join(root, "a"), filepath.Join(root, "loop")))

	var want int64
	for _, p := range []string{"a", "a/b", "a/b/c", "a/big.bin", "a/b/c/small.txt", "loop"} {
		want += blocks(t, filepath.Join(root, p))
	}

	s := Start(root, 4)
	s.Wait()

	if got := s.Root.Size(); got != want {
		t.Fatalf("root size = %d, want %d (hardlink counted once, symlink not followed)", got, want)
	}
	if got := s.Root.Files(); got != 4 {
		t.Fatalf("files = %d, want 4", got)
	}
	if n := s.Lookup("/a/b/c/small.txt"); n == nil || n.IsDir {
		t.Fatal("lookup of nested file failed")
	}
	if s.Lookup("/a/../a") != nil {
		t.Fatal("lookup must reject ..")
	}
	a := s.Lookup("/a")
	var sum int64
	for _, c := range a.Children() {
		sum += c.Size()
	}
	if sum+blocks(t, filepath.Join(root, "a")) != a.Size() {
		t.Fatalf("folder size %d is not its own blocks plus children (%d)", a.Size(), sum)
	}
}

func TestUnreadableDirIsCountedAsError(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root can read everything")
	}
	root := t.TempDir()
	locked := filepath.Join(root, "locked")
	if err := os.Mkdir(locked, 0o000); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(locked, 0o755)
	s := Start(root, 2)
	s.Wait()
	if s.Stats().Errors != 1 {
		t.Fatalf("errors = %d, want 1", s.Stats().Errors)
	}
}

func TestExcludeIsNeverOpened(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "Library", "CloudStorage", "Drive"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "Library", "CloudStorage", "Drive", "f"), make([]byte, 8192), 0o644); err != nil {
		t.Fatal(err)
	}
	s := Start(root, 2, "Library/CloudStorage")
	s.Wait()
	cs := s.Lookup("/Library/CloudStorage")
	if cs == nil || !cs.Listed() || len(cs.Children()) != 0 {
		t.Fatal("excluded folder should be present, listed and empty")
	}
	if s.Root.Files() != 0 {
		t.Fatalf("files = %d, want 0", s.Root.Files())
	}
}
