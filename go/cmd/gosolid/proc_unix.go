//go:build unix

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// processAlive reports whether pid exists, whether or not this user may
// signal it.
func processAlive(pid int) (bool, error) {
	err := syscall.Kill(pid, 0)
	switch {
	case err == nil, errors.Is(err, syscall.EPERM):
		return true, nil
	case errors.Is(err, syscall.ESRCH):
		return false, nil
	default:
		return false, err
	}
}

// runsBinary reports whether pid runs binary. Linux names the executable
// in /proc/<pid>/exe, with symlinks resolved and " (deleted)" after the
// binary was rebuilt. Elsewhere ps prints the command line, which starts
// with the path the Vite plugin spawned.
func runsBinary(ctx context.Context, pid int, binary string) bool {
	if runtime.GOOS == "linux" {
		exe, err := os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
		if err != nil {
			return false
		}
		dir, err := filepath.EvalSymlinks(filepath.Dir(binary))
		if err != nil {
			return false
		}
		return strings.TrimSuffix(exe, " (deleted)") == filepath.Join(dir, filepath.Base(binary))
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ps", "-ww", "-p", strconv.Itoa(pid), "-o", "command=").Output()
	if err != nil {
		return false
	}
	command := strings.TrimSpace(string(out))
	return command == binary || strings.HasPrefix(command, binary+" ")
}

// signalServer sends SIGTERM, or SIGKILL if kill is set, to the server's
// process group, or to the process alone if it doesn't lead one.
func signalServer(pid int, kill bool) {
	sig := syscall.SIGTERM
	if kill {
		sig = syscall.SIGKILL
	}
	if syscall.Kill(-pid, sig) != nil {
		_ = syscall.Kill(pid, sig)
	}
}

// killGroup kills what is left of the server's process group. It never
// signals pid alone, which may already belong to another program.
func killGroup(pid int) {
	_ = syscall.Kill(-pid, syscall.SIGKILL)
}
