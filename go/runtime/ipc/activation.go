package ipc

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
)

// listenFDsStart is the first file descriptor systemd passes.
const listenFDsStart = 3

// SystemdListeners returns the sockets systemd passed to this process with
// socket activation, in the order of the unit's ListenStream= lines. It
// returns none, and no error, when LISTEN_FDS is unset or LISTEN_PID
// names another process, so a worker can fall back to [Listen].
//
// It unsets LISTEN_PID, LISTEN_FDS and LISTEN_FDNAMES, so child processes
// don't take the sockets for their own, and marks the descriptors
// close-on-exec. Call it once.
//
// Because systemd holds the socket open while the worker restarts,
// connections made in that window wait in the backlog instead of failing.
func SystemdListeners() ([]net.Listener, error) {
	ls, err := systemdListeners(os.Getenv, os.Getpid(), listenFDsStart)
	for _, k := range []string{"LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES"} {
		_ = os.Unsetenv(k)
	}
	return ls, err
}

// systemdListeners reads the activation variables with getenv and turns
// the descriptors from start on into listeners.
func systemdListeners(getenv func(string) string, pid, start int) ([]net.Listener, error) {
	fds := getenv("LISTEN_FDS")
	if fds == "" {
		return nil, nil
	}
	// The sockets are for another process, or for none in particular:
	// not ours to take.
	if getenv("LISTEN_PID") != strconv.Itoa(pid) {
		return nil, nil
	}
	n, err := strconv.Atoi(fds)
	if err != nil || n < 0 {
		return nil, fmt.Errorf("ipc: bad LISTEN_FDS %q", fds)
	}
	var names []string
	if s := getenv("LISTEN_FDNAMES"); s != "" {
		names = strings.Split(s, ":")
	}
	ls := make([]net.Listener, 0, n)
	for i := range n {
		fd := start + i
		name := "LISTEN_FD_" + strconv.Itoa(fd)
		if i < len(names) && names[i] != "" {
			name = names[i]
		}
		l, err := fileListener(fd, name)
		if err != nil {
			for _, l := range ls {
				_ = l.Close()
			}
			return nil, fmt.Errorf("ipc: socket %s from systemd: %w", name, err)
		}
		ls = append(ls, l)
	}
	return ls, nil
}

// fileListener makes a listener from the descriptor fd and closes fd: the
// listener holds a duplicate.
func fileListener(fd int, name string) (net.Listener, error) {
	closeOnExec(fd)
	f := os.NewFile(uintptr(fd), name)
	if f == nil {
		return nil, errors.New("invalid descriptor")
	}
	defer func() { _ = f.Close() }()
	return net.FileListener(f)
}
