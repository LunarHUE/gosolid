package ipc_test

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/runtime/ipc"
)

func TestListen(t *testing.T) {
	path := socketPath(t)

	// A socket file a dead worker left behind is replaced.
	var lc net.ListenConfig
	stale, err := lc.Listen(t.Context(), "unix", path)
	if err != nil {
		t.Fatal(err)
	}
	ul, ok := stale.(*net.UnixListener)
	if !ok {
		t.Fatalf("listener is a %T", stale)
	}
	ul.SetUnlinkOnClose(false)
	_ = stale.Close()
	l, err := ipc.Listen(t.Context(), path, 0o600)
	if err != nil {
		t.Fatalf("Listen over a stale socket: %v", err)
	}
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, want 0600", fi.Mode().Perm())
	}

	// A live one is left alone.
	if _, err := ipc.Listen(t.Context(), path, 0); err == nil || !strings.Contains(err.Error(), "in use") {
		t.Errorf("Listen on a live socket = %v", err)
	}
	_ = l.Close()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("socket file after Close: %v", err)
	}

	// So is anything that isn't a socket.
	file := filepath.Join(filepath.Dir(path), "file")
	if err := os.WriteFile(file, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ipc.Listen(t.Context(), file, 0); err == nil || !strings.Contains(err.Error(), "isn't a socket") {
		t.Errorf("Listen on a regular file = %v", err)
	}
	if b, err := os.ReadFile(file); err != nil || string(b) != "data" {
		t.Errorf("regular file changed: %q, %v", b, err)
	}
}
