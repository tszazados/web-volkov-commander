package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// TestWindowsPhones: az adb elindul (a CI gépén ott az Android SDK), és a kérés nem akad meg a tovább futó kiszolgálón.
func TestWindowsPhones(t *testing.T) {
	program := adbProgram()
	if program == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("this computer has no adb")
		}
		t.Skip("this computer has no adb")
	}
	setup(t)
	if conn, err := adbDial(); err == nil {
		conn.Close()
		t.Skip("adb is already running")
	}
	defer func() { _ = exec.Command(program, "kill-server").Run() }()
	if answer := call(t, map[string]string{"action": "phones"}); answer["adb"] != false {
		t.Fatalf("it runs already: %v", answer)
	}
	started := time.Now()
	answer := call(t, map[string]string{"action": "phones", "start": "1"})
	t.Logf("%s: %v in %v", program, answer, time.Since(started))
	if answer["adb"] != true || len(answer["phones"].([]any)) != 0 {
		t.Fatalf("%v", answer)
	}
	if answer := call(t, map[string]string{"action": "phones"}); answer["adb"] != true {
		t.Fatalf("it has stopped: %v", answer)
	}
}

// TestWindowsPlatformTools: a segédprogram mellé kicsomagolt platform-tools mappa is jó.
func TestWindowsPlatformTools(t *testing.T) {
	for _, name := range []string{"PATH", "ANDROID_HOME", "ANDROID_SDK_ROOT", "LOCALAPPDATA", "USERPROFILE"} {
		t.Setenv(name, t.TempDir())
	}
	program, err := os.Executable()
	must(t, err)
	folder := filepath.Join(filepath.Dir(program), "platform-tools")
	if _, err := os.Stat(folder); err == nil {
		t.Skip("there is one already")
	}
	must(t, os.Mkdir(folder, 0o755))
	defer os.RemoveAll(folder)
	must(t, os.WriteFile(filepath.Join(folder, "adb.exe"), []byte("x"), 0o755))
	if found := adbProgram(); found != filepath.Join(folder, "adb.exe") {
		t.Fatalf("found: %q", found)
	}
}
