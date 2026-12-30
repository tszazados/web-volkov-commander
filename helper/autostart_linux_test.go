package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAutostartFile(t *testing.T) {
	home := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", home)
	if autostartEnabled() {
		t.Fatal("on in an empty home")
	}
	if err := autostartSwitch(false); err != nil { // ami nincs bekapcsolva, azt kikapcsolni sem hiba
		t.Fatal(err)
	}
	if err := setAutostart(true); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(home, "autostart", "tszazados-web-commander.desktop"))
	if err != nil || !autostartEnabled() {
		t.Fatal(err)
	}
	program, _ := os.Executable()
	if want := "\nExec=\"" + program + "\" -background\n"; !strings.Contains(string(data), want) {
		t.Errorf("%q is not in %q", want, data)
	}
	if err := autostartSwitch(false); err != nil || autostartEnabled() {
		t.Error("still on", err)
	}
}
