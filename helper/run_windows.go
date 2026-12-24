package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// startCommand: a cmd /k módban fut, mert így a grafikus programokat nem várja meg, mint a megszokott ablakában;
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
		stop:   func(bool) { _ = windows.TerminateJobObject(group, 1) },
		hangup: func() { _ = windows.TerminateJobObject(group, 1) },
		close:  func() { reader.Close(); _ = windows.CloseHandle(group) },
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
