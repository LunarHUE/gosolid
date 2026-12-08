//go:build unix

package ipc

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
)

func TestSystemdListeners(t *testing.T) {
	dir, err := os.MkdirTemp("", "ipc")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := filepath.Join(dir, "a.sock")
	var lc net.ListenConfig
	l, err := lc.Listen(t.Context(), "unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	ul, ok := l.(*net.UnixListener)
	if !ok {
		t.Fatalf("listener is a %T", l)
	}
	f, err := ul.File()
	if err != nil {
		t.Fatal(err)
	}
	// systemdListeners closes the descriptor it is given, so hand it a
	// duplicate that f doesn't own.
	fd, err := syscall.Dup(int(f.Fd()))
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}

	pid := os.Getpid()
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

	for name, vars := range map[string]map[string]string{
		"unset":     {},
		"other pid": {"LISTEN_FDS": "1", "LISTEN_PID": strconv.Itoa(pid + 1)},
		"no pid":    {"LISTEN_FDS": "1"},
	} {
		ls, err := systemdListeners(env(vars), pid, fd)
		if err != nil || ls != nil {
			t.Errorf("%s: %v, %v; want none", name, ls, err)
		}
	}
	if _, err := systemdListeners(env(map[string]string{"LISTEN_FDS": "x", "LISTEN_PID": strconv.Itoa(pid)}), pid, fd); err == nil {
		t.Error("bad LISTEN_FDS: no error")
	}

	ls, err := systemdListeners(env(map[string]string{"LISTEN_FDS": "1", "LISTEN_PID": strconv.Itoa(pid), "LISTEN_FDNAMES": "ssr"}), pid, fd)
	if err != nil || len(ls) != 1 {
		t.Fatalf("listeners = %v, %v", ls, err)
	}
	defer func() { _ = ls[0].Close() }()
	if got := ls[0].Addr().String(); got != path {
		t.Errorf("addr = %q, want %q", got, path)
	}
	accepted := make(chan error, 1)
	go func() {
		c, err := ls[0].Accept()
		if err == nil {
			_ = c.Close()
		}
		accepted <- err
	}()
	var d net.Dialer
	c, err := d.DialContext(context.Background(), "unix", path)
	if err != nil {
		t.Fatal(err)
	}
	_ = c.Close()
	if err := <-accepted; err != nil {
		t.Errorf("Accept = %v", err)
	}
}
