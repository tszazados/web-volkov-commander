package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Ugyanaz, mint a szerveren (api.php): a 3-as leíró a parancs utáni mappát adja vissza.
const shellScript = `stty cols "$2" rows "$3" <&1
shopt -s expand_aliases
alias ls='ls --color=auto' grep='grep --color=auto'
cd..() { cd ..; }
trap 'printf %s "$PWD" >&3' EXIT
eval "$1"`

// openTerminal: egy új álterminál két vége.
func openTerminal() (*os.File, *os.File, error) {
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, err
	}
	descriptor := int(master.Fd())
	number, err := unix.IoctlGetInt(descriptor, unix.TIOCGPTN)
	if err == nil {
		err = unix.IoctlSetPointerInt(descriptor, unix.TIOCSPTLCK, 0)
	}
	if err != nil {
		master.Close()
		return nil, nil, err
	}
	slave, err := os.OpenFile("/dev/pts/"+strconv.Itoa(number), os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		master.Close()
		return nil, nil, err
	}
	return master, slave, nil
}

// Ha a segédprogramot háttérből indították, a Ctrl+C jelzését letiltva kapta, és a parancsok is így örökölnék.
// A figyelt jelzés a gyerekeknél visszaáll az eredetire; mi továbbra sem törődünk vele.
var unblockInterrupt = sync.OnceFunc(func() {
	if signal.Ignored(syscall.SIGINT) {
		signal.Notify(make(chan os.Signal, 1), syscall.SIGINT)
	}
})

func startCommand(folder, command string, cols, rows uint16) (*job, error) {
	master, slave, err := openTerminal()
	if err != nil {
		return nil, err
	}
	defer slave.Close()
	report, reporter, err := os.Pipe()
	if err != nil {
		master.Close()
		return nil, err
	}
	defer reporter.Close()
	unblockInterrupt()
	shell := exec.Command("bash", "-lc", shellScript, "commander", command, fmt.Sprint(cols), fmt.Sprint(rows))
	shell.Dir = folder
	shell.Env = append(os.Environ(), "PWD="+folder, "TERM=linux", "PAGER=cat", "GIT_PAGER=cat", "SYSTEMD_PAGER=cat")
	shell.Stdout, shell.Stderr = slave, slave // a bemenet üres, hogy a sudo se várjon jelszóra
	shell.ExtraFiles = []*os.File{reporter}
	shell.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := shell.Start(); err != nil {
		master.Close()
		report.Close()
		if errors.Is(err, exec.ErrNotFound) {
			return nil, fail("There is no bash on this computer")
		}
		return nil, err
	}
	group := shell.Process.Pid
	return &job{
		id:     group,
		output: master,
		wait: func() string {
			_ = shell.Wait()
			// A háttérben maradt program is tarthatja nyitva: csak azt olvassuk, ami már megjött.
			_ = report.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
			after, _ := io.ReadAll(io.LimitReader(report, 8192))
			if !filepath.IsAbs(string(after)) {
				return ""
			}
			return string(after)
		},
		stop: func(force bool) {
			kind := syscall.SIGINT
			if force {
				kind = syscall.SIGKILL
			}
			_ = syscall.Kill(-group, kind)
		},
		hangup: func() { _ = syscall.Kill(-group, syscall.SIGHUP) },
		close: func() {
			master.Close()
			report.Close()
		},
	}, nil
}

func openFileWithProgram(path string) error {
	opener := exec.Command("xdg-open", path)
	opener.Dir = filepath.Dir(path)
	opener.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := opener.Start(); err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return fail("xdg-open is not installed")
		}
		return err
	}
	go func() { _ = opener.Wait() }()
	return nil
}
