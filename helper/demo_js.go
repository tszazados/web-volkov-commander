package main

// A bemutató (demo/): ugyanez a program a látogató böngészőjében fut, WebAssemblyként. A „szerver" egy lemez az oldal
// memóriájában (demo/disk.js), amelyen kívül semmit sem ér el: nincs mögötte valódi szerver, gép vagy hálózat.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"syscall/js"
	"time"
)

const (
	demoHome   = "/home/demo"
	demoConfig = "/var/lib/commander"
)

var demoStart = time.Now()

func serveOnce() {}

// demoResponse: a válasz egyben, mert itt nincs mit várni rá.
type demoResponse struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (d *demoResponse) Header() http.Header { return d.header }

func (d *demoResponse) WriteHeader(status int) {
	if d.status == 0 {
		d.status = status
	}
}

func (d *demoResponse) Write(data []byte) (int, error) {
	d.WriteHeader(http.StatusOK)
	return d.body.Write(data)
}

func (d *demoResponse) Flush() {}

// runDemo: a demo/server.js a commanderServer(paraméterek, jelszavak, törzs, kész) függvényt hívja a kérésekkel.
func runDemo() bool {
	serverMode = true
	prefix = ""
	js.Global().Set("commanderServer", js.FuncOf(func(_ js.Value, args []js.Value) any {
		query, passwords, done := args[0].String(), args[1].String(), args[3]
		var body []byte
		if args[2].Truthy() {
			body = make([]byte, args[2].Get("length").Int())
			js.CopyBytesToGo(body, args[2])
		}
		go func() {
			w := &demoResponse{header: http.Header{}}
			serveDemo(w, query, passwords, body)
			headers := map[string]any{}
			for name := range w.header {
				headers[name] = w.header.Get(name)
			}
			data := js.Global().Get("Uint8Array").New(w.body.Len())
			js.CopyBytesToJS(data, w.body.Bytes())
			done.Invoke(max(w.status, http.StatusOK), js.ValueOf(headers), data)
		}()
		return nil
	}))
	js.Global().Call("commanderReady")
	select {}
}

func serveDemo(w *demoResponse, query, passwords string, body []byte) {
	defer func() { // egy hiba miatt ne álljon le az egész bemutató
		if problem := recover(); problem != nil {
			w.status = 0
			w.body.Reset()
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": fmt.Sprint(problem)})
		}
	}()
	form, err := url.ParseQuery(query)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid request"})
		return
	}
	switch action := form.Get("action"); action {
	case "setup":
		writeJSON(w, http.StatusOK, map[string]any{"demo": true, "readonly": false, "config": demoConfig, "home": demoHome, "user": "guest", "host": "demo"})
	case "memory":
		total, free := memoryInfo()
		writeJSON(w, http.StatusOK, map[string]any{
			"memory": map[string]uint64{"MemTotal": total, "MemFree": free, "MemAvailable": free, "Buffers": 0, "Cached": 0, "SwapTotal": 0, "SwapFree": 0},
			"load":   []string{"0.00", "0.00", "0.00"}, "uptime": int(time.Since(demoStart).Seconds()), "processes": 1, "cpus": 1, "host": "demo", "user": "guest",
		})
	case "readonly", "stop", "clipcreate", "clipoffer", "clipremove":
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Not in the demo"})
	case "run":
		w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
		folder := form.Get("path")
		output := demoCommand(&folder, strings.TrimSpace(form.Get("command")))
		output = strings.ReplaceAll(strings.TrimRight(output, "\n")+"\n", "\n", "\r\n")
		messages := json.NewEncoder(w)
		_ = messages.Encode(map[string]string{"out": base64.StdEncoding.EncodeToString([]byte(output))})
		_ = messages.Encode(map[string]string{"cwd": folder})
	default:
		r := &http.Request{Method: http.MethodPost, Header: http.Header{passwordHeader: {passwords}}, Form: form, PostForm: form, Body: io.NopCloser(bytes.NewReader(body))}
		handleAPI(w, r)
	}
}

const demoHelp = `This is only a toy shell: the demo runs inside this page, there is no computer behind it.

  ls, dir     list the files          cat, type   show a file
  cd          change the directory    mkdir, md   make a directory
  echo        echo text > file        rm, del     delete a file
  date, uname, whoami, help

The installed Commander has a real one here: bash on the server, cmd or bash on your computer.`

