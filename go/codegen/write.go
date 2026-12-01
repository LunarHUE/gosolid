package codegen

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// WriteFileIfChanged writes data to path and reports whether it changed
// the file. If the file already holds data, it leaves the file alone, mtime
// included, so watchers such as Vite's don't reload. Otherwise it creates
// path's directory if needed, writes data to a temporary file next to
// path and renames it over path, so readers see the old file or the new
// one and never a partial write. A replaced file keeps its permissions; a
// new one gets 0644.
func WriteFileIfChanged(path string, data []byte) (changed bool, err error) {
	perm := fs.FileMode(0o644)
	old, err := os.ReadFile(path)
	switch {
	case err == nil && bytes.Equal(old, data):
		return false, nil
	case err == nil:
		info, err := os.Stat(path)
		if err != nil {
			return false, err
		}
		perm = info.Mode().Perm()
	case !errors.Is(err, fs.ErrNotExist):
		return false, err
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false, err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return false, err
	}
	defer func() {
		if err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmp.Name())
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		return false, err
	}
	if err := tmp.Chmod(perm); err != nil {
		return false, err
	}
	if err := tmp.Close(); err != nil {
		return false, err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return false, err
	}
	return true, nil
}
