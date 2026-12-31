//go:build cgo

package main

import (
	"context"
	"fmt"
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
		{"-bundle", "x.js", "-memory-limit", "0"},
		{"-bundle", "x.js", "-heap-watermark", "lots"},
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

func TestByteSize(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want uint64 // 0 means an error
		str  string
	}{
		{"1000", 1000, "1000"},
		{"67108864", 64 << 20, "64MiB"},
		{"512KiB", 512 << 10, "512KiB"},
		{"64MiB", 64 << 20, "64MiB"},
		{"2GiB", 2 << 30, "2GiB"},
		{in: ""},
		{in: "0"},
		{in: "0MiB"},
		{in: "-1"},
		{in: "MiB"},
		{in: "1.5GiB"},
		{in: "64MB"},
		{in: "18446744073709551615KiB"},
	} {
		var b byteSize
		err := b.Set(tc.in)
		if (err == nil) != (tc.want != 0) || uint64(b) != tc.want {
			t.Errorf("Set(%q) = %d, %v, want %d", tc.in, b, err, tc.want)
		}
		if err == nil && b.String() != tc.str {
			t.Errorf("Set(%q).String() = %q, want %q", tc.in, b.String(), tc.str)
		}
	}
}

func TestHelpShowsLimits(t *testing.T) {
	var stderr strings.Builder
	if code := run(t.Context(), []string{"-h"}, &stderr); code != 0 {
		t.Errorf("-h: exit %d", code)
	}
	for _, want := range []string{"-memory-limit size", "(default 32MiB)", "-heap-watermark size", "(default 16MiB)"} {
		if !strings.Contains(stderr.String(), want) {
			t.Errorf("-h lacks %q:\n%s", want, stderr.String())
		}
	}
}

// Each flag reaches the engine limit it names, and leaving it out keeps
// that limit's default. The engine warns at load when the bundle's heap is
// over the watermark, and fails to load when it is over the memory limit.
func TestLimits(t *testing.T) {
	const warning = "exceeds HeapRecycleWatermarkBytes"
	for _, tc := range []struct {
		name    string
		heapMiB int
		args    []string
		code    int
		warn    string // the watermark in the warning, or empty for none
	}{
		{"defaults", 20, nil, 0, "watermark_bytes=16777216"},
		{"watermark raised", 20, []string{"-heap-watermark", "24MiB"}, 0, ""},
		{"watermark lowered", 4, []string{"-heap-watermark", "2097152"}, 0, "watermark_bytes=2097152"},
		{"over the default memory limit", 40, []string{"-heap-watermark", "48MiB"}, 1, ""},
		{"memory limit raised", 40, []string{"-memory-limit", "64MiB"}, 0, "watermark_bytes=16777216"},
		{"both raised", 40, []string{"-memory-limit", "64MiB", "-heap-watermark", "48MiB"}, 0, ""},
		{"memory limit lowered", 12, []string{"-memory-limit", "8MiB"}, 1, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, err := os.MkdirTemp("", "ssr")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(dir) })
			bundle := filepath.Join(dir, "ssr.js")
			src := fmt.Sprintf("globalThis.held = new Uint8Array(%d); globalThis.__render = () => __hostDone();", tc.heapMiB<<20)
			if err := os.WriteFile(bundle, []byte(src), 0o600); err != nil {
				t.Fatal(err)
			}
			// The bundle loads before the worker looks at ctx, so an ended
			// one makes run load, listen and stop.
			ctx, cancel := context.WithCancel(t.Context())
			cancel()
			var stderr strings.Builder
			args := append([]string{"-bundle", bundle, "-socket", filepath.Join(dir, "ssr.sock"), "-pool-size", "1"}, tc.args...)
			if code := run(ctx, args, &stderr); code != tc.code {
				t.Errorf("exit %d, want %d", code, tc.code)
			}
			log := stderr.String()
			if tc.code != 0 && !strings.Contains(log, "load bundle") {
				t.Error("the worker failed, but not on the bundle")
			}
			if strings.Contains(log, warning) != (tc.warn != "") || !strings.Contains(log, tc.warn) {
				t.Errorf("want warning %q", tc.warn)
			}
			if t.Failed() {
				t.Logf("stderr:\n%s", log)
			}
		})
	}
}

// Without -collator the bundle has no Intl.Collator.
func TestCollatorFlag(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{nil, "order=-1"},
		{[]string{"-collator"}, "order=1"},
	} {
		dir, err := os.MkdirTemp("", "ssr")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.RemoveAll(dir) })
		bundle := filepath.Join(dir, "ssr.js")
		const src = `console.log("order=" + "Zoe".localeCompare("apple", "de")); globalThis.__render = () => __hostDone();`
		if err := os.WriteFile(bundle, []byte(src), 0o600); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		var stderr strings.Builder
		args := append([]string{"-bundle", bundle, "-socket", filepath.Join(dir, "ssr.sock"), "-pool-size", "1"}, tc.args...)
		if code := run(ctx, args, &stderr); code != 0 || !strings.Contains(stderr.String(), tc.want) {
			t.Errorf("%q: exit %d, want 0 and %q; stderr %s", tc.args, code, tc.want, stderr.String())
		}
	}
}
