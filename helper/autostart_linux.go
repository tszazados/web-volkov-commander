package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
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
