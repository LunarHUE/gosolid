package ipc

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"syscall"
	"time"
)

// Listen listens on a Unix socket at path and sets its file mode to perm,
// such as 0o660 for a worker and an app server that share a group. A zero
// perm leaves the mode the umask gives.
//
// A socket file left at path by a worker that died is removed first. Listen
// fails, and leaves the file alone, when path is something other than a
// socket or a process still accepts on it. The listener removes the file
// when it closes.
//
// Set the mode before anything can connect by putting the socket in a
// directory only the worker and the app server can enter, such as a
// systemd RuntimeDirectory: Listen sets perm after the socket exists.
func Listen(ctx context.Context, path string, perm fs.FileMode) (net.Listener, error) {
	if err := removeStaleSocket(ctx, path); err != nil {
		return nil, err
	}
	var lc net.ListenConfig
	l, err := lc.Listen(ctx, "unix", path)
	if err != nil {
		return nil, fmt.Errorf("ipc: listen: %w", err)
	}
	if perm != 0 {
		if err := os.Chmod(path, perm); err != nil {
			_ = l.Close()
			return nil, fmt.Errorf("ipc: set socket mode: %w", err)
		}
	}
	return l, nil
}

// removeStaleSocket removes the socket at path when nothing accepts on it.
func removeStaleSocket(ctx context.Context, path string) error {
	fi, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("ipc: listen: %w", err)
	}
	if fi.Mode().Type() != fs.ModeSocket {
		return fmt.Errorf("ipc: listen: %s exists and isn't a socket", path)
	}
	dctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	var d net.Dialer
	c, err := d.DialContext(dctx, "unix", path)
	if err == nil {
		_ = c.Close()
		return fmt.Errorf("ipc: listen: %s is in use", path)
	}
	if !errors.Is(err, syscall.ECONNREFUSED) {
		return fmt.Errorf("ipc: listen: check %s: %w", path, err)
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("ipc: listen: remove stale socket: %w", err)
	}
	return nil
}
