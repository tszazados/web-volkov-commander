package main

// Linuxon a felület a D-Buson át megy: az ikon a StatusNotifierItem szerint (KDE; a GNOME-hoz bővítmény kell),
// az értesítés a szokásos szolgáltatással. Asztal nélkül marad a terminál.

import (
	_ "embed"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"

	"fyne.io/systray"
	"github.com/godbus/dbus/v5"
)

//go:embed icon.png
var iconPNG []byte

func prepareConsole() {}

func startProblem(text string) {
	if bus, err := dbus.ConnectSessionBus(); err == nil {
		notifier(bus)(programName, text)
	}
}

func alreadyRunning() bool { return false }

func replaceOlder() bool { return false }

func notifier(bus *dbus.Conn) func(title, text string) {
	return func(title, text string) {
		service := bus.Object("org.freedesktop.Notifications", "/org/freedesktop/Notifications")
		service.Go("org.freedesktop.Notifications.Notify", 0, nil,
			programName, uint32(0), "folder-remote", title, text, []string{}, map[string]dbus.Variant{}, int32(-1))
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
		welcome("This desktop shows no tray icons: keep the terminal open while you use the Commander.")
		select {}
	}
	signal.Ignore(syscall.SIGHUP, syscall.SIGPIPE) // a terminál bezárása után is fut, az ikonjáról lehet kilépni
	systray.Run(func() {
		systray.SetIcon(iconPNG)
		systray.SetTitle(programName)
		systray.SetTooltip(programName)
		systray.SetOnTapped(showJournal) // bal gomb
		open := systray.AddMenuItem("Open", "Show the messages")
		automatic := systray.AddMenuItemCheckbox("Start at sign-in", "Start automatically", autostartEnabled())
		commands := systray.AddMenuItemCheckbox("Allow commands from the Commander", "Let the paired browsers run programs on this computer", commandsAllowed())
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
