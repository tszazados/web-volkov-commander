package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"io"
	"net"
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

// phoneServer: a Commander szervere a PHP beépített kiszolgálójával; a címét adja vissza.
func phoneServer(t *testing.T, address string) string {
	t.Helper()
	needs(t, "php")
	web := t.TempDir()
	run(t, "../commander", "cp", "-r", ".", web)
	must(t, os.WriteFile(filepath.Join(web, "config.php"), []byte("<?php const ALLOWED_HOSTS = ['127.0.0.1', '10.0.2.2']; const FULL_ACCESS = true;"), 0o600))
	server := exec.Command("php", "-S", address, "-t", web)
	server.Env = append(os.Environ(), "PHP_CLI_SERVER_WORKERS=8", "COMMANDER_CLIP_DIR="+filepath.Join(t.TempDir(), "clip"))
	must(t, server.Start())
	t.Cleanup(func() { _ = server.Process.Kill(); _ = server.Wait() })
	_, port, _ := net.SplitHostPort(address)
	base := "http://127.0.0.1:" + port + "/"
	for range 50 {
		if response, err := http.Get(base + "clip/box.php?a=hello"); err == nil {
			response.Body.Close()
			return base
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("the PHP server doesn't start")
	return ""
}

func serverAPI(t *testing.T, base string, params map[string]string) map[string]any {
	t.Helper()
	form := url.Values{}
	for name, value := range params {
		form.Set(name, value)
	}
	request, _ := http.NewRequest("POST", base+"api.php", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("X-Commander", "1")
	response, err := http.DefaultClient.Do(request)
	must(t, err)
	defer response.Body.Close()
	data, _ := io.ReadAll(response.Body)
	result := map[string]any{}
	if json.Unmarshal(data, &result) != nil || response.StatusCode != 200 {
		t.Fatalf("%v: %d %s", params, response.StatusCode, data)
	}
	return result
}

// pairPhone: amit a Commander tesz a párosításkor; a hivatkozást adja vissza.
func pairPhone(t *testing.T, base string) (offer map[string]any) {
	t.Helper()
	testOrigin = strings.TrimSuffix(base, "/")
	defer func() { testOrigin = "" }()
	offer = call(t, map[string]string{"action": "phonestart", "server": base + "clip/"})
	params := map[string]string{"action": "clipcreate"}
	for _, name := range []string{"channel", "key", "offer", "blob"} {
		params[name] = offer[name].(string)
	}
	serverAPI(t, base, params)
	call(t, map[string]string{"action": "phoneconfirm"})
	return offer
}

// clipFile: egy álvágólap: a wl-copy helyén egy program, ami fájlba ír.
func clipFile(t *testing.T) string {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("needs a replaceable wl-copy")
	}
	bin := t.TempDir()
	file := filepath.Join(bin, "clip")
	must(t, os.WriteFile(filepath.Join(bin, "wl-copy"), []byte("#!/bin/sh\necho \"$2\" > '"+file+".type'\ncat > '"+file+".new' && mv '"+file+".new' '"+file+"'\n"), 0o755))
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("WAYLAND_DISPLAY", "test")
	return file
}

func waitFile(t *testing.T, file string, limit time.Duration) string {
	t.Helper()
	for end := time.Now().Add(limit); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if data, err := os.ReadFile(file); err == nil {
			_ = os.Remove(file)
			return string(data)
		}
	}
	t.Fatal("nothing arrived on the clipboard")
	return ""
}

func forgetPhone() {
	phone.lock.Lock()
	defer phone.lock.Unlock()
	phone.settings, phone.draft = phoneSettings{}, phoneSettings{}
	startPhone()
}

func TestPhoneMailbox(t *testing.T) {
	setup(t)
	file := clipFile(t)
	defer forgetPhone()
	free, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	free.Close()
	base := phoneServer(t, free.Addr().String())
	offer := pairPhone(t, base)

	// A telefon szerepe: a hivatkozás végéből az ajánlat, abból a titok. Másodszorra már nem adja oda.
	link := offer["link"].(string)
	once, err := base64.RawURLEncoding.DecodeString(link[strings.Index(link, "#")+1:])
	must(t, err)
	fetch := func() (int, []byte) {
		request, _ := http.NewRequest("POST", base+"clip/box.php?a=offer", nil)
		request.Header.Set("X-Clip-Offer", fmt.Sprintf("%x", derive(once, "offer id", 16)))
		response, err := http.DefaultClient.Do(request)
		must(t, err)
		defer response.Body.Close()
		data, _ := io.ReadAll(response.Body)
		return response.StatusCode, data
	}
	if serverAPI(t, base, map[string]string{"action": "clipoffer", "offer": offer["offer"].(string)})["waiting"] != true {
		t.Fatal("the offer is missing")
	}
	code, blob := fetch()
	plain, err := unseal(derive(once, "offer key", 32), blob, "offer")
	if code != 200 || err != nil {
		t.Fatalf("offer: %d %v", code, err)
	}
	if code, _ := fetch(); code != 404 {
		t.Fatal("the offer can be used twice")
	}
	var secret struct{ Secret string }
	must(t, json.Unmarshal(plain, &secret))
	stored, _ := protect(secret.Secret)
	other, err := newMailbox(phoneSettings{Server: base + "clip/", Secret: stored, Device: "00000000000000aa"})
	must(t, err)

	ctx := context.Background()
	must(t, other.put(ctx, clipContent{clipText, []byte("Árvíztűrő\nüzenet")}))
	if text := waitFile(t, file, 5*time.Second); text != "Árvíztűrő\nüzenet" {
		t.Fatal(text)
	}
	picture := testPNG(t)
	must(t, other.put(ctx, clipContent{clipPNG, picture}))
	if waitFile(t, file, 5*time.Second) != string(picture) {
		t.Fatal("wrong picture")
	}

	// PC → telefon; a saját magáét nem kapja vissza, és a szerver nem látja a tartalmat.
	own, err := newMailbox(phone.settings)
	must(t, err)
	must(t, own.put(ctx, clipContent{clipText, []byte("a PC-ről")}))
	got, number, err := other.wait(ctx, 0)
	if err != nil || got == nil || string(got.Data) != "a PC-ről" {
		t.Fatalf("%v %v", got, err)
	}
	short, stop := context.WithTimeout(ctx, time.Second)
	defer stop()
	if again, _, _ := other.wait(short, number); again != nil {
		t.Fatal("the same content came twice")
	}

	// Idegen kulccsal semmi nem megy.
	stranger := *own
	stranger.auth = strings.Repeat("0", 64)
	if err := stranger.put(ctx, clipContent{clipText, []byte("x")}); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("stranger: %v", err)
	}
	stranger.channel = strings.Repeat("0", 32)
	if err := stranger.put(ctx, clipContent{clipText, []byte("x")}); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("unknown channel: %v", err)
	}
	if _, err := os.Stat(file); err == nil {
		t.Fatal("something else arrived")
	}

	channel := call(t, map[string]string{"action": "phoneforget"})["channel"].(string)
	serverAPI(t, base, map[string]string{"action": "clipremove", "channel": channel})
	if err := other.put(ctx, clipContent{clipText, []byte("x")}); err == nil {
		t.Fatal("a removed channel still works")
	}
}

