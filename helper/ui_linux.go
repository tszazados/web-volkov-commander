package main

// Linuxon a felület a D-Buson át megy: az ikon a StatusNotifierItem szerint (KDE; a GNOME-hoz bővítmény kell),
// az értesítés a szokásos szolgáltatással. Asztal nélkül marad a terminál.

import (
	_ "embed"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"fyne.io/systray"
	"github.com/godbus/dbus/v5"
)

//go:embed icon.png
var iconPNG []byte

func prepareConsole() {}

func startProblem(text string) {
	if bus, err := dbus.ConnectSessionBus(); err == nil {
		notifier(bus)(programName, text, false)
	}
}

func alreadyRunning() bool { return false }

func replaceOlder() bool { return false }

const howToUpgrade = "Choose Upgrade in the Commander or in the menu of the tray icon."

// restart: ugyanebben a folyamatban az új program fut tovább; előbb a válasz még kimegy a böngészőnek.
func restart(program string) error {
	arguments := []string{program, "-upgraded", "-port", strconv.Itoa(port)}
	go func() {
		time.Sleep(500 * time.Millisecond)
		closeSessions()
		err := syscall.Exec(program, arguments, os.Environ())
		announce("The new version doesn't start", explain(err))
	}()
	return nil
}

// notifier: a sürgős értesítést a GNOME teljes képernyős ablak fölött is megmutatja, és kint hagyja. A következő
// értesítés a helyére lép; ha nem jön, a kód lejártakor eltűnik.
func notifier(bus *dbus.Conn) func(title, text string, urgent bool) {
	const service = "org.freedesktop.Notifications"
	desktop := bus.Object(service, "/org/freedesktop/Notifications")
	var lock sync.Mutex
	var left uint32 // a kint lévő sürgős értesítés
	var turn int    // hányadik értesítésnél tartunk
	return func(title, text string, urgent bool) {
		lock.Lock()
		defer lock.Unlock()
		hints := map[string]dbus.Variant{}
		if urgent {
			hints["urgency"] = dbus.MakeVariant(byte(2))
		}
		call := desktop.Go(service+".Notify", 0, nil, programName, left, "folder-remote", title, text, []string{}, hints, int32(-1))
		left = 0
		turn++
		if !urgent || call.Done == nil { // nil: megszakadt a kapcsolat
			return
		}
		own := turn
		go func() {
			var id uint32
			if (<-call.Done).Store(&id) != nil {
				return
			}
			lock.Lock()
			if turn == own {
				left = id
			}
			lock.Unlock()
			time.Sleep(codeLife)
			lock.Lock()
			defer lock.Unlock()
			if turn == own {
				desktop.Go(service+".CloseNotification", 0, nil, id)
				left = 0
			}
		}()
	}
}

func hasTray(bus *dbus.Conn) bool {
	found := false
	err := bus.BusObject().Call("org.freedesktop.DBus.NameHasOwner", 0, "org.kde.StatusNotifierWatcher").Store(&found)
	return err == nil && found
}

func runUI() {
	bus, err := dbus.ConnectSessionBus()
	if err != nil {
		say("Keep this window open while you use the Commander.")
		select {}
	}
	connectUI(nil, notifier(bus))
	if !hasTray(bus) {
		welcome("This desktop shows no tray icons: keep the terminal open while you use the Commander. \"start.sh -autostart on\" runs it without one.")
		select {}
	}
	signal.Ignore(syscall.SIGHUP, syscall.SIGPIPE) // a terminál bezárása után is fut, az ikonjáról lehet kilépni
	systray.Run(func() {
		systray.SetIcon(iconPNG)
		systray.SetTitle(programName)
		systray.SetTooltip(programName + " " + version)
		systray.SetOnTapped(showJournal) // bal gomb
		open := systray.AddMenuItem("Open", "Show the messages")
		automatic := systray.AddMenuItemCheckbox("Start at sign-in", "Start automatically", autostartEnabled())
		commands := systray.AddMenuItemCheckbox("Allow commands from the Commander", "Let the paired browsers run programs on this computer", commandsAllowed())
		upgrade := systray.AddMenuItem("Upgrade", "Install the new version")
		upgrade.Hide()
		updates.lock.Lock()
		updates.changed = func(version string) {
			upgrade.SetTitle("Upgrade to " + version)
			upgrade.Show()
		}
		updates.lock.Unlock()
		source := systray.AddMenuItem("GitHub page", "Open the page of the program")
		systray.AddSeparator()
		exit := systray.AddMenuItem("Exit", "Stop the program")
		go func() {
			for {
				select {
				case <-open.ClickedCh:
					showJournal()
				case <-automatic.ClickedCh:
					if toggleAutostart() {
						automatic.Check()
					} else {
						automatic.Uncheck()
					}
				case <-commands.ClickedCh:
					if allowCommands(!commands.Checked()) {
						commands.Check()
					} else {
						commands.Uncheck()
					}
				case <-upgrade.ClickedCh:
					if err := installUpdate(readyVersion()); err != nil {
						announce("Can't upgrade", explain(err))
					}
				case <-source.ClickedCh:
					launch("xdg-open", sourceURL)
				case <-exit.ClickedCh:
					systray.Quit()
				}
			}
		}()
		welcome(inTray)
	}, quit)
}

// showJournal: az üzenetek egy egyszerű szövegablakban, azzal, ami az asztalon van.
func showJournal() {
	dir := os.Getenv("XDG_RUNTIME_DIR") // csak ez a felhasználó olvashatja
	if dir == "" {
		dir = filepath.Dir(settingsPath)
	}
	file := filepath.Join(dir, "web-commander-messages.txt")
	if err := os.WriteFile(file, []byte(journalText("\n")+"\n"), 0o600); err != nil {
		say("Can't show the messages: " + explain(err))
		return
	}
	for _, command := range [][]string{
		{"kdialog", "--title", programName, "--textbox", file, "640", "360"},
		{"zenity", "--text-info", "--title=" + programName, "--filename=" + file, "--width=640", "--height=360"},
		{"xdg-open", file},
	} {
		if launch(command[0], command[1:]...) {
			return
		}
	}
}

func launch(name string, arguments ...string) bool {
	program, err := exec.LookPath(name)
	if err != nil {
		return false
	}
	window := exec.Command(program, arguments...)
	if window.Start() != nil {
		return false
	}
	go func() { _ = window.Wait() }()
	return true
}
