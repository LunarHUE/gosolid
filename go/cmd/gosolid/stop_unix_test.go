//go:build unix

package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"testing"
	"time"
)

// helperEnv makes the test binary act as a dev server: print ready and
// sleep, ignoring SIGTERM when it is "stubborn".
const helperEnv = "GOSOLID_STOP_HELPER"

func TestMain(m *testing.M) {
	switch os.Getenv(helperEnv) {
	case "":
	case "stubborn":
		signal.Ignore(syscall.SIGTERM)
		fallthrough
	default:
		fmt.Println("ready")
		time.Sleep(time.Hour)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// copyTestBinary installs this test binary at to, so it can run as the
// dev server.
func copyTestBinary(t *testing.T, to string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	src, err := os.Open(self)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = src.Close() }()
	dst, err := os.OpenFile(to, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(dst, src); err != nil {
		t.Fatal(err)
	}
	if err := dst.Close(); err != nil {
		t.Fatal(err)
	}
}

type helper struct {
	pid  int
	done chan *os.ProcessState
}

// startHelper runs binary as a dev server in its own process group, the
// way the Vite plugin does, and waits for it to say ready.
func startHelper(t *testing.T, binary, mode string) helper {
	t.Helper()
	cmd := exec.CommandContext(context.Background(), binary)
	cmd.Env = append(os.Environ(), helperEnv+"="+mode)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if line, err := bufio.NewReader(out).ReadString('\n'); err != nil || line != "ready\n" {
		t.Fatalf("helper said %q, %v", line, err)
	}
	h := helper{pid: cmd.Process.Pid, done: make(chan *os.ProcessState, 1)}
	// Reaping it here keeps an exited helper from lingering as a zombie that
	// still answers kill(pid, 0).
	go func() {
		_ = cmd.Wait()
		h.done <- cmd.ProcessState
	}()
	t.Cleanup(func() {
		_ = syscall.Kill(-h.pid, syscall.SIGKILL)
	})
	return h
}

func (h helper) exited(t *testing.T) *os.ProcessState {
	t.Helper()
	select {
	case state := <-h.done:
		return state
	case <-time.After(5 * time.Second):
		t.Fatal("the helper is still running")
		return nil
	}
}

func signaled(state *os.ProcessState) syscall.Signal {
	if ws, ok := state.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return ws.Signal()
	}
	return 0
}

func TestStopStopsTheServer(t *testing.T) {
	dir, binary, file := project(t)
	copyTestBinary(t, binary)
	h := startHelper(t, binary, "serve")
	writeRecord(t, file, pidRecord{PID: h.pid, Binary: binary})
	code, stdout, stderr := runStopIn(t, dir)
	if code != 0 || stdout != fmt.Sprintf("stopped the dev server (pid %d)\n", h.pid) || stderr != "" {
		t.Errorf("stop = %d, %q, %q", code, stdout, stderr)
	}
	if sig := signaled(h.exited(t)); sig != syscall.SIGTERM {
		t.Errorf("the server got %v, want SIGTERM", sig)
	}
	if _, err := os.Stat(file); !errors.Is(err, fs.ErrNotExist) {
		t.Error("the PID file is still there")
	}
}

func TestStopKillsAServerThatIgnoresSIGTERM(t *testing.T) {
	_, binary, file := project(t)
	copyTestBinary(t, binary)
	h := startHelper(t, binary, "stubborn")
	writeRecord(t, file, pidRecord{PID: h.pid, Binary: binary})
	began := time.Now()
	outcome, pid, err := stopServer(context.Background(), file, 200*time.Millisecond)
	if err != nil || outcome != stopStopped || pid != h.pid {
		t.Fatalf("stopServer = %v, %d, %v", outcome, pid, err)
	}
	if took := time.Since(began); took < 150*time.Millisecond {
		t.Errorf("stopped after %v, before the timeout", took)
	}
	if sig := signaled(h.exited(t)); sig != syscall.SIGKILL {
		t.Errorf("the server got %v, want SIGKILL", sig)
	}
}

func TestStopKnowsARebuiltServer(t *testing.T) {
	_, binary, file := project(t)
	copyTestBinary(t, binary)
	h := startHelper(t, binary, "serve")
	copyTestBinary(t, binary+".new")
	if err := os.Rename(binary+".new", binary); err != nil {
		t.Fatal(err)
	}
	writeRecord(t, file, pidRecord{PID: h.pid, Binary: binary})
	if outcome, _, err := stopServer(context.Background(), file, 5*time.Second); err != nil || outcome != stopStopped {
		t.Fatalf("stopServer = %v, %v", outcome, err)
	}
	h.exited(t)
}

func TestStopLeavesARecycledPIDAlone(t *testing.T) {
	dir, binary, file := project(t)
	// Another program now holds the PID: the test binary at its own path.
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	h := startHelper(t, self, "serve")
	writeRecord(t, file, pidRecord{PID: h.pid, Binary: binary})
	code, stdout, _ := runStopIn(t, dir)
	if code != 0 || !strings.Contains(stdout, fmt.Sprintf("pid %d now runs another program, left it running", h.pid)) {
		t.Errorf("stop = %d, %q", code, stdout)
	}
	select {
	case <-h.done:
		t.Error("stop killed a process that isn't the dev server")
	case <-time.After(200 * time.Millisecond):
	}
	if _, err := os.Stat(file); !errors.Is(err, fs.ErrNotExist) {
		t.Error("the PID file is still there")
	}
}

func TestStopRemovesTheRecordOfAGoneServer(t *testing.T) {
	dir, binary, file := project(t)
	copyTestBinary(t, binary)
	h := startHelper(t, binary, "serve")
	_ = syscall.Kill(h.pid, syscall.SIGKILL)
	h.exited(t)
	writeRecord(t, file, pidRecord{PID: h.pid, Binary: binary})
	code, stdout, _ := runStopIn(t, dir)
	if code != 0 || !strings.Contains(stdout, fmt.Sprintf("pid %d isn't running", h.pid)) {
		t.Errorf("stop = %d, %q", code, stdout)
	}
	if _, err := os.Stat(file); !errors.Is(err, fs.ErrNotExist) {
		t.Error("the PID file is still there")
	}
}
