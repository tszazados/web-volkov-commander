package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const secret = "Árvíztűrő 7"

// asks: a kérés jelszót kér-e, és a rossz jelszót is annak tartja-e.
func asks(t *testing.T, archive string, params map[string]string) {
	t.Helper()
	for _, password := range []string{"", "rossz"} {
		testPasswords = map[string]string{}
		if password != "" {
			testPasswords[archive] = password
		}
		code, data := ask(t, params, nil)
		answer := map[string]any{}
		_ = json.Unmarshal(data, &answer)
		if code != 428 || answer["password"] != archive || answer["wrong"] != (password != "") {
			t.Fatalf("%v with %q: %d %.300s", params, password, code, data)
		}
	}
	testPasswords = map[string]string{archive: secret}
}

func copyData(from, to string) string {
	data, _ := json.Marshal([]entry{{From: from, To: to, Size: 1}})
	return string(data)
}

func TestLockedReading(t *testing.T) {
	needs(t, "7z")
	setup(t)
	defer func() { testPasswords = nil }()
	for name, options := range map[string][]string{
		"aes256.zip": {"-tzip", "-mem=AES256"}, "aes128.zip": {"-tzip", "-mem=AES128"}, "store.zip": {"-tzip", "-mem=AES256", "-mx=0"},
		"old.zip": {"-tzip", "-mem=ZipCrypto"}, "content.7z": {}, "names.7z": {"-mhe=on"}, "copy.7z": {"-mx=0"},
	} {
		t.Run(name, func(t *testing.T) {
			root, files := sampleFolder(t)
			password := secret
			if strings.HasSuffix(name, ".zip") { // a 7-Zip ezekhez nem enged ékezetest
				password = "titok"
			}
			run(t, filepath.Join(root, "s"), "7z", append(append([]string{"a", "-snl", "-p" + password}, options...), "../"+name, ".")...)
			archive := toClient(filepath.Join(root, name))
			if name == "names.7z" {
				asks(t, archive, map[string]string{"action": "list", "path": archive})
			} else {
				testPasswords = nil
				if found := names(t, archive); !strings.Contains(found, "egy.txt") {
					t.Fatal(found)
				}
			}
			asks(t, archive, map[string]string{"action": "read", "path": archive + "/egy.txt", "offset": "0", "length": "10"})
			asks(t, archive, map[string]string{"action": "bulk", "data": `["` + archive + `/alma/mély/ő.bin"]`})
			asks(t, archive, map[string]string{"action": "copy", "data": copyData(archive+"/egy.txt", toClient(root)+"/ki.txt")})
			if _, err := os.Stat(filepath.Join(root, "ki.txt")); err == nil {
				t.Fatal("a file was made without the password")
			}
			testPasswords = map[string]string{archive: password}
			checkSample(t, filepath.Join(root, name), files, true)
		})
	}
}

func TestLockedRar(t *testing.T) {
	setup(t)
	defer func() { testPasswords = nil }()
	archive := toClient(filepath.Join(must2(filepath.Abs("testdata")), "rar_encryption_data.rar"))
	asks(t, archive, map[string]string{"action": "download", "path": archive + "/foo.txt"})
	testPasswords = map[string]string{archive: "12345678"} // a libarchive mintáinak jelszava
	if text := content(t, archive+"/foo.txt"); text == "" {
		t.Fatal("empty")
	}
}

func must2(text string, _ error) string { return text }

