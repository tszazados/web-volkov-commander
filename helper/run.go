package main

// Parancsok futtatása ezen a gépen, a párosított böngészőknek. Csak itt, a program saját ikonjának menüjében (vagy a
// -commands kapcsolóval) tiltható meg, és engedhető újra; a böngészőből egyik sem. Minden parancs megjelenik a
// program ablakában. Csak a gép saját mappáiban fut, hálózati kapcsolaton és archívumban nem.

import (
	"encoding/base64"
	"fmt"
	"io"
	"os"
	"sync"
	"time"
)

const commandsOff = "Running commands is turned off in the helper program"

// job: egy futó parancs. Az output a kimenete, UTF-8-ban; a wait megvárja a végét, és a parancs utáni mappát adja.
// Windowson a mappa a kimenetből derül ki: ott a folder adja, a kimenet elolvasása után.
type job struct {
	id     int
	output io.Reader
	wait   func() string
	folder func() string
	stop   func(force bool)
	hangup func() // a Commander elment
	// windowed: már csak ablakos programra vár; azzal nem kell. Ahol nincs ilyen, ott nil.
	windowed func() bool
	close    func()
}

var (
	jobs     = map[int]*job{} // a stop csak ezeket állíthatja le
	jobsLock sync.Mutex
)

func commandsAllowed() bool {
	stateLock.Lock()
	defer stateLock.Unlock()
	return !state.CommandsOff
}

// allowCommands: a menü kapcsolója; az új állapotot adja vissza.
func allowCommands(on bool) bool {
	stateLock.Lock()
	state.CommandsOff = !on
	saveSettings()
	stateLock.Unlock()
	if on {
		announce("Commands are allowed", "The paired browsers can run programs on this computer.")
	} else {
		announce("Commands are not allowed", "The Commander can't run programs on this computer any more.")
	}
	return on
}

// localFolder: a gép egy létező mappája, a rendszer saját alakjában.
func localFolder(q request) (string, error) {
	value, err := q.param("path")
	if err != nil {
		return "", err
	}
	fs, path, err := q.archives.resolve(value, asFolder)
	if err != nil {
		return "", err
	}
	if _, local := fs.(localFiles); !local {
		return "", fail("Commands run only in the directories of this computer")
	}
	if path == "" {
		return "", fail("Choose a drive first")
	}
	if info, err := os.Stat(path); err != nil || !info.IsDir() {
		return "", fail("Directory not found")
	}
	return path, nil
}

func runAction(q request) error {
	if !commandsAllowed() {
		return fail(commandsOff)
	}
	folder, err := localFolder(q)
	if err != nil {
		return err
	}
	command, err := q.param("command")
	if err != nil {
		return err
	}
	size := func(name string, most int64) uint16 { return uint16(min(max(q.number(name), 1), most)) }
	say("Command in " + folder + ":\n" + command)
	started, err := startCommand(folder, command, size("cols", 500), size("rows", 300))
	if err != nil {
		return err
	}
	jobsLock.Lock()
	jobs[started.id] = started
	jobsLock.Unlock()
	defer func() {
		jobsLock.Lock()
		delete(jobs, started.id)
		jobsLock.Unlock()
		started.close()
	}()

	chunks := make(chan []byte)
	quit := make(chan struct{})
	defer close(quit)
	go func() {
		defer close(chunks)
		for {
			buffer := make([]byte, 32768)
			count, err := started.output.Read(buffer)
			if count > 0 {
				select {
				case chunks <- buffer[:count]:
				case <-quit:
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	ended := make(chan string, 1)
	go func() { ended <- started.wait() }()

	stream := startStream(q)
	aborted := stream.send(map[string]any{"pid": started.id}) != nil
	alive := time.NewTicker(time.Second)
	defer alive.Stop()
	var deadline <-chan time.Time
	var folderAfter *string
	open, drained := chunks, false
	for !aborted {
		select {
		case data, more := <-open:
			if !more {
				open, drained = nil, true // a parancs lezárta a kimenetét, de még futhat
				break
			}
			aborted = stream.send(map[string]any{"out": base64.StdEncoding.EncodeToString(data)}) != nil
		case after := <-ended:
			folderAfter = &after
			deadline = time.After(time.Second) // egy háttérben maradt program ne tartsa fel
		case <-alive.C:
			aborted = stream.send(map[string]any{}) != nil
			if folderAfter == nil && started.windowed != nil && started.windowed() {
				return nil // a program tovább fut, a Commander is használható
			}
		case <-q.r.Context().Done():
			aborted = true
		case <-deadline:
			open = nil
		}
		if folderAfter != nil && open == nil {
			after := *folderAfter
			if started.folder != nil && drained { // különben az olvasó még írhatja
				after = started.folder()
			}
			if after != "" {
				after = localFiles{}.client(after)
			}
			_ = stream.send(map[string]any{"cwd": after})
			return nil
		}
	}
	if folderAfter == nil { // bezárták vagy újratöltötték az oldalt
		say("The page was closed; the command was stopped.")
		started.hangup()
	}
	return nil
}

func stopAction(q request) (any, error) {
	jobsLock.Lock()
	found := jobs[int(q.number("pid"))]
	jobsLock.Unlock()
	if found == nil {
		return map[string]bool{"stopped": false}, nil
	}
	found.stop(q.text("force") == "1")
	return map[string]bool{"stopped": true}, nil
}

// openAction: Enter egy fájlon: megnyitja a hozzá rendelt programmal, mint a fájlkezelő. Parancsértelmező nélkül.
func openAction(q request) (any, error) {
	if !commandsAllowed() {
		return nil, fail(commandsOff)
	}
	fs, path, err := q.path("path")
	if err != nil {
		return nil, err
	}
	if _, local := fs.(localFiles); !local {
		return nil, fail("Only the files of this computer can be opened")
	}
	if _, err := os.Stat(path); err != nil {
		return nil, err
	}
	say("Opened: " + path)
	if err := openFileWithProgram(path); err != nil {
		return nil, fail(fmt.Sprintf("Can't open it: %s", explain(err)))
	}
	return map[string]bool{"opened": true}, nil
}
