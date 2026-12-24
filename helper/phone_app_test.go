package main

import (
	"context"
	"encoding/xml"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Az Android-app próbája egy futó emulátoron: ANDROID_TEST_APK a TESTING=1 kapcsolóval készült apk,
// ANDROID_TEST_SHOTS a képernyőképek mappája.

const androidPackage = "io.github.tszazados.webcommander"

func adb(t *testing.T, args ...string) string {
	t.Helper()
	output, err := exec.Command("adb", args...).CombinedOutput()
	if err != nil {
		t.Fatalf("adb %v: %v\n%s", args, err, output)
	}
	return string(output)
}

func screenshot(name string) {
	if folder := os.Getenv("ANDROID_TEST_SHOTS"); folder != "" {
		if data, err := exec.Command("adb", "exec-out", "screencap", "-p").Output(); err == nil {
			_ = os.WriteFile(filepath.Join(folder, name+".png"), data, 0o644)
		}
	}
}

// tapText: megvárja a feliratot a képernyőn, és rákoppint.
func tapText(t *testing.T, text string) {
	t.Helper()
	bounds := regexp.MustCompile(`\d+`)
	screen := ""
	for range 20 {
		_ = exec.Command("adb", "shell", "uiautomator", "dump", "/sdcard/ui.xml").Run()
		data, _ := exec.Command("adb", "exec-out", "cat", "/sdcard/ui.xml").Output()
		screen = string(data)
		decoder := xml.NewDecoder(strings.NewReader(screen))
		for {
			token, err := decoder.Token()
			if err != nil {
				break
			}
			node, ok := token.(xml.StartElement)
			if !ok {
				continue
			}
			values := map[string]string{}
			for _, attribute := range node.Attr {
				values[attribute.Name.Local] = attribute.Value
			}
			if strings.EqualFold(values["text"], text) {
				edges := bounds.FindAllString(values["bounds"], 4)
				left, _ := strconv.Atoi(edges[0])
				top, _ := strconv.Atoi(edges[1])
				right, _ := strconv.Atoi(edges[2])
				bottom, _ := strconv.Atoi(edges[3])
				adb(t, "shell", "input", "tap", strconv.Itoa((left+right)/2), strconv.Itoa((top+bottom)/2))
				return
			}
		}
		time.Sleep(time.Second)
	}
	screenshot("missing")
	t.Fatalf("%q is not on the screen:\n%s", text, screen)
}

func TestAndroid(t *testing.T) {
	apk := os.Getenv("ANDROID_TEST_APK")
	if apk == "" {
		t.Skip("ANDROID_TEST_APK is not set")
	}
	setup(t)
	file := clipFile(t)
	defer forgetPhone()
	defer func() {
		if t.Failed() {
			screenshot("failed")
			log, _ := exec.Command("adb", "logcat", "-d", "-t", "400", "*:W").Output()
			t.Logf("%s", log)
		}
	}()
	const port = "18099"
	base := phoneServer(t, "127.0.0.1:"+port)
	offer := pairPhone(t, base)
	adb(t, "reverse", "tcp:"+port, "tcp:"+port)
	_ = exec.Command("adb", "uninstall", androidPackage).Run()
	adb(t, "install", "-g", apk)

	link := offer["link"].(string)
	server, key, _ := strings.Cut(link, "#")
	pair := "webcommander://pair?" + url.Values{"server": {server}, "key": {key}}.Encode()
	adb(t, "shell", "am start -W -a android.intent.action.VIEW -d '"+pair+"' "+androidPackage)
	screenshot("pairing")
	tapText(t, "Connect")
	for range 100 {
		if serverAPI(t, base, map[string]string{"action": "clipoffer", "offer": offer["offer"].(string)})["waiting"] == false {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}

	// Oda-vissza: a gépről a telefon vágólapjára, onnan a gombbal vissza.
	own, err := newMailbox(phone.settings)
	must(t, err)
	ctx := context.Background()
	const send = "Send the clipboard to the computer"
	both := func(content clipContent, name string) {
		t.Helper()
		must(t, own.put(ctx, content))
		time.Sleep(4 * time.Second)
		tapText(t, send)
		if got := waitFile(t, file, 30*time.Second); got != string(content.Data) {
			t.Fatalf("%s: %d bytes came back instead of %d", name, len(got), len(content.Data))
		}
		screenshot(name)
	}
	both(clipContent{clipText, []byte("Árvíztűrő\nüzenet 😀")}, "text")
	both(clipContent{clipPNG, testPNG(t)}, "image")

	// Megosztás menü és csempe. (Itt a -W örökké várna, mert az activity ablak nélkül végez.)
	adb(t, "shell", "am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'megosztva' "+androidPackage+"/.ShareActivity")
	if got := waitFile(t, file, 30*time.Second); got != "megosztva" {
		t.Fatal(got)
	}
	must(t, own.put(ctx, clipContent{clipText, []byte("csempe")}))
	time.Sleep(4 * time.Second)
	tile := androidPackage + "/" + androidPackage + ".ClipTile"
	adb(t, "shell", "cmd statusbar add-tile "+tile)
	time.Sleep(3 * time.Second)
	adb(t, "shell", "cmd statusbar expand-settings")
	time.Sleep(3 * time.Second)
	screenshot("tile")
	adb(t, "shell", "cmd statusbar click-tile "+tile)
	if got := waitFile(t, file, 30*time.Second); got != "csempe" {
		t.Fatal(got)
	}
	adb(t, "shell", "cmd statusbar collapse")

	// Kikapcsolt képernyőnél nem kér semmit; bekapcsolás után megjön, ami közben készült.
	adb(t, "shell", "input keyevent 223")
	time.Sleep(3 * time.Second)
	must(t, own.put(ctx, clipContent{clipText, []byte("közben")}))
	time.Sleep(4 * time.Second)
	adb(t, "shell", "input keyevent 224")
	adb(t, "shell", "wm dismiss-keyguard")
	time.Sleep(5 * time.Second)
	adb(t, "shell", "am start -W -n "+androidPackage+"/.MainActivity")
	tapText(t, send)
	if got := waitFile(t, file, 30*time.Second); got != "közben" {
		t.Fatal(got)
	}

	// Bontás a gépen: a telefon szól róla.
	channel := call(t, map[string]string{"action": "phoneforget"})["channel"].(string)
	serverAPI(t, base, map[string]string{"action": "clipremove", "channel": channel})
	time.Sleep(3 * time.Second)
	tapText(t, send)
	time.Sleep(3 * time.Second)
	screenshot("removed")
	if strings.Contains(adb(t, "logcat", "-d", "-b", "crash"), androidPackage) {
		t.Fatal("the app crashed")
	}
}
