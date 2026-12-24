package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// startCommand: a cmd /k módban fut, mert így a parancs után kiírja a készenléti jelét, benne a mappával;
// a bemenete üres, ezért a parancs után magától kilép. A cmd az induláskori kódlappal ír, ezért egy külső
// cmd előbb UTF-8-ra állítja a közös konzolt.
func startCommand(folder, command string, _, _ uint16) (*job, error) {
	if strings.ContainsAny(command, "\r\n") {
		return nil, fail("Only one line can be run")
	}
	shellPath := filepath.Join(systemFolder(), "cmd.exe")
	shell := &exec.Cmd{Path: shellPath, Dir: folder}
	shell.SysProcAttr = &syscall.SysProcAttr{
		CmdLine:       `"` + shellPath + `" /d /s /c "chcp 65001>nul & ` + shellPath + ` /d /s /k ^"` + escapeForCmd(command) + `^""`,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
	shell.Env = append(os.Environ(), "PROMPT="+cmdPrompt, "PYTHONIOENCODING=utf-8", "PYTHONUNBUFFERED=1", "GIT_PAGER=cat", "PAGER=")
	reader, writer, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer writer.Close()
	shell.Stdout, shell.Stderr = writer, writer
	group, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		reader.Close()
		return nil, err
	}
	if err := shell.Start(); err != nil {
		reader.Close()
		_ = windows.CloseHandle(group)
		return nil, err
	}
	if process, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(shell.Process.Pid)); err == nil {
		_ = windows.AssignProcessToJobObject(group, process)
		_ = windows.CloseHandle(process)
	}
	output := &cmdOutput{from: reader, decode: fromSystemCodePage}
	return &job{
		id:     shell.Process.Pid,
		output: output,
		wait: func() string {
			_ = shell.Wait()
			return ""
		},
		folder: func() string { return output.folder },
		// Ablak nélküli konzolnak nem küldhető Ctrl+C: elsőre is leállítjuk, mindazzal, amit elindított.
		stop:     func(bool) { _ = windows.TerminateJobObject(group, 1) },
		windowed: func() bool { return onlyWindows(group) },
		hangup:   func() { _ = windows.TerminateJobObject(group, 1) },
		close:    func() { reader.Close(); _ = windows.CloseHandle(group) },
	}, nil
}

func systemFolder() string {
	folder, err := windows.GetSystemDirectory()
	if err != nil {
		return `C:\Windows\System32`
	}
	return folder
}

// fromSystemCodePage: a régi (ANSI) kódlapról UTF-8-ra.
func fromSystemCodePage(data []byte) []byte {
	if len(data) == 0 {
		return data
	}
	wideText := make([]uint16, len(data)+1)
	count, err := windows.MultiByteToWideChar(windows.GetACP(), 0, (*byte)(unsafe.Pointer(&data[0])), int32(len(data)), &wideText[0], int32(len(wideText)))
	if err != nil {
		return []byte(strings.ToValidUTF8(string(data), "?"))
	}
	return []byte(string(utf16.Decode(wideText[:count])))
}

func openFileWithProgram(path string) error {
	verb, _ := windows.UTF16PtrFromString("open")
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	folder, _ := windows.UTF16PtrFromString(filepath.Dir(path))
	return windows.ShellExecute(0, verb, file, nil, folder, windows.SW_SHOWNORMAL)
}

var (
	enumWindows        = user32.NewProc("EnumWindows")
	windowOwners       = map[uint32]bool{}
	windowOwnersLock   sync.Mutex
	collectWindowOwner = syscall.NewCallback(func(window, _ uintptr) uintptr { // egyszer: a visszahívások száma véges
		if visible, _, _ := isWindowVisible.Call(window); visible != 0 {
			var owner uint32
			_, _ = windows.GetWindowThreadProcessId(windows.HWND(window), &owner)
			windowOwners[owner] = true
		}
		return 1
	})
)

// shellProgram: ami a parancsértelmezőhöz tartozik, és nem számít futó programnak.
var shellProgram = map[string]bool{"cmd.exe": true, "conhost.exe": true}

// onlyWindows: a parancsból a cmd-ken kívül már csak olyan program fut, amelynek látható ablaka van.
func onlyWindows(group windows.Handle) bool {
	var list struct {
		Assigned, Count uint32
		Ids             [256]uintptr
	}
	if windows.QueryInformationJobObject(group, windows.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(&list)), uint32(unsafe.Sizeof(list)), nil) != nil {
		return false
	}
	windowOwnersLock.Lock()
	defer windowOwnersLock.Unlock()
	clear(windowOwners)
	enumWindows.Call(collectWindowOwner, 0)
	for _, id := range list.Ids[:min(int(list.Count), len(list.Ids))] {
		println("DEBUG", programOf(uint32(id)), windowOwners[uint32(id)], len(windowOwners))
	}
	found := false
	for _, id := range list.Ids[:min(int(list.Count), len(list.Ids))] {
		switch {
		case windowOwners[uint32(id)]:
			found = true
		case !shellProgram[strings.ToLower(programOf(uint32(id)))]:
			return false
		}
	}
	return found
}

func programOf(id uint32) string {
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, id)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(process)
	name := make([]uint16, 1024)
	size := uint32(len(name))
	if windows.QueryFullProcessImageName(process, 0, &name[0], &size) != nil {
		return ""
	}
	return filepath.Base(windows.UTF16ToString(name[:size]))
}
