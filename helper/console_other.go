//go:build !windows

package main

import "os/exec"

func detachConsole(command *exec.Cmd) {}
