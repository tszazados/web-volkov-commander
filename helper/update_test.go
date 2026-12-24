package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func signedManifest(key ed25519.PrivateKey, version string, program []byte) string {
	sum := sha256.Sum256(program)
	text := updateHeader + version + "\n" + platform + " " + hex.EncodeToString(sum[:]) + " helper\n"
	return text + "signature " + base64.StdEncoding.EncodeToString(ed25519.Sign(key, []byte(text))) + "\n"
}

func TestManifest(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(nil)
	good := signedManifest(private, "v9.0.0", []byte("x"))
	if _, _, err := readManifest(good); err == nil {
		t.Fatal("the real key accepted a foreign signature")
	}
	updateKey = base64.StdEncoding.EncodeToString(public)
	defer func() { updateKey = "" }()
	if got, _, err := readManifest(good); err != nil || got != "v9.0.0" {
		t.Fatal(got, err)
	}
	for _, bad := range []string{"", strings.Replace(good, "9.0.0", "9.0.1", 1), good[:len(good)-20], strings.Replace(good, "signature ", "", 1), strings.Replace(good, "\n"+platform, "\nother/cpu 00 x\n"+platform, 1)} {
		if _, _, err := readManifest(bad); err == nil {
			t.Errorf("accepted: %q", bad)
		}
	}
}

// A valódi program: átveszi az új változatot, a rosszat nem, aztán kicseréli magát, és az új fut tovább.
func TestUpgradeWindowsToo(t *testing.T) {
	folder := t.TempDir()
	public, private, _ := ed25519.GenerateKey(nil)
	suffix, flags := "", ""
	if runtime.GOOS == "windows" {
		suffix, flags = ".exe", "-H windowsgui "
	}
	build := func(version string) string {
		program := filepath.Join(folder, "build-"+version+suffix)
		out, err := exec.Command("go", "build", "-ldflags", flags+"-X main.version="+version+" -X main.updateKey="+base64.StdEncoding.EncodeToString(public), "-o", program, ".").CombinedOutput()
		if err != nil {
			t.Fatalf("build: %v %s", err, out)
		}
		return program
	}
	program := filepath.Join(folder, "helper program"+suffix)
	if err := os.Rename(build("v0.14.0"), program); err != nil {
		t.Fatal(err)
	}
	newer, err := os.ReadFile(build("v0.15.0"))
	if err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(folder, "config", "web-volkov-commander")
	saved, _ := json.Marshal(settings{Pairings: []pairing{{Origin: pageOrigin, TokenHash: hashToken(pageToken), Commands: true}}})
	_ = os.MkdirAll(config, 0o700)
	if err := os.WriteFile(filepath.Join(config, "helper.json"), saved, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "http://127.0.0.1:36798"
	command := exec.Command(program, "-port", "36798", "-background")
	command.Env = append(os.Environ(), "APPDATA="+filepath.Dir(config), "XDG_CONFIG_HOME="+filepath.Dir(config), "DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent")
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = command.Process.Kill()
		if runtime.GOOS == "windows" {
			_ = exec.Command("taskkill", "/f", "/im", filepath.Base(program)).Run()
			time.Sleep(time.Second)
		}
	}()
	waitVersion := func(want string) {
		t.Helper()
		last := ""
		for wait := 0; wait < 200; wait++ {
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
	send := func(step, manifest, version string, body []byte, token string) (int, string) {
		t.Helper()
		params := url.Values{"action": {"update"}, "step": {step}, "manifest": {manifest}, "version": {version}}
		request, _ := http.NewRequest("POST", address+"/api?"+params.Encode(), bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/octet-stream")
		request.Header.Set("Origin", pageOrigin)
		request.Header.Set("Authorization", "Bearer "+token)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		data, _ := io.ReadAll(response.Body)
		return response.StatusCode, string(data)
	}
	waitVersion("v0.14.0")
	manifest := signedManifest(private, "v0.15.0", newer)
	_, foreign, _ := ed25519.GenerateKey(nil)
	refused := func(name string, status int, answer string) {
		t.Helper()
		if status == 200 {
			t.Errorf("%s: accepted: %s", name, answer)
		}
	}
	for _, test := range []struct {
		name, manifest, token string
		body                  []byte
	}{
		{"unpaired", manifest, "foreign", newer},
		{"damaged", manifest, pageToken, newer[:len(newer)-1]},
		{"foreign key", signedManifest(foreign, "v0.15.0", newer), pageToken, newer},
		{"older", signedManifest(private, "v0.13.0", newer), pageToken, newer},
		{"same", signedManifest(private, "v0.14.0", newer), pageToken, newer},
	} {
		status, answer := send("file", test.manifest, "", test.body, test.token)
		refused(test.name, status, answer)
	}
	status, answer := send("install", "", "v0.15.0", nil, pageToken)
	refused("nothing to install", status, answer)
	// A jegyzék mást ígér, mint amit a program magáról mond: a régi marad.
	if status, answer := send("file", signedManifest(private, "v0.14.5", newer), "", newer, pageToken); status != 200 {
		t.Fatal(answer)
	}
	status, answer = send("install", "", "v0.14.5", nil, pageToken)
	refused("wrong program", status, answer)
	waitVersion("v0.14.0")

	if status, answer := send("file", manifest, "", newer, pageToken); status != 200 || !strings.Contains(answer, `"ready":true`) {
		t.Fatal(status, answer)
	}
	if status, answer := send("check", manifest, "", nil, pageToken); status != 200 || !strings.Contains(answer, `"ready":true`) {
		t.Fatal(status, answer)
	}
	if status, answer := send("install", "", "v0.15.0", nil, pageToken); status != 200 {
		t.Fatal(answer)
	}
	waitVersion("v0.15.0")
	if now, _ := os.ReadFile(program); !bytes.Equal(now, newer) {
		t.Error("the file of the program is not the new one")
	}
	for wait := 0; ; wait++ {
		left, _ := filepath.Glob(filepath.Join(folder, "helper program*"))
		if len(left) == 1 {
			break
		}
		if wait > 100 {
			t.Fatalf("left behind: %v", left)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if status, answer := send("check", manifest, "", nil, pageToken); status == 200 { // a párosítás megmaradt, de már nincs mit
		t.Error(answer)
	} else if !strings.Contains(answer, "not older") {
		t.Error(answer)
	}
}
