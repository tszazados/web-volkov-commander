package main

import (
	"os/exec"
	"syscall"
)

// detachConsole: ne villanjon fel konzolablak.
func detachConsole(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
}
