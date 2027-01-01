package main

import (
	"bufio"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

// shown: egy értesítés, ahogy az asztal megkapja; a title üres, ha egy régi bezárása.
type shown struct {
	title    string
	replaces uint32
	urgency  any
	closed   uint32
}

type fakeDesktop struct{ got chan shown }

func (f fakeDesktop) Notify(_ string, replaces uint32, _, title, _ string, _ []string, hints map[string]dbus.Variant, _ int32) (uint32, *dbus.Error) {
	f.got <- shown{title: title, replaces: replaces, urgency: hints["urgency"].Value()}
	return 7, nil
}

func (f fakeDesktop) CloseNotification(id uint32) *dbus.Error {
	f.got <- shown{closed: id}
	return nil
}

// privateBus: egy saját D-Bus, hogy a próba ne az igazi asztalra írjon.
func privateBus(t *testing.T) string {
	daemon := exec.Command("dbus-daemon", "--session", "--nofork", "--print-address")
	out, err := daemon.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := daemon.Start(); err != nil {
		t.Skip("it needs dbus-daemon: ", err)
	}
	t.Cleanup(func() {
		_ = daemon.Process.Kill()
		_ = daemon.Wait()
	})
	address, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(address)
}

func TestCodeNotification(t *testing.T) {
	address := privateBus(t)
	connect := func() *dbus.Conn {
		bus, err := dbus.Connect(address)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = bus.Close() })
		return bus
	}
	desktop := fakeDesktop{make(chan shown, 10)}
	server := connect()
	if err := server.Export(desktop, "/org/freedesktop/Notifications", "org.freedesktop.Notifications"); err != nil {
		t.Fatal(err)
	}
	if _, err := server.RequestName("org.freedesktop.Notifications", 0); err != nil {
		t.Fatal(err)
	}
	expect := func(want shown) {
		t.Helper()
		select {
		case got := <-desktop.got:
			if got != want {
				t.Errorf("%+v instead of %+v", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("no %+v", want)
		}
	}
	defer func(old time.Duration) { codeLife = old }(codeLife)
	codeLife = 1500 * time.Millisecond
	notify := notifier(connect())
	settle := func() { time.Sleep(100 * time.Millisecond) } // a válasz az értesítés számával

	notify("Running", "", false)
	expect(shown{title: "Running"})
	notify("Code: 1", "", true)
	expect(shown{title: "Code: 1", urgency: byte(2)})
	settle()
	notify("Code: 2", "", true) // egy új kód a régi helyére lép, és a régi lejárta már nem zárja be
	expect(shown{title: "Code: 2", replaces: 7, urgency: byte(2)})
	settle()
	notify("Paired", "", false) // a párosítás után a kód eltűnik
	expect(shown{title: "Paired", replaces: 7})
	notify("Code: 3", "", true)
	expect(shown{title: "Code: 3", urgency: byte(2)})
	expect(shown{closed: 7}) // lejárt
	notify("Stopped", "", false)
	expect(shown{title: "Stopped"})
}
