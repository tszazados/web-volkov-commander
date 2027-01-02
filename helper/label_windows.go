package main

import (
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	setVolumeLabel = kernel32.NewProc("SetVolumeLabelW")
	driveInPath    = regexp.MustCompile(`^pc:/([A-Za-z]:)(/|$)`)
)

const labelToolWait = 60 * 1000 // ezredmásodperc

func labelledDrive(path string) (string, error) {
	found := driveInPath.FindStringSubmatch(path)
	if found == nil {
		return "", fail("Only a drive with a letter has a label")
	}
	return strings.ToUpper(found[1]), nil
}

func readLabel(drive string) (volumeLabel, error) {
	root, err := windows.UTF16PtrFromString(drive + `\`)
	if err != nil {
		return volumeLabel{}, err
	}
	if kind, _, _ := getDriveType.Call(uintptr(unsafe.Pointer(root))); kind == driveRemote {
		return volumeLabel{}, fail("The label of a network drive can be changed only on its own computer")
	}
	label, filesystem := volumeInfo(drive + `\`)
	if filesystem == "" {
		return volumeLabel{}, fail("The drive is not ready")
	}
	most := 32
	if strings.Contains(strings.ToUpper(filesystem), "FAT") {
		most = 11
	}
	return volumeLabel{Drive: drive, Label: label, Most: most}, nil
}

func changeLabel(old volumeLabel, label string, admin bool) (volumeLabel, error) {
	root, err := windows.UTF16PtrFromString(old.Drive + `\`)
	if err != nil {
		return volumeLabel{}, err
	}
	var wanted *uint16 // a nil törli a címkét
	if label != "" {
		if wanted, err = windows.UTF16PtrFromString(label); err != nil {
			return volumeLabel{}, err
		}
	}
	result, _, err := setVolumeLabel.Call(uintptr(unsafe.Pointer(root)), uintptr(unsafe.Pointer(wanted)))
	switch {
	case result != 0:
		return readLabel(old.Drive)
	case errors.Is(err, windows.ERROR_ACCESS_DENIED) && admin:
		return labelAsAdministrator(old.Drive, label)
	case errors.Is(err, windows.ERROR_ACCESS_DENIED):
		old.Needs = "admin"
		return old, nil
	case errors.Is(err, windows.ERROR_WRITE_PROTECT):
		return volumeLabel{}, fail("The drive is write-protected")
	case errors.Is(err, windows.ERROR_INVALID_NAME), errors.Is(err, windows.ERROR_LABEL_TOO_LONG):
		return volumeLabel{}, fail("This label can't be used on this drive")
	}
	return volumeLabel{}, err
}

// labelAsAdministrator: a Windows saját label.exe programjával, rendszergazdaként. Az engedélyt a Windows kéri meg a felhasználótól;
// a segédprogram maga sosem kap több jogot. Hogy sikerült-e, azt a címke mutatja meg.
func labelAsAdministrator(drive, label string) (volumeLabel, error) {
	if label == "" { // törléskor a label.exe egy ablakban kérdezne
		return volumeLabel{}, fail("Only an administrator can remove the label of this drive. It can be changed to another one")
	}
	if strings.ContainsAny(label, `/"`) { // a label.exe kapcsolónak vagy idézőjelnek venné
		return volumeLabel{}, fail(`The label of this drive can't have / or " in it`)
	}
	process, err := runAsAdministrator(filepath.Join(systemFolder(), "label.exe"), drive+" "+label)
	if errors.Is(err, syscall.Errno(windows.ERROR_CANCELLED)) {
		return volumeLabel{}, fail("Windows got no permission, the label stays")
	} else if err != nil {
		return volumeLabel{}, err
	}
	if process != 0 {
		_, _ = windows.WaitForSingleObject(process, labelToolWait)
		_ = windows.CloseHandle(process)
	}
	found, err := readLabel(drive)
	if err == nil && !strings.EqualFold(found.Label, label) { // a FAT nagybetűsít
		return volumeLabel{}, fail("Windows didn't change the label")
	}
	return found, err
}
