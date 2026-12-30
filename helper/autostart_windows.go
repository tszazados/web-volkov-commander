package main

import (
	"os"

	"golang.org/x/sys/windows/registry"
)

const (
	autostartKey   = `Software\Microsoft\Windows\CurrentVersion\Run`
	autostartValue = "tszazados-web-commander"
)

func autostartEnabled() bool {
	key, err := registry.OpenKey(registry.CURRENT_USER, autostartKey, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer key.Close()
	_, _, err = key.GetStringValue(autostartValue)
	return err == nil
}

func setAutostart(on bool) error {
	key, _, err := registry.CreateKey(registry.CURRENT_USER, autostartKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	if !on {
		if err := key.DeleteValue(autostartValue); err != registry.ErrNotExist {
			return err
		}
		return nil
	}
	program, err := os.Executable()
	if err != nil {
		return err
	}
	return key.SetStringValue(autostartValue, `"`+program+`" -background`)
}

// autostartSwitch: a -autostart kapcsoló; itt a tálcaikon menüje is ezt teszi.
func autostartSwitch(on bool) error { return setAutostart(on) }
