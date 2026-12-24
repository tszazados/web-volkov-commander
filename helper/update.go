package main

// A segédprogram frissítése. A program maga semmit sem tölt le: a Commander párosított oldala adja át az új
// változatot (updateAction), és csak a mi kulcsunkkal aláírt, a futónál újabb programot fogadjuk el. Telepíteni
// a felhasználó kattintására kezd: a Commanderben, a menüben vagy az értesítésen.

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

//go:embed update.pub
var updateKeyPEM []byte

var updateKey string // csak a tesztek fordításánál (-X): másik kulcs, base64

const (
	updateHeader = "tszazados-web-commander-helper " // a jegyzék első sora, utána a verzió
	platform     = runtime.GOOS + "/" + runtime.GOARCH
)

type update struct {
	version string
	program []byte
}

var updates struct {
	lock       sync.Mutex
	ready      *update
	installing bool
	changed    func(version string) // a menü frissítése
}

func readyVersion() string {
	updates.lock.Lock()
	defer updates.lock.Unlock()
	if updates.ready == nil {
		return ""
	}
	return updates.ready.version
}

func publicKey() (ed25519.PublicKey, error) {
	if updateKey != "" {
		raw, err := base64.StdEncoding.DecodeString(updateKey)
		if err != nil || len(raw) != ed25519.PublicKeySize {
			return nil, errors.New("bad update key")
		}
		return raw, nil
	}
	block, _ := pem.Decode(updateKeyPEM)
	if block == nil {
		return nil, errors.New("bad update key")
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("bad update key")
	}
	return key, nil
}

// readManifest: az aláírt jegyzékből (tools/sign-update.sh) a verzió és az erre a gépre való program ellenőrző összege.
func readManifest(text string) (version string, sum string, err error) {
	signed, signature, found := strings.Cut(text, "signature ")
	raw, decodeErr := base64.StdEncoding.DecodeString(strings.TrimSpace(signature))
	key, keyErr := publicKey()
	if keyErr != nil {
		return "", "", keyErr
	}
	if !found || decodeErr != nil || !ed25519.Verify(key, []byte(signed), raw) {
		return "", "", fail("The signature of the new version is wrong")
	}
	lines := strings.Split(signed, "\n")
	version, found = strings.CutPrefix(lines[0], updateHeader)
	if !found {
		return "", "", fail("This is not an update of the helper")
	}
	for _, line := range lines[1:] {
		if fields := strings.Fields(line); len(fields) == 3 && fields[0] == platform {
			return version, fields[1], nil
		}
	}
	return "", "", fail("There is no new version for this computer")
}

// updateAction: step=check megnézi a jegyzéket, step=file átveszi a programot, step=install telepíti.
func updateAction(q request) (any, bool, error) {
	if q.text("action") != "update" {
		return nil, false, nil
	}
	if q.text("step") == "install" {
		err := installUpdate(q.text("version"))
		return map[string]bool{"installing": err == nil}, true, err
	}
	offered, sum, err := readManifest(q.text("manifest"))
	if err != nil {
		return nil, true, err
	}
	if !olderVersion(version, offered) {
		return nil, true, fail("The helper is not older than " + offered)
	}
	if q.text("step") == "file" {
		program, err := io.ReadAll(q.r.Body)
		if err != nil {
			return nil, true, err
		}
		got := sha256.Sum256(program)
		if hex.EncodeToString(got[:]) != sum {
			return nil, true, fail("The new version arrived damaged")
		}
		offerUpdate(&update{offered, program})
	}
	return map[string]any{"version": offered, "ready": readyVersion() == offered}, true, nil
}

func offerUpdate(next *update) {
	updates.lock.Lock()
	known := updates.ready != nil && updates.ready.version == next.version
	if updates.installing || updates.ready != nil && olderVersion(next.version, updates.ready.version) {
		updates.lock.Unlock()
		return
	}
	updates.ready = next
	changed := updates.changed
	updates.lock.Unlock()
	if known {
		return
	}
	if changed != nil {
		changed(next.version)
	}
	announce(updateTitle, "Version "+next.version+" is ready (this is "+version+"). "+howToUpgrade)
}

const updateTitle = "New version"

// installUpdate: a futó program fájlját az újra cseréli, és elindítja; a régi .old néven marad, amíg az új le nem törli.
func installUpdate(wanted string) (err error) {
	updates.lock.Lock()
	next := updates.ready
	if next == nil || next.version != wanted {
		updates.lock.Unlock()
		return fail("The new version is not here yet; reload the Commander")
	}
	if updates.installing {
		updates.lock.Unlock()
		return nil
	}
	updates.installing = true
	updates.lock.Unlock()
	defer func() {
		if err != nil {
			updates.lock.Lock()
			updates.installing = false
			updates.lock.Unlock()
		}
	}()
	program, err := programFile()
	if err != nil {
		return err
	}
	if err := replaceProgram(program, next); err != nil {
		return fail("Can't replace " + program + ": " + explain(err))
	}
	say("Upgrading to " + next.version)
	if err := restart(program); err != nil {
		_ = os.Remove(program)
		_ = os.Rename(program+".old", program)
		return fail("The new version doesn't start: " + explain(err))
	}
	return nil
}

func programFile() (string, error) {
	program, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(program)
}

func replaceProgram(program string, next *update) error {
	fresh := strings.TrimSuffix(program, ".exe") + "-new"
	if runtime.GOOS == "windows" {
		fresh += ".exe"
	}
	_ = os.Remove(fresh)
	defer os.Remove(fresh) // ha sikerült, már nincs ott
	file, err := os.OpenFile(fresh, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o755)
	if err != nil {
		return err
	}
	_, err = file.Write(next.program)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	// Elindul-e egyáltalán ezen a gépen? A vírusirtó is itt szólna közbe, amíg a régi még a helyén van.
	limit, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	if out, err := exec.CommandContext(limit, fresh, "-version").Output(); err != nil {
		return err
	} else if strings.TrimSpace(string(out)) != next.version {
		return errors.New("the new program doesn't answer")
	}
	old := program + ".old"
	_ = os.Remove(old)
	if err := os.Rename(program, old); err != nil {
		return err
	}
	if err := os.Rename(fresh, program); err != nil {
		_ = os.Rename(old, program)
		return err
	}
	return nil
}

// finishUpdate: a frissítésből indult új változat eltakarítja a régit, amint az kilépett.
func finishUpdate() {
	program, err := programFile()
	if err != nil {
		return
	}
	for wait := 0; wait < 30; wait++ {
		if err := os.Remove(program + ".old"); err == nil || errors.Is(err, os.ErrNotExist) {
			return
		}
		time.Sleep(time.Second)
	}
}
