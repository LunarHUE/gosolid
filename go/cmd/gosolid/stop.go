package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

// pidFile is where the Vite plugin records the dev server it runs,
// relative to the Go module directory, beside the server binary. It holds
// JSON: {"pid":123,"binary":"/abs/dir/.gosolid/tmp/server"}.
const pidFile = ".gosolid/tmp/server.pid"

// pidRecord is the content of pidFile.
type pidRecord struct {
	PID    int    `json:"pid"`
	Binary string `json:"binary"`
}

// stopOutcome is what stopServer found and did.
type stopOutcome int

const (
	stopMissing stopOutcome = iota // no PID file
	stopInvalid                    // a PID file that doesn't record a dev server; removed
	stopDead                       // the recorded PID isn't running; file removed
	stopForeign                    // the PID now runs another program, left alone; file removed
	stopStopped                    // the server was stopped; file removed
)

func runStop(args []string, stdout, stderr io.Writer) int {
	fset := flag.NewFlagSet("gosolid stop", flag.ContinueOnError)
	fset.SetOutput(stderr)
	dir := fset.String("dir", ".", "Go module directory, the go option's dir in vite.config.ts")
	timeout := fset.Duration("timeout", 5*time.Second, "how long the server gets to exit after SIGTERM before SIGKILL")
	fset.Usage = func() {
		_, _ = fmt.Fprintln(stderr, "Usage: gosolid stop [flags]\n\nStop the dev server the Vite plugin started, as "+pidFile+" records it.\nA PID that now belongs to another program is left alone.\n\nFlags:")
		fset.PrintDefaults()
	}
	if err := fset.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fset.NArg() > 0 {
		_, _ = fmt.Fprintf(stderr, "gosolid stop: unexpected argument %q\n", fset.Arg(0))
		fset.Usage()
		return 2
	}
	if *timeout <= 0 {
		_, _ = fmt.Fprintln(stderr, "gosolid stop: --timeout must be positive")
		return 2
	}
	wd, err := os.Getwd()
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "gosolid stop: %v\n", err)
		return 1
	}
	file := filepath.Join(absAgainst(wd, *dir), filepath.FromSlash(pidFile))
	outcome, pid, err := stopServer(context.Background(), file, *timeout)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "gosolid stop: %v\n", err)
		return 1
	}
	switch outcome {
	case stopMissing:
		_, _ = fmt.Fprintf(stdout, "no dev server recorded in %s\n", display(file))
	case stopInvalid:
		_, _ = fmt.Fprintf(stdout, "removed %s: it doesn't record a dev server\n", display(file))
	case stopDead:
		_, _ = fmt.Fprintf(stdout, "removed %s: pid %d isn't running\n", display(file), pid)
	case stopForeign:
		_, _ = fmt.Fprintf(stdout, "removed %s: pid %d now runs another program, left it running\n", display(file), pid)
	case stopStopped:
		_, _ = fmt.Fprintf(stdout, "stopped the dev server (pid %d)\n", pid)
	}
	return 0
}

// stopServer stops the server file records, if that PID still runs the
// recorded binary: SIGTERM to its process group, then SIGKILL after
// timeout. It removes file unless the server outlived SIGKILL, which is an
// error.
func stopServer(ctx context.Context, file string, timeout time.Duration) (stopOutcome, int, error) {
	rec, err := readPIDFile(file)
	outcome := stopInvalid
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return stopMissing, 0, nil
	case errors.Is(err, errNotRecord):
	case err != nil:
		return 0, 0, err
	default:
		outcome, err = stopRecord(ctx, rec, timeout)
		if err != nil {
			return 0, rec.PID, err
		}
	}
	if err := os.Remove(file); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return 0, 0, err
	}
	return outcome, rec.PID, nil
}

func stopRecord(ctx context.Context, rec pidRecord, timeout time.Duration) (stopOutcome, error) {
	alive, err := processAlive(rec.PID)
	if err != nil {
		return 0, err
	}
	if !alive {
		return stopDead, nil
	}
	if !runsBinary(ctx, rec.PID, rec.Binary) {
		return stopForeign, nil
	}
	signalServer(rec.PID, false)
	if !waitGone(rec.PID, timeout) {
		signalServer(rec.PID, true)
		if !waitGone(rec.PID, time.Second) {
			return 0, fmt.Errorf("pid %d is still running after SIGKILL", rec.PID)
		}
	}
	// Anything the server started that outlived it goes too.
	killGroup(rec.PID)
	return stopStopped, nil
}

var serverName = regexp.MustCompile(`^server(\.exe)?$`)

// errNotRecord says a PID file doesn't record a dev server.
var errNotRecord = errors.New("not a dev server record")

// readPIDFile reads file, failing with errNotRecord when it doesn't record
// a dev server.
func readPIDFile(file string) (pidRecord, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return pidRecord{}, err
	}
	var rec pidRecord
	if json.Unmarshal(data, &rec) != nil || !validRecord(rec, file) {
		return pidRecord{}, errNotRecord
	}
	return rec, nil
}

// validRecord reports whether rec names a PID above 1 and the server
// beside file, so an edited file can't point the identity check at another
// program.
func validRecord(rec pidRecord, file string) bool {
	if rec.PID <= 1 || !filepath.IsAbs(rec.Binary) || !serverName.MatchString(filepath.Base(rec.Binary)) {
		return false
	}
	a, errA := os.Stat(filepath.Dir(rec.Binary))
	b, errB := os.Stat(filepath.Dir(file))
	return errA == nil && errB == nil && os.SameFile(a, b)
}

// waitGone polls until pid has exited, for at most d.
func waitGone(pid int, d time.Duration) bool {
	deadline := time.Now().Add(d)
	for {
		if alive, err := processAlive(pid); err == nil && !alive {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(25 * time.Millisecond)
	}
}