func TestLockedZipWriting(t *testing.T) {
	needs(t, "7z")
	setup(t)
	defer func() { testPasswords = nil }()
	root, files := sampleFolder(t)
	base := toClient(root)
	archive := base + "/új.zip"
	testPasswords = map[string]string{newPassword + archive: secret, archive: secret}
	done(t, work(t, "copy", base+"/s", []string{"alma", "egy.txt", "link", "semmi", "üres.txt"}, archive+"/", "ask"))
	native := filepath.Join(root, "új.zip")
	run(t, root, "7z", "t", "-p"+secret, native)
	if list := run(t, root, "7z", "l", "-slt", "-p"+secret, native); strings.Count(list, "Encrypted = +") != 6 || strings.Contains(list, "ZipCrypto") {
		t.Fatal(list)
	}
	delete(testPasswords, newPassword+archive)
	checkSample(t, native, files, true)

	// Bővítés csak a jó jelszóval; az átnevezéshez és a törléshez nem kell.
	must(t, os.WriteFile(filepath.Join(root, "x.txt"), []byte("új"), 0o644))
	asks(t, archive, map[string]string{"action": "copy", "data": copyData(base+"/x.txt", archive+"/x.txt")})
	done(t, work(t, "copy", base, []string{"x.txt"}, archive+"/", "ask"))
	testPasswords = nil
	done(t, work(t, "move", archive, []string{"egy.txt"}, archive+"/kettő.txt", "ask"))
	done(t, work(t, "delete", archive, []string{"semmi"}, "", ""))
	testPasswords = map[string]string{archive: secret}
	if content(t, archive+"/x.txt") != "új" || content(t, archive+"/kettő.txt") != files["egy.txt"] {
		t.Fatal("wrong content")
	}
	run(t, root, "7z", "t", "-p"+secret, native)
	leftovers(t, root)

	// Egy korábbi jelszó nem titkosíthat észrevétlenül egy új archívumot.
	testPasswords = map[string]string{base + "/nyílt.zip": secret}
	done(t, work(t, "copy", base, []string{"x.txt"}, base+"/nyílt.zip/", "ask"))
	testPasswords = nil
	if content(t, base+"/nyílt.zip/x.txt") != "új" {
		t.Fatal("locked")
	}
}

// A 7z és a rar a gépen lévő programmal.
func TestToolWriting(t *testing.T) {
	setup(t)
	defer func() { testPasswords = nil }()
	for _, kind := range []string{"7z", "rar"} {
		for _, password := range []string{"", secret} {
			t.Run(kind+password, func(t *testing.T) {
				needs(t, kind)
				root, files := sampleFolder(t)
				base := toClient(root)
				archive := base + "/új." + kind
				testPasswords = map[string]string{}
				if password != "" {
					testPasswords = map[string]string{newPassword + archive: password, archive: password}
				}
				done(t, work(t, "copy", base+"/s", []string{"alma", "egy.txt", "link", "semmi", "üres.txt"}, archive+"/", "ask"))
				delete(testPasswords, newPassword+archive)
				checkSample(t, filepath.Join(root, "új."+kind), files, true)
				if password != "" {
					asks(t, archive, map[string]string{"action": "list", "path": archive}) // a nevek is titkosak
				}

				must(t, os.WriteFile(filepath.Join(root, "[x] y.txt"), []byte("új"), 0o644))
				done(t, work(t, "copy", base, []string{"[x] y.txt"}, archive+"/alma/", "ask"))
				done(t, work(t, "move", archive, []string{"egy.txt"}, archive+"/kettő.txt", "ask"))
				done(t, work(t, "move", archive, []string{"alma"}, archive+"/körte", "ask"))
				done(t, work(t, "delete", archive, []string{"üres.txt"}, "", ""))
				call(t, map[string]string{"action": "mkdir", "path": archive, "name": archive + "/mappa"})
				if found := names(t, archive); found != ".. kettő.txt körte/ link mappa/ semmi/" {
					t.Fatal(found)
				}
				if content(t, archive+"/körte/[x] y.txt") != "új" || content(t, archive+"/kettő.txt") != files["egy.txt"] || content(t, archive+"/körte/mély/ő.bin") != files["alma/mély/ő.bin"] {
					t.Fatal("wrong content")
				}
				if password != "" {
					asks(t, archive, map[string]string{"action": "list", "path": archive})
				}
				leftovers(t, root)
			})
		}
	}
}
