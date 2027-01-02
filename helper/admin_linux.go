package main

import (
	"bytes"
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

const pkexec = "pkexec" // a polkit programja: az asztal saját ablaka kéri hozzá a rendszergazda jelszavát

var (
	adminFor      = -1 // a másodpéldányban az a felhasználó, akinek dolgozik
	adminForGroup = -1
)

func canElevate() bool {
	if os.Geteuid() == 0 {
		return false
	}
	_, err := exec.LookPath(pkexec)
	return err == nil
}

// elevate: a másodpéldány a szabványos bemenetén kapja a kapcsolatot, így azt más program nem érheti el.
func elevate(ctx context.Context, kind string) (net.Conn, error) {
	program, err := os.Executable()
	if err != nil {
		return nil, err
	}
	pair, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	ours, theirs := os.NewFile(uintptr(pair[0]), "ours"), os.NewFile(uintptr(pair[1]), "theirs")
	conn, err := net.FileConn(ours)
	ours.Close()
	if err != nil {
		theirs.Close()
		return nil, err
	}
	var problem bytes.Buffer
	command := exec.Command(pkexec, "--disable-internal-agent", program, "-admin", kind)
	command.Stdin, command.Stderr = theirs, &problem
	err = command.Start()
	theirs.Close()
	if err != nil {
		conn.Close()
		return nil, err
	}
	ended := make(chan error, 1)
	go func() { ended <- command.Wait() }()
	stop := context.AfterFunc(ctx, func() { // amíg a jelszóra vár, a miénk, és leállítható
		_ = command.Process.Kill()
		conn.Close()
	})
	err = waitReady(conn)
	if !stop() && err == nil {
		err = errAborted
	}
	if err == nil {
		return conn, nil
	}
	conn.Close()
	return nil, pkexecProblem(<-ended, problem.String())
}

// pkexecProblem: a 126 azt jelenti, hogy bezárták az ablakot, a 127 azt, hogy a jelszó nem volt jó, vagy nem volt, aki megkérdezze.
func pkexecProblem(err error, text string) error {
	var exit *exec.ExitError
	if !errors.As(err, &exit) {
		return fail("The program started as administrator has stopped")
	}
	lower := strings.ToLower(text)
	switch {
	case exit.ExitCode() == 127 && strings.Contains(lower, "agent"):
		return fail("This desktop has no window that could ask for the password of an administrator")
	case exit.ExitCode() == 126, exit.ExitCode() == 127 && strings.Contains(lower, "not authorized"), exit.ExitCode() < 0:
		return errNoPermit
	}
	lines := slices.DeleteFunc(strings.Split(text, "\n"), func(line string) bool { return strings.TrimSpace(line) == "" })
	if len(lines) == 0 {
		return errNoPermit
	}
	return fail("Can't work as administrator: " + strings.TrimSpace(lines[len(lines)-1]))
}

func adminConnection(string) (net.Conn, error) { return net.FileConn(os.Stdin) }

func becomeAdmin() {
	syscall.Umask(0o022)
	id, err := strconv.Atoi(os.Getenv("PKEXEC_UID"))
	if err != nil {
		return
	}
	adminFor = id
	if owner, err := user.LookupId(strconv.Itoa(id)); err == nil {
		if group, err := strconv.Atoi(owner.Gid); err == nil {
			adminForGroup = group
		}
	}
}

// oursIn: a felhasználó saját mappája-e; ami oda kerül, az az övé legyen, ne a rendszergazdáé.
func oursIn(folder string) bool {
	if adminFor <= 0 {
		return false
	}
	var stat syscall.Stat_t
	return syscall.Stat(folder, &stat) == nil && int(stat.Uid) == adminFor
}

// giveFile: az imént létrehozott fájl a felhasználóé lesz, ha az ő mappájában van.
func giveFile(file *os.File) {
	if oursIn(filepath.Dir(file.Name())) {
		_ = file.Chown(adminFor, adminForGroup)
	}
}

func giveDirectory(path string) {
	if !oursIn(filepath.Dir(path)) {
		return
	}
	// Leírón át, hogy egy közben odatett link ne vezessen máshová.
	if file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_DIRECTORY, 0); err == nil {
		_ = file.Chown(adminFor, adminForGroup)
		file.Close()
	}
}

const selinux = "security.selinux"

// keepSecurityLabel: a SELinux címkéje; enélkül egy lecserélt rendszerfájlt a saját programja sem olvashatna.
func keepSecurityLabel(old, replacement string) {
	label := make([]byte, 512)
	if size, err := unix.Lgetxattr(old, selinux, label); err == nil {
		_ = unix.Lsetxattr(replacement, selinux, label[:size], 0)
	}
}
