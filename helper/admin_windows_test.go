package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// Ahol a próba maga is rendszergazda (a CI-n), ott a Windows nem kérdez, de ugyanúgy indul el a másodpéldány.
func TestWindowsAdministrator(t *testing.T) {
	if !windows.GetCurrentProcessToken().IsElevated() {
		t.Skip("Windows would ask for a permission")
	}
	server := startHelper(t, false)
	folder := t.TempDir()
	conn, err := elevate(context.Background(), "mkdir")
	if err != nil {
		t.Fatal(err)
	}
	id, err := openPermit("mkdir", "Bearer "+pageToken, conn)
	if err != nil {
		t.Fatal(err)
	}
	ask := func(name string) string {
		response := post(context.Background(), t, server, map[string]string{"action": "mkdir", "path": toClient(folder), "name": name, "permit": id})
		defer response.Body.Close()
		data, _ := io.ReadAll(response.Body)
		return string(data)
	}
	for _, name := range []string{"one", "two"} {
		answer := ask(name)
		if info, err := os.Stat(filepath.Join(folder, name)); err != nil || !info.IsDir() {
			t.Fatal(err, answer)
		}
	}
	post(context.Background(), t, server, map[string]string{"action": "permitend", "permit": id}).Body.Close()
	if answer := ask("three"); !strings.Contains(answer, errPermitOver.message) {
		t.Fatal(answer)
	}
	// A kapcsolat bontására kilép: utána a saját programfájlja törölhető.
	program, _ := os.Executable()
	copied := filepath.Join(folder, "copy.exe")
	data, err := os.ReadFile(program)
	if err == nil {
		err = os.WriteFile(copied, data, 0o755)
	}
	if err != nil {
		t.Fatal(err)
	}
	process, err := runAsAdministrator(copied, "-admin mkdir -admin-call 1:a:b") // ott senki sem vár rá
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(process)
	if event, _ := windows.WaitForSingleObject(process, uint32(20*time.Second/time.Millisecond)); event != windows.WAIT_OBJECT_0 {
		t.Fatal("still running")
	}
}
