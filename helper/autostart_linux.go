package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// autostartFile: az asztali környezetek közös, felhasználónkénti indítófájlja.
func autostartFile() (string, error) {
	dir, err := os.UserConfigDir()
	return filepath.Join(dir, "autostart", "tszazados-web-commander.desktop"), err
}

func autostartEnabled() bool {
	file, err := autostartFile()
	if err != nil {
		return false
	}
	_, err = os.Stat(file)
	return err == nil
}

func setAutostart(on bool) error {
	file, err := autostartFile()
	if err != nil {
		return err
	}
	if !on {
		if err := os.Remove(file); !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	program, err := os.Executable()
	if err != nil {
		return err
	}
	// Az Exec idézőjelében ezeket kell védeni, a % pedig külön jelentésű; a \ kétszer értelmeződik.
	quoted := strings.NewReplacer(`\`, `\\\\`, `"`, `\\"`, "`", "\\\\`", `$`, `\\$`, `%`, `%%`).Replace(program)
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	return os.WriteFile(file, []byte("[Desktop Entry]\nType=Application\nName="+programName+"\nExec=\""+quoted+"\" -background\nTerminal=false\n"), 0o644)
}

// autostartSwitch: a -autostart kapcsoló, a menü helyett: ahol nincs tálca (GNOME), ott a program csak így futhat
// terminál nélkül. Bekapcsoláskor rögtön el is indul a háttérben, ne kelljen hozzá újra bejelentkezni.
func autostartSwitch(on bool) error {
	if err := setAutostart(on); err != nil {
		return err
	}
	running := runningVersion() != ""
	if !on {
		fmt.Println("It won't start at sign-in any more.")
		if running {
			fmt.Println("It is still running now. This stops it: pkill web-volkov")
		}
		return nil
	}
	fmt.Println("From now on it starts when you sign in, in the background.")
	if len(state.Pairings) == 0 {
		fmt.Println("When you choose \"This computer\" in the Commander, the code for it comes in a notification (on GNOME click the clock to find it again).")
	}
	if running {
		fmt.Println("It is already running. If that is in a terminal, stop it there with Ctrl+C, then give this command again: it goes on without the terminal.")
		return nil
	}
	if err := startInBackground(); err != nil {
		return err
	}
	fmt.Println("It is running now too; you can close the terminal. This stops it: pkill web-volkov")
	return nil
}

// startInBackground: saját munkamenetben indít egy példányt, így a terminál bezárása nem állítja le.
func startInBackground() error {
	program, err := os.Executable()
	if err != nil {
		return err
	}
	helper := exec.Command(program, "-background", "-port", strconv.Itoa(port))
	helper.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := helper.Start(); err != nil {
		return err
	}
	stopped := make(chan struct{})
	go func() {
		_ = helper.Wait()
		close(stopped)
	}()
	for range 50 {
		select {
		case <-stopped:
			return fail("It couldn't start now; start it without -autostart to see why")
		case <-time.After(100 * time.Millisecond):
		}
		if runningVersion() != "" {
			return nil
		}
	}
	return fail("It was started, but it doesn't answer yet")
}
