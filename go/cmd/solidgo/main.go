// Command solidgo is the SolidGo CLI.
//
//	solidgo dev      run the Go server against the Vite dev server
//	solidgo gen      write capabilities.gen.ts from the app's registrations
//	solidgo build    build the client, the SSR bundle and the Go binary
//	solidgo version  print the version
//	solidgo help     print usage
//
// dev, gen and build are not implemented yet.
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
}

func commands() []command {
	return []command{
		{"dev", "run the Go server against the Vite dev server", notImplemented("dev")},
		{"gen", "write capabilities.gen.ts from the app's registrations", notImplemented("gen")},
		{"build", "build the client, the SSR bundle and the Go binary", notImplemented("build")},
		{"version", "print the version", runVersion},
		{"help", "print usage, or help for one command", runHelp},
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
	_, _ = fmt.Fprintf(stderr, "solidgo: unknown command %q\n\n", name)
	usage(stderr)
	return 2
}

func usage(w io.Writer) {
	var b strings.Builder
	b.WriteString("Usage: solidgo <command> [arguments]\n\nCommands:\n")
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
				_, _ = fmt.Fprintf(stdout, "solidgo %s: %s\n", c.name, c.summary)
				return 0
			}
		}
		_, _ = fmt.Fprintf(stderr, "solidgo help: unknown command %q\n", args[0])
		return 2
	default:
		_, _ = fmt.Fprintln(stderr, "usage: solidgo help [command]")
		return 2
	}
}

func runVersion(args []string, stdout, stderr io.Writer) int {
	if len(args) > 0 {
		_, _ = fmt.Fprintln(stderr, "usage: solidgo version")
		return 2
	}
	_, _ = fmt.Fprintf(stdout, "solidgo %s\n", resolveVersion())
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

func notImplemented(name string) func([]string, io.Writer, io.Writer) int {
	return func(_ []string, _, stderr io.Writer) int {
		_, _ = fmt.Fprintf(stderr, "solidgo %s: not implemented yet\n", name)
		return 1
	}
}
