package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// alive reports whether pid is a running process. A zombie counts as
// gone: it has exited, and only its parent can reap it.
func alive(pid int) bool {
	if err := syscall.Kill(pid, 0); err != nil {
		return false
	}
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	// The state follows the parenthesized command name.
	s := string(stat)
	i := strings.LastIndexByte(s, ')')
	return i < 0 || i+2 >= len(s) || s[i+2] != 'Z'
}

func TestExecProcessStopReachesGrandchildren(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pid")
	var out syncBuffer
	r := execRunner{stdout: &out, stderr: &out}
	p, err := r.Start(procSpec{name: "sh", args: []string{"-c", "sleep 30 & echo $! > " + pidFile + "; wait"}})
	if err != nil {
		t.Fatal(err)
	}
	var pid int
	waitFor(t, "the grandchild pid", func() bool {
		b, err := os.ReadFile(pidFile)
		if err != nil || !strings.HasSuffix(string(b), "\n") {
			return false
		}
		pid, err = strconv.Atoi(strings.TrimSpace(string(b)))
		return err == nil
	})

	start := time.Now()
	p.Stop(10 * time.Second)
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("Stop took %v; SIGTERM should end the group at once", d)
	}
	select {
	case <-p.Done():
	default:
		t.Error("Done is open after Stop")
	}
	waitFor(t, "the grandchild to exit", func() bool { return !alive(pid) })
}

func TestExecProcessStopKillsAfterTimeout(t *testing.T) {
	var out syncBuffer
	r := execRunner{stdout: &out, stderr: &out}
	p, err := r.Start(procSpec{name: "sh", args: []string{"-c", `trap "" TERM; echo ready; while :; do sleep 0.05; done`}})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the trap", func() bool { return strings.Contains(out.String(), "ready") })

	const timeout = 300 * time.Millisecond
	start := time.Now()
	p.Stop(timeout)
	if d := time.Since(start); d < timeout {
		t.Errorf("Stop returned after %v, before the %v timeout", d, timeout)
	}
	var exitErr interface{ ExitCode() int }
	if !errors.As(p.Err(), &exitErr) || exitErr.ExitCode() != -1 {
		t.Errorf("Err = %v, want death by signal", p.Err())
	}
}

func TestExecProcessEnvAndDir(t *testing.T) {
	dir := t.TempDir()
	var out syncBuffer
	r := execRunner{stdout: &out, stderr: &out}
	p, err := r.Start(procSpec{
		name: "sh",
		args: []string{"-c", `echo "$SOLIDGO_DEV $(pwd) $HOME"`},
		dir:  dir,
		env:  []string{"SOLIDGO_DEV=http://127.0.0.1:5173"},
	})
	if err != nil {
		t.Fatal(err)
	}
	<-p.Done()
	if p.Err() != nil {
		t.Fatal(p.Err())
	}
	want := "http://127.0.0.1:5173 " + dir + " " + os.Getenv("HOME") + "\n"
	if got := out.String(); got != want {
		t.Errorf("output = %q, want %q", got, want)
	}
}

func TestExecRunnerRunCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	var out syncBuffer
	r := execRunner{stdout: &out, stderr: &out}
	errc := make(chan error, 1)
	go func() { errc <- r.Run(ctx, procSpec{name: "sh", args: []string{"-c", "sleep 30 & wait"}}) }()
	time.Sleep(100 * time.Millisecond)
	cancel()
	select {
	case err := <-errc:
		if err == nil {
			t.Error("Run returned nil after cancel")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Run did not return after cancel")
	}
	if err := r.Run(t.Context(), procSpec{name: "sh", args: []string{"-c", "exit 3"}}); err == nil {
		t.Error("Run returned nil for exit 3")
	}
}
