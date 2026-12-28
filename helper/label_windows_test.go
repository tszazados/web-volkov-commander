package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Két kis meghajtó egy virtuális lemezen: az egyik NTFS, a másik FAT32. Rendszergazda kell hozzá, a CI-ben az van.
func TestWindowsLabel(t *testing.T) {
	if !windows.GetCurrentProcessToken().IsElevated() {
		if os.Getenv("CI") != "" {
			t.Fatal("this test needs an administrator")
		}
		t.Skip("it needs an administrator")
	}
	diskpart := func(lines ...string) {
		t.Helper()
		script := filepath.Join(t.TempDir(), "script.txt")
		if err := os.WriteFile(script, []byte(strings.Join(lines, "\r\n")+"\r\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("diskpart", "/s", script).CombinedOutput(); err != nil {
			t.Fatalf("diskpart: %v\n%s", err, out)
		}
	}
	folder, err := filepath.EvalSymlinks(t.TempDir()) // a RUNNER~1-ből teljes név: a rövidről a diskpart nem ismeri fel a csatolt lemezt
	if err != nil {
		t.Fatal(err)
	}
	disk := filepath.Join(folder, "disk.vhdx")
	diskpart(`create vdisk file="`+disk+`" maximum=300 type=expandable`, `select vdisk file="`+disk+`"`, "attach vdisk",
		"create partition primary size=100", `format fs=ntfs quick label="elso"`, "assign letter=R",
		"create partition primary size=100", `format fs=fat32 quick label="MASODIK"`, "assign letter=S")
	defer diskpart(`select vdisk file="`+disk+`"`, "detach vdisk")

	request := func(path string, more ...string) (int, volumeLabel, string) {
		t.Helper()
		params := map[string]string{"action": "label", "path": path}
		for i := 0; i < len(more); i += 2 {
			params[more[i]] = more[i+1]
		}
		code, data := ask(t, params, nil)
		var answer struct {
			volumeLabel
			Error string
		}
		if err := json.Unmarshal(data, &answer); err != nil {
			t.Fatalf("%d %s", code, data)
		}
		return code, answer.volumeLabel, answer.Error
	}
	is := func(path string, want volumeLabel, more ...string) {
		t.Helper()
		if code, got, message := request(path, more...); code != 200 || got != want {
			t.Fatalf("%s %q: %d %+v %s", path, more, code, got, message)
		}
	}
	refused := func(path, want string, more ...string) {
		t.Helper()
		if code, got, message := request(path, more...); code != 400 || !strings.Contains(message, want) {
			t.Fatalf("%s %q: %d %+v %s", path, more, code, got, message)
		}
	}
	const long = "Nyári képek, 2026 (másolat) 32.." // épp 32
	is("pc:/R:/mappa", volumeLabel{Drive: "R:", Label: "elso", Most: 32})
	is("pc:/S:", volumeLabel{Drive: "S:", Label: "MASODIK", Most: 11})
	is("pc:/R:", volumeLabel{Drive: "R:", Label: long, Most: 32}, "set", "1", "label", " "+long+" ")
	refused("pc:/R:", "too long", "set", "1", "label", long+"x")
	refused("pc:/S:", "too long", "set", "1", "label", "tizenkettes.")
	refused("pc:/S:", "can't be used", "set", "1", "label", "a*b?")
	refused("pc:/R:", "character", "set", "1", "label", "a\tb")
	refused("pc:/", "with a letter")
	refused("pc:/Q:", "not ready")
	is("pc:/R:", volumeLabel{Drive: "R:", Most: 32}, "set", "1", "label", "")
	is("pc:/R:", volumeLabel{Drive: "R:", Label: "újra", Most: 32}, "set", "1", "label", "újra")

	t.Run("without rights", func(t *testing.T) {
		defer asOrdinaryUser(t)()
		is("pc:/R:", volumeLabel{Drive: "R:", Label: "újra", Most: 32, Needs: "admin"}, "set", "1", "label", "más")
		is("pc:/R:", volumeLabel{Drive: "R:", Label: "újra", Most: 32})
	})
	t.Run("as administrator", func(t *testing.T) {
		for _, label := range []string{"Külön engedéllyel 1 & 2", "egy"} {
			if got, err := labelAsAdministrator("R:", label); err != nil || got.Label != label {
				t.Fatalf("%+v %v", got, err)
			}
		}
		if _, err := labelAsAdministrator("R:", "/mp"); err == nil {
			t.Fatal("a switch was accepted")
		}
		if _, err := labelAsAdministrator("R:", ""); err == nil {
			t.Fatal("an empty label was accepted")
		}
		is("pc:/R:", volumeLabel{Drive: "R:", Label: "egy", Most: 32})
	})
}

// asOrdinaryUser: a szál azokkal a jogokkal megy tovább, amelyekkel egy UAC-s Windowson a programok futnak.
func asOrdinaryUser(t *testing.T) func() {
	t.Helper()
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_ALL_ACCESS, &token); err != nil {
		t.Fatal(err)
	}
	defer token.Close()
	advapi := windows.NewLazySystemDLL("advapi32.dll")
	const luaToken = 4
	var limited windows.Token
	if result, _, err := advapi.NewProc("CreateRestrictedToken").Call(uintptr(token), luaToken, 0, 0, 0, 0, 0, 0, uintptr(unsafe.Pointer(&limited))); result == 0 {
		t.Fatal(err)
	}
	runtime.LockOSThread()
	if result, _, err := advapi.NewProc("ImpersonateLoggedOnUser").Call(uintptr(limited)); result == 0 {
		t.Fatal(err)
	}
	return func() {
		if err := windows.RevertToSelf(); err != nil {
			t.Fatal(err)
		}
		runtime.UnlockOSThread()
		limited.Close()
	}
}
