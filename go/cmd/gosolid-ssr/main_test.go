//go:build cgo

package main

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUsage(t *testing.T) {
	for _, args := range [][]string{
		{},
		{"-bundle", "x.js", "extra"},
		{"-bundle", "x.js", "-socket-mode", "999"},
		{"-bundle", "x.js", "-log-level", "loud"},
		{"-nope"},
	} {
		var stderr strings.Builder
		if code := run(t.Context(), args, &stderr); code != 2 {
			t.Errorf("%q: exit %d, want 2; stderr %s", args, code, stderr.String())
		}
	}
	var stderr strings.Builder
	if code := run(t.Context(), []string{"-bundle", "/nonexistent/ssr.js", "-socket", "x.sock"}, &stderr); code != 1 {
		t.Errorf("missing bundle: exit %d", code)
	}
}

// The worker listens with the mode asked for and exits 0 when its context
// ends.
func TestRun(t *testing.T) {
	dir, err := os.MkdirTemp("", "ssr")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	bundle := filepath.Join(dir, "ssr.js")
	if err := os.WriteFile(bundle, []byte(`globalThis.__render = () => __hostDone();`), 0o600); err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(dir, "ssr.sock")

	ctx, cancel := context.WithCancel(t.Context())
	var stderr strings.Builder
	exit := make(chan int, 1)
	go func() {
		exit <- run(ctx, []string{"-bundle", bundle, "-socket", sock, "-socket-mode", "660", "-fresh-context"}, &stderr)
	}()

	deadline := time.Now().Add(5 * time.Second)
	for {
		var d net.Dialer
		c, err := d.DialContext(t.Context(), "unix", sock)
		if err == nil {
			_ = c.Close()
			break
		}
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("worker never listened: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	fi, err := os.Stat(sock)
	if err != nil || fi.Mode().Perm() != 0o660 {
		t.Errorf("socket mode = %v, %v", fi.Mode().Perm(), err)
	}
	cancel()
	if code := <-exit; code != 0 {
		t.Errorf("exit %d; stderr %s", code, stderr.String())
	}
	if !strings.Contains(stderr.String(), "fresh_context=true") {
		t.Errorf("startup log lacks fresh_context: %s", stderr.String())
	}
}
