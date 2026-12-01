//go:build !unix

package main

import (
	"errors"
	"os"
	"os/exec"
)

// Without process groups or SIGTERM, only the direct child is stopped,
// and it is killed outright.
func setProcessGroup(*exec.Cmd) {}

func terminateGroup(p *os.Process) error {
	return killGroup(p)
}

func killGroup(p *os.Process) error {
	err := p.Kill()
	if errors.Is(err, os.ErrProcessDone) {
		return nil
	}
	return err
}
