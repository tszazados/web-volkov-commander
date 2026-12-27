package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// goesOn: megszakadt feltöltés és letöltés folytatása. A base ugyanaz a mappa a Commander útvonalaként, mint a root a lemezen.
// A pause: ennyi ideig hisz egy listának (FTP); ott a félbeszakadt darab sorban érkezett, másutt lyuk is lehet benne.
func goesOn(t *testing.T, base, root string, pause time.Duration) {
	t.Helper()
	data := make([]byte, 300<<10)
	_, _ = rand.Read(data)
	const part = 100 << 10
	target, temporary := filepath.Join(root, "resumed.bin"), filepath.Join(root, ".commander-up-0123456789abcdef")
	send := func(offset, end int, last, again string, want int) []byte {
		t.Helper()
		params := map[string]string{"action": "upload", "path": base + "/resumed.bin", "token": "0123456789abcdef", "offset": strconv.Itoa(offset), "last": last, "again": again, "time": "1600000000", "mode": "new"}
		code, answer := ask(t, params, data[offset:end])
		if code != want {
			t.Fatalf("part %d-%d, again %q: %d %s", offset, end, again, code, answer)
		}
		return answer
	}
	for _, state := range []struct {
		name string
		have int // ennyi van az átmeneti fájlból, amikor a második darab újra megjön
	}{{"nothing of it arrived", part}, {"half of it arrived", part + part/2}, {"all of it arrived", 2 * part}} {
		send(0, part, "", "", 200)
		send(0, part, "", "1", 200) // az első darab is jöhet kétszer
		expect(t, temporary, string(data[:part]))
		arrived := bytes.Clone(data[:state.have])
		if pause == 0 {
			clear(arrived[part:])
		}
		must(t, os.WriteFile(temporary, arrived, 0o600))
		time.Sleep(pause)
		send(part, 2*part, "", "1", 200)
		expect(t, temporary, string(data[:2*part]))
		send(part/2, part, "", "1", 400) // elkésett kérés: nem ront el semmit
		send(2*part, len(data), "1", "", 200)
		expect(t, target, string(data))
		send(2*part, len(data), "1", "1", 200) // elkészült, csak a válasz veszett el
		send(part, 2*part, "", "1", 400)       // ez viszont nem
		if _, err := os.Stat(temporary); err == nil {
			t.Fatalf("%s: a temporary file was left", state.name)
		}
		must(t, os.Remove(target))
		time.Sleep(pause)
	}
	send(0, part, "1", "", 200) // egyetlen darab, kétszer
	send(0, part, "1", "1", 200)
	expect(t, target, string(data[:part]))

	must(t, os.WriteFile(target, data, 0o600))
	time.Sleep(pause)
	if code, rest := ask(t, map[string]string{"action": "download", "path": base + "/resumed.bin", "offset": strconv.Itoa(part)}, nil); code != 200 || !bytes.Equal(rest, data[part:]) {
		t.Fatal("the rest of the download differs")
	}
	if code, _ := ask(t, map[string]string{"action": "download", "path": base + "/resumed.bin", "offset": strconv.Itoa(len(data) + 1)}, nil); code != 400 {
		t.Fatal("download from behind the end")
	}
	must(t, os.Remove(target))
	time.Sleep(pause)
}

func TestInterruptedUpload(t *testing.T) {
	root := t.TempDir()
	goesOn(t, localFiles{}.client(root), root, 0)
}

func TestLostConnectionIsMarked(t *testing.T) {
	setup(t)
	addSite(t, site{Name: "gone", Host: "127.0.0.1", Port: 1, User: "anna"}, "")
	must(t, saveSecrets("gone", testPassword, ""))
	code, data := ask(t, map[string]string{"action": "upload", "path": "net:gone/x", "token": "0123456789abcdef", "offset": "0", "last": "1"}, []byte("x"))
	answer := map[string]any{}
	_ = json.Unmarshal(data, &answer)
	if code != 400 || answer["lost"] != true {
		t.Fatalf("%d %s", code, data)
	}
	if _, data := ask(t, map[string]string{"action": "download", "path": localFiles{}.client(filepath.Join(t.TempDir(), "missing"))}, nil); !bytes.Contains(data, []byte(`"lost":false`)) {
		t.Fatalf("a missing file is not a lost connection: %s", data)
	}
}