// demoCommand: néhány parancs, hogy a parancssor se legyen néma. A cd a folder értékét írja át.
func demoCommand(folder *string, command string) string {
	words := strings.Fields(command)
	if len(words) == 0 {
		return ""
	}
	name := strings.ToLower(words[0])
	if strings.HasPrefix(name, "cd") && strings.Trim(name[2:], "./\\") == "" && name != "cd" { // cd.. és cd/
		words = append([]string{"cd", name[2:]}, words[1:]...)
		name = "cd"
	}
	full := func(name string) string {
		name = strings.Trim(name, `"'`)
		if name == "~" || strings.HasPrefix(name, "~/") {
			name = demoHome + name[1:]
		}
		if !path.IsAbs(name) {
			name = path.Join(*folder, name)
		}
		return path.Clean(name)
	}
	arguments := []string{}
	for _, word := range words[1:] {
		if !strings.HasPrefix(word, "-") {
			arguments = append(arguments, word)
		}
	}
	each := func(work func(string) (string, error)) string {
		if len(arguments) == 0 {
			return name + ": which one?"
		}
		result := ""
		for _, argument := range arguments {
			text, err := work(full(argument))
			if err != nil {
				text = argument + ": " + explain(err) + "\n"
			}
			result += text
		}
		return result
	}
	switch name {
	case "help", "?", "man":
		return demoHelp
	case "exit", "quit", "logout", "bye":
		return "Quit? That makes no sense here :)  This is a demo; just close the tab."
	case "sudo", "su":
		return "Nice try. There is no root here, not even a computer."
	case "pwd":
		return *folder
	case "whoami":
		return "guest"
	case "date", "time":
		return time.Now().Format("Mon Jan _2 15:04:05 2006")
	case "uname", "ver":
		return "tszazados' web commander demo, running in your browser"
	case "echo":
		text, file, redirected := strings.Cut(strings.TrimSpace(command[len(words[0]):]), ">")
		text = strings.Trim(strings.TrimSpace(text), `"'`)
		if !redirected {
			return text
		}
		mode := os.O_CREATE | os.O_WRONLY | os.O_TRUNC
		if strings.HasPrefix(file, ">") {
			mode = os.O_CREATE | os.O_WRONLY | os.O_APPEND
		}
		output, err := os.OpenFile(full(strings.TrimSpace(strings.TrimPrefix(file, ">"))), mode, 0o644)
		if err != nil {
			return explain(err)
		}
		defer output.Close()
		if _, err = output.WriteString(text + "\n"); err != nil {
			return explain(err)
		}
		return ""
	case "cd", "chdir":
		target := demoHome
		if len(arguments) > 0 {
			target = full(arguments[0])
		}
		if info, err := os.Stat(target); err != nil || !info.IsDir() {
			return "cd: " + target + ": no such directory"
		}
		*folder = target
		return ""
	case "ls", "dir", "ll":
		target := *folder
		if len(arguments) > 0 {
			target = full(arguments[0])
		}
		entries, err := os.ReadDir(target)
		if err != nil {
			return explain(err)
		}
		result := ""
		for _, entry := range entries {
			info, err := entry.Info()
			if err != nil {
				continue
			}
			size, shown := fmt.Sprint(info.Size()), entry.Name()
			if entry.IsDir() {
				size, shown = "<DIR>", "\x1b[1;34m"+shown+"\x1b[0m"
			}
			result += fmt.Sprintf("%s  %10s  %s\n", info.ModTime().Format("2006-01-02 15:04"), size, shown)
		}
		return result
	case "cat", "type", "more", "less":
		return each(func(name string) (string, error) {
			file, err := os.Open(name)
			if err != nil {
				return "", err
			}
			defer file.Close()
			data, err := io.ReadAll(io.LimitReader(file, 64<<10))
			return string(data), err
		})
	case "mkdir", "md":
		return each(func(name string) (string, error) { return "", os.Mkdir(name, 0o755) })
	case "rm", "del":
		return each(func(name string) (string, error) {
			if name == "/" {
				return "Go ahead, reload the page and everything is back :)\n", nil
			}
			return "", os.Remove(name)
		})
	}
	return words[0] + ": bad command or file name. Type help to see what this demo knows."
}
