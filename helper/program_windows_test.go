package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A kész, ablakos program: parancs és Enter egy fájlon, aztán egy újabb verzió átveszi a helyét.
func TestWindowsProgram(t *testing.T) {
	folder := t.TempDir()
	appData := filepath.Join(folder, "appdata")
	build := func(version string) string {
		program := filepath.Join(folder, "helper-"+version+".exe")
		if out, err := exec.Command("go", "build", "-ldflags", "-H windowsgui -X main.version="+version, "-o", program, ".").CombinedOutput(); err != nil {
			t.Fatalf("build: %v %s", err, out)
		}
		return program
	}
	old, newer := build("0.12.0"), build("0.13.0")
	saved, _ := json.Marshal(settings{Pairings: []pairing{{Origin: pageOrigin, TokenHash: hashToken(pageToken)}}})
	if err := os.MkdirAll(filepath.Join(appData, "web-volkov-commander"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appData, "web-volkov-commander", "helper.json"), saved, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "http://127.0.0.1:36799"
	start := func(program string, arguments ...string) *exec.Cmd {
		command := exec.Command(program, append([]string{"-port", "36799"}, arguments...)...)
		command.Env = append(os.Environ(), "APPDATA="+appData)
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		return command
	}
	_ = start(old, "-commands", "on").Wait()
	waitVersion := func(want string) {
		t.Helper()
		last := ""
		for wait := 0; wait < 100; wait++ {
			if response, err := http.Get(address + "/hello"); err == nil {
				var hello struct{ Version string }
				_ = json.NewDecoder(response.Body).Decode(&hello)
				response.Body.Close()
				if last = hello.Version; last == want {
					return
				}
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("running: %q, not %q", last, want)
	}
	send := func(params url.Values) string {
		t.Helper()
		request, _ := http.NewRequest("POST", address+"/api", strings.NewReader(params.Encode()))
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		request.Header.Set("Origin", pageOrigin)
		request.Header.Set("Authorization", "Bearer "+pageToken)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		data, _ := io.ReadAll(response.Body)
		if response.StatusCode != 200 {
			t.Fatalf("%v: %d %s", params, response.StatusCode, data)
		}
		return string(data)
	}
	appears := func(name string) {
		t.Helper()
		for wait := 0; wait < 150; wait++ {
			if _, err := os.Stat(filepath.Join(folder, name)); err == nil {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("%s: the program didn't run", name)
	}

	first := start(old, "-background")
	defer first.Process.Kill()
	waitVersion("0.12.0")
	client := localFiles{}.client
	if out := send(url.Values{"action": {"run"}, "path": {client(folder)}, "command": {"echo 1 > futott.txt"}}); !strings.Contains(out, "cwd") {
		t.Fatal(out)
	}
	appears("futott.txt")
	if err := os.WriteFile(filepath.Join(folder, "próba program.cmd"), []byte("@echo 1 > \"%~dp0megnyilt.txt\"\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	send(url.Values{"action": {"open"}, "path": {client(filepath.Join(folder, "próba program.cmd"))}})
	appears("megnyilt.txt")
	// Beírva és Enterrel is elindul egy ablakos program, és a többi ablak fölé kerül.
	for _, action := range []string{"run", "open"} {
		before := visibleWindows()
		params := url.Values{"action": {action}, "path": {client(folder)}, "command": {"charmap"}}
		if action == "open" {
			params.Set("path", client(filepath.Join(systemFolder(), "charmap.exe")))
		}
		began := time.Now()
		send(params)
		shown := false
		for wait := 0; wait < 100 && !shown; wait++ {
			for window, owner := range visibleWindows() {
				if _, was := before[window]; !was && strings.EqualFold(programOf(owner), "charmap.exe") {
					shown = true
				}
			}
			time.Sleep(100 * time.Millisecond)
		}
		_ = exec.Command("taskkill", "/f", "/im", "charmap.exe").Run()
		if !shown || time.Since(began) > 20*time.Second {
			t.Errorf("%s charmap: shown %v after %v", action, shown, time.Since(began))
		}
	}

	second := start(newer, "-background")
	defer second.Process.Kill()
	waitVersion("0.13.0")
	fmt.Println(first.Wait())
	third := start(old, "-background") // a régebbi nem szorítja ki az újat
	_ = third.Wait()
	waitVersion("0.13.0")
}
