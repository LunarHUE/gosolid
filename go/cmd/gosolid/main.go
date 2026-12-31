// Command gosolid is the GoSolid CLI.
//
//	gosolid gen      write capabilities.gen.d.ts from the app's registrations
//	gosolid stop     stop the dev server the Vite plugin started
//	gosolid version  print the version
//	gosolid help     print usage
//
// Dev supervision lives in the Vite plugin: gosolid({ go: { ... } }) in
// vite.config.ts builds, runs and restarts the Go server. gosolid stop
// stops a server that plugin left running, such as after Vite was killed.
package main

import (
	"fmt"
	"io"
	"os"
	"runtime/debug"
	"strings"
)

// version is set at link time with -ldflags "-X main.version=v0.1.0".
var version string

type command struct {
	name    string
	summary string
	run     func(args []string, stdout, stderr io.Writer) int
	flags   bool // takes flags, so run prints full usage for -h
}

func commands() []command {
	return []command{
		{"gen", "write capabilities.gen.d.ts from the app's registrations", runGen, true},
		{"stop", "stop the dev server the Vite plugin started", runStop, true},
		{"version", "print the version", runVersion, false},
		{"help", "print usage, or help for one command", runHelp, false},
	}
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run executes the CLI and returns the exit code: 0 on success, 1 when a
// command fails, 2 on a usage error.
func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return 2
	}
	name, rest := args[0], args[1:]
	switch name {
	case "-h", "-help", "--help":
		name = "help"
	case "-v", "-version", "--version":
		name = "version"
	}
	for _, c := range commands() {
		if c.name == name {
			return c.run(rest, stdout, stderr)
		}
	}
	_, _ = fmt.Fprintf(stderr, "gosolid: unknown command %q\n\n", name)
	usage(stderr)
	return 2
}

func usage(w io.Writer) {
	var b strings.Builder
	b.WriteString("Usage: gosolid <command> [arguments]\n\nCommands:\n")
	for _, c := range commands() {
		_, _ = fmt.Fprintf(&b, "  %-8s %s\n", c.name, c.summary)
	}
	_, _ = io.WriteString(w, b.String())
}

func runHelp(args []string, stdout, stderr io.Writer) int {
	switch len(args) {
	case 0:
		usage(stdout)
		return 0
	case 1:
		for _, c := range commands() {
			if c.name == args[0] {
				if c.flags {
					// Requested help goes to stdout, unlike <command> -h.
					return c.run([]string{"-h"}, stdout, stdout)
				}
				_, _ = fmt.Fprintf(stdout, "gosolid %s: %s\n", c.name, c.summary)
				return 0
			}
		}
		_, _ = fmt.Fprintf(stderr, "gosolid help: unknown command %q\n", args[0])
		return 2
	default:
		_, _ = fmt.Fprintln(stderr, "usage: gosolid help [command]")
		return 2
	}
}

func runVersion(args []string, stdout, stderr io.Writer) int {
	if len(args) > 0 {
		_, _ = fmt.Fprintln(stderr, "usage: gosolid version")
		return 2
	}
	_, _ = fmt.Fprintf(stdout, "gosolid %s\n", resolveVersion())
	return 0
}

// resolveVersion prefers the linker-set version, then the module version
// recorded by go install, then "(devel)".
func resolveVersion() string {
	if version != "" {
		return version
	}
	if info, ok := debug.ReadBuildInfo(); ok && info.Main.Version != "" {
		return info.Main.Version
	}
	return "(devel)"
}