func testPNG(t *testing.T) []byte {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAYAAABe3VzdAAAASUlEQVR4nO3OMQEAEBQAUV8kk0BiCWRSiQYMNzDcS/BitLLSx/LrwI1ByiBlkDJIGaQMUgYpg5RByiBlkDJIGaT+D9Y+43XiZAPfzAQ8ojvy7wAAAABJRU5ErkJggg==")
	must(t, err)
	return data
}

func TestBitmap(t *testing.T) {
	picture := image.NewNRGBA(image.Rect(0, 0, 5, 3))
	for y := range 3 {
		for x := range 5 {
			picture.Set(x, y, color.NRGBA{uint8(50 * x), uint8(80 * y), 200, 255})
		}
	}
	picture.Set(4, 2, color.NRGBA{0, 0, 0, 0})
	back, err := decodeDIB(encodeDIB(picture))
	must(t, err)
	for y := range 3 {
		for x := range 5 {
			want := color.RGBAModel.Convert(picture.At(x, y)).(color.RGBA)
			if x == 4 && y == 2 {
				want = color.RGBA{255, 255, 255, 255}
			}
			if back.At(x, y) != color.Color(want) {
				t.Fatalf("%d,%d: %v instead of %v", x, y, back.At(x, y), want)
			}
		}
	}
	// 32 bites, maszkokkal, felülről lefelé: ilyet ad a képernyőkép.
	data := make([]byte, 40+12+8)
	copy(data, []byte{40, 0, 0, 0, 2, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 1, 0, 32, 0, 3})
	copy(data[40:], []byte{0, 0, 0xff, 0, 0, 0xff, 0, 0, 0xff, 0, 0, 0})
	copy(data[52:], []byte{1, 2, 3, 0, 4, 5, 6, 0})
	back, err = decodeDIB(data)
	must(t, err)
	if back.At(1, 0) != (color.Color(color.RGBA{6, 5, 4, 255})) {
		t.Fatal(back.At(1, 0))
	}
	for size := range len(data) { // csonka adatra hiba, nem összeomlás
		if _, err := decodeDIB(bytes.Clone(data[:size])); err == nil {
			t.Fatalf("%d bytes accepted", size)
		}
	}
}
