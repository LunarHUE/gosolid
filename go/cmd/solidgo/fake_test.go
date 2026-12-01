package main

import (
	"context"
	"io"
	"slices"
	"strings"
	"sync"
	"time"
)

// fakeRunner records what dev and build run, in one ordered log shared
// with fakeGen. Started processes run until stopped or told to exit.
type fakeRunner struct {
	mu     sync.Mutex
	events []string
	procs  []*fakeProcess
	// runErr, if set, decides the result of each Run.
	runErr func(spec procSpec) error
	// replace shortens paths in the log, old to new.
	replace []string
}

func (r *fakeRunner) record(e string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.replace) > 0 {
		e = strings.NewReplacer(r.replace...).Replace(e)
	}
	r.events = append(r.events, e)
}

func (r *fakeRunner) log() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.events)
}

func (r *fakeRunner) started() []*fakeProcess {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.procs)
}

func (r *fakeRunner) Run(_ context.Context, spec procSpec) error {
	r.record("run " + spec.String())
	if r.runErr != nil {
		return r.runErr(spec)
	}
	return nil
}

func (r *fakeRunner) Start(spec procSpec) (process, error) {
	p := &fakeProcess{r: r, spec: spec, done: make(chan struct{})}
	r.record("start " + spec.String())
	r.mu.Lock()
	r.procs = append(r.procs, p)
	r.mu.Unlock()
	return p, nil
}

// gen is a genOnce stand-in that logs "gen" and returns err.
func (r *fakeRunner) gen(err func() error) func(context.Context, genOptions, io.Writer) error {
	return func(context.Context, genOptions, io.Writer) error {
		r.record("gen")
		if err != nil {
			return err()
		}
		return nil
	}
}

type fakeProcess struct {
	r    *fakeRunner
	spec procSpec
	done chan struct{}
	once sync.Once
	err  error
}

func (p *fakeProcess) Done() <-chan struct{} { return p.done }

func (p *fakeProcess) Err() error { return p.err }

func (p *fakeProcess) Stop(time.Duration) {
	p.once.Do(func() {
		p.r.record("stop " + p.spec.name)
		close(p.done)
	})
	<-p.done
}

// exit makes the process exit by itself with err.
func (p *fakeProcess) exit(err error) {
	p.once.Do(func() {
		p.err = err
		close(p.done)
	})
}

func (p *fakeProcess) stopped() bool {
	select {
	case <-p.done:
		return true
	default:
		return false
	}
}
