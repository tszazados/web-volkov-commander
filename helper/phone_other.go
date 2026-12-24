//go:build !windows

package main

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"time"
)

// Linuxon (Wayland) a háttérben futó program nem láthatja a vágólapot, ezért innen csak fogadni lehet.
const canWatchClip = false

func clipWriter(kind string) []string {
	candidates := [][]string{}
	if os.Getenv("WAYLAND_DISPLAY") != "" {
		candidates = append(candidates, []string{"wl-copy", "--type", kind})
	}
	if os.Getenv("DISPLAY") != "" {
		if kind == clipText {
			kind = "UTF8_STRING"
		}
		candidates = append(candidates, []string{"xclip", "-selection", "clipboard", "-t", kind, "-i"})
	}
	if runtime.GOOS == "darwin" && kind == clipText {
		candidates = append(candidates, []string{"pbcopy"})
	}
	for _, candidate := range candidates {
		if program, err := exec.LookPath(candidate[0]); err == nil {
			return append([]string{program}, candidate[1:]...)
		}
	}
	return nil
}

func canWriteClip() bool { return clipWriter(clipText) != nil }

func writeClip(content clipContent) error {
	writer := clipWriter(content.Type)
	if writer == nil {
		return fail("install wl-clipboard or xclip")
	}
	// A program a háttérben tovább él, és ő adja oda a tartalmat; a kimenetét ezért nem szabad megvárni.
	command := exec.Command(writer[0], writer[1:]...)
	command.Stdin = bytes.NewReader(content.Data)
	command.WaitDelay = time.Second
	if err := command.Run(); err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		return fail(writer[0] + ": " + err.Error())
	}
	return nil
}

func readClip() (*clipContent, error) { return nil, nil }
