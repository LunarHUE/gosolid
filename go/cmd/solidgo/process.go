package main

import (
	"context"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
)

// procSpec describes a child process.
type procSpec struct {
	name string
	args []string
	dir  string
	env  []string // added to solidgo's own environment
}

func (s procSpec) String() string {
	return strings.Join(append([]string{s.name}, s.args...), " ")
}

// runner starts child processes. dev and build take one so tests can
// swap in a fake.
type runner interface {
	// Run runs spec to completion. Canceling ctx kills it.
	Run(ctx context.Context, spec procSpec) error
	// Start starts spec and returns without waiting for it to exit.
	Start(spec procSpec) (process, error)
}

// process is a child started by runner.Start.
type process interface {
	// Done is closed once the process has exited.
	Done() <-chan struct{}
	// Err is the exit error. It is valid once Done is closed.
	Err() error
	// Stop asks the process and its children to exit, kills them if they
	// are still running after timeout, and waits for the process.
	Stop(timeout time.Duration)
}

// execRunner runs real commands, each in its own process group so that
// Stop reaches the grandchildren too (bun starts vite, go run starts the
// binary).
type execRunner struct {
	stdout, stderr io.Writer
}

func (r execRunner) command(ctx context.Context, spec procSpec) *exec.Cmd {
	cmd := exec.CommandContext(ctx, spec.name, spec.args...)
	cmd.Dir = spec.dir
	if len(spec.env) > 0 {
		cmd.Env = append(os.Environ(), spec.env...)
	}
	cmd.Stdout, cmd.Stderr = r.stdout, r.stderr
	// A grandchild holding stdout open must not keep Wait from returning.
	cmd.WaitDelay = time.Second
	setProcessGroup(cmd)
	return cmd
}

func (r execRunner) Run(ctx context.Context, spec procSpec) error {
	cmd := r.command(ctx, spec)
	cmd.Cancel = func() error { return killGroup(cmd.Process) }
	return cmd.Run()
}

func (r execRunner) Start(spec procSpec) (process, error) {
	// Stop ends the process, not a context: a canceled context would
	// skip the graceful SIGTERM.
	cmd := r.command(context.Background(), spec)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &execProcess{cmd: cmd, done: make(chan struct{})}
	go func() {
		p.err = cmd.Wait()
		close(p.done)
	}()
	return p, nil
}

type execProcess struct {
	cmd  *exec.Cmd
	done chan struct{}
	err  error
}

func (p *execProcess) Done() <-chan struct{} { return p.done }

func (p *execProcess) Err() error { return p.err }

func (p *execProcess) Stop(timeout time.Duration) {
	select {
	case <-p.done:
	default:
		_ = terminateGroup(p.cmd.Process)
		timer := time.NewTimer(timeout)
		defer timer.Stop()
		select {
		case <-p.done:
		case <-timer.C:
			_ = killGroup(p.cmd.Process)
			<-p.done
		}
	}
	// Children that outlived the process leader go too.
	_ = killGroup(p.cmd.Process)
}
