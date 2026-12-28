package main

import (
	"runtime"
	"testing"
)

func TestLabelElsewhere(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("see TestWindowsLabel")
	}
	if code, data := ask(t, map[string]string{"action": "label", "path": "pc:/"}, nil); code != 400 {
		t.Fatalf("%d %s", code, data)
	}
}
