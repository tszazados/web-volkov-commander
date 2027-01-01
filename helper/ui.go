package main

// A segédprogram felülete: ikon az óra mellett, értesítések, és egy ablak az eddigi üzenetekkel.
// A rendszerfüggő rész a runUI (ui_windows.go, ui_linux.go, ui_other.go).

import (
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	programName = "tszazados' web commander"
	logLimit    = 500 // ennyi sor marad meg az ablakban
)

var journal struct {
	lock   sync.Mutex
	lines  []string
	update func()                                // az ablak frissítése
	notify func(title, text string, urgent bool) // értesítés
}

// say: egy üzenet az ablakba, és ha terminálból indították, oda is.
func say(text string) {
	fmt.Println(text)
	journal.lock.Lock()
	stamp := time.Now().Format("15:04:05  ")
	for i, line := range strings.Split(text, "\n") {
		if i > 0 {
			stamp = strings.Repeat(" ", 10)
		}
		journal.lines = append(journal.lines, stamp+line)
	}
	if extra := len(journal.lines) - logLimit; extra > 0 {
		journal.lines = append([]string{}, journal.lines[extra:]...)
	}
	update := journal.update
	journal.lock.Unlock()
	if update != nil {
		update()
	}
}

// announce: üzenet az ablakba és értesítésben is.
func announce(title, text string) { tell(title, text, false) }

// announceCode: a párosítás kódja. Értesítése sürgős, mert ahol nincs se tálca, se terminál, ott csak ebben látszik.
func announceCode(title, text string) { tell(title, text, true) }

func tell(title, text string, urgent bool) {
	say(title + "\n" + text)
	journal.lock.Lock()
	notify := journal.notify
	journal.lock.Unlock()
	if notify != nil {
		notify(title, text, urgent)
	}
}

func journalText(newline string) string {
	journal.lock.Lock()
	defer journal.lock.Unlock()
	return strings.Join(journal.lines, newline)
}

// connectUI: a felület elkészült; ettől kezdve kapja az üzeneteket.
func connectUI(update func(), notify func(title, text string, urgent bool)) {
	journal.lock.Lock()
	journal.update, journal.notify = update, notify
	journal.lock.Unlock()
}

var upgraded bool // az előző változat indította, frissítés után

var background bool // bejelentkezéskor vagy az -autostart kapcsolóval indult: nem kell róla értesítés

// welcome: az indulás utáni értesítés; a place: hol található meg ezután a program.
func welcome(place string) {
	if autostartEnabled() { // frissítés vagy áthelyezés után ez a példány induljon
		if err := setAutostart(true); err != nil {
			say("Can't update the automatic start: " + explain(err))
		}
	}
	if upgraded {
		announce("Upgraded", "This is version "+version+" now.")
		return
	}
	if background {
		say("Started in the background.")
		return
	}
	text := place
	if len(state.Pairings) == 0 {
		text += " To pair it, choose \"This computer\" in the Commander's drive list (Alt+F1)."
	}
	announce("Running from now on", text)
}

// toggleAutostart: a menü kapcsolója; az új állapotot adja vissza.
func toggleAutostart() bool {
	on := !autostartEnabled()
	if err := setAutostart(on); err != nil {
		announce("Can't change the automatic start", explain(err))
	} else if on {
		say("It will start automatically when you sign in.")
	} else {
		say("It won't start automatically any more.")
	}
	return autostartEnabled()
}

const inTray = "It stays in the system tray while you use the Commander."

func quit() {
	closeSessions()
	os.Exit(0)
}

func closeSessions() {
	networkLock.Lock()
	names := []string{}
	for name := range sessions {
		names = append(names, name)
	}
	networkLock.Unlock()
	done := make(chan struct{})
	go func() {
		for _, name := range names {
			dropSession(name)
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
	}
}
