package codegen_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/lunarhue/solidgo/go/codegen"
)

func TestWriteFileIfChanged(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "src", "gen", "capabilities.gen.ts")

	write := func(data string, want bool) {
		t.Helper()
		changed, err := codegen.WriteFileIfChanged(path, []byte(data))
		if err != nil {
			t.Fatal(err)
		}
		if changed != want {
			t.Errorf("changed = %t, want %t", changed, want)
		}
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != data {
			t.Errorf("file holds %q, want %q", got, data)
		}
	}

	write("one", true)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm != 0o644 {
		t.Errorf("new file mode = %v, want 0644", perm)
	}

	// Backdate the file so a rewrite would show in its mtime.
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	write("one", false)
	if info, err := os.Stat(path); err != nil {
		t.Fatal(err)
	} else if !info.ModTime().Equal(old) {
		t.Errorf("unchanged write moved mtime to %v, want %v", info.ModTime(), old)
	}

	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	write("two", true)
	info, err = os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.ModTime().Equal(old) {
		t.Error("changed write kept the old mtime")
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("rewritten file mode = %v, want 0600", perm)
	}

	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Errorf("directory holds %d entries, want only the file", len(entries))
	}
}

func TestWriteFileIfChangedError(t *testing.T) {
	// The parent is a file, so the directory can't be created.
	dir := t.TempDir()
	parent := filepath.Join(dir, "file")
	if err := os.WriteFile(parent, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := codegen.WriteFileIfChanged(filepath.Join(parent, "out.ts"), []byte("x")); err == nil {
		t.Error("want error")
	}
}
