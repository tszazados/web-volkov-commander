package main

import (
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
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
	before := visibleWindows()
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
		windowed: func() bool { return onlyWindows(group, before) },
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
	before := visibleWindows()
	done := make(chan error)
	go func() { // egyes társítások csak COM-os szálon működnek
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE); err == nil {
			defer windows.CoUninitialize()
		}
		done <- windows.ShellExecute(0, verb, file, nil, folder, windows.SW_SHOWNORMAL)
	}()
	if err := <-done; err != nil {
		return err
	}
	go func() {
		for wait := 0; wait < 50; wait++ {
			if raiseWindows(before, func(uint32) bool { return true }) {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
	}()
	return nil
}

var (
	enumWindows     = user32.NewProc("EnumWindows")
	seenWindows     = map[uintptr]uint32{}
	seenWindowsLock sync.Mutex
	collectWindow   = syscall.NewCallback(func(window, _ uintptr) uintptr { // egyszer: a visszahívások száma véges
		if visible, _, _ := isWindowVisible.Call(window); visible != 0 {
			var owner uint32
			_, _ = windows.GetWindowThreadProcessId(windows.HWND(window), &owner)
			seenWindows[window] = owner
		}
		return 1
	})
)

// visibleWindows: a látható ablakok, és melyik folyamaté.
func visibleWindows() map[uintptr]uint32 {
	seenWindowsLock.Lock()
	defer seenWindowsLock.Unlock()
	clear(seenWindows)
	enumWindows.Call(collectWindow, 0)
	return maps.Clone(seenWindows)
}

// raiseWindows: az azóta nyílt, címsoros ablakokat a többi fölé hozza. A Windows a háttérből indított program ablakát
// a böngésző mögé teheti, és úgy látszana, mintha semmi nem történt volna.
func raiseWindows(before map[uintptr]uint32, ours func(process uint32) bool) bool {
	const caption, keep = 0x00C00000, 0x0001 | 0x0002 | 0x0010 // WS_CAPTION; méret, hely, aktív ablak marad
	raised := false
	for window, owner := range visibleWindows() {
		if _, old := before[window]; old || !ours(owner) {
			continue
		}
		if style, _, _ := getWindowLong.Call(window, ^uintptr(15)); style&caption != caption {
			continue
		}
		topmost, normal := ^uintptr(0), ^uintptr(1)
		setWindowPos.Call(window, topmost, 0, 0, 0, 0, keep)
		setWindowPos.Call(window, normal, 0, 0, 0, 0, keep)
		setForegroundWindow.Call(window) // ha a Windows engedi, a billentyűzet is az övé
		raised = true
	}
	return raised
}

// shellProgram: ami a parancsértelmezőhöz tartozik, és nem számít futó programnak.
var shellProgram = map[string]bool{"cmd.exe": true, "conhost.exe": true}

// processesOf: a parancs még futó folyamatai.
func processesOf(group windows.Handle) ([]uint32, bool) {
	var list struct {
		Assigned, Count uint32
		Ids             [256]uintptr
	}
	if windows.QueryInformationJobObject(group, windows.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(&list)), uint32(unsafe.Sizeof(list)), nil) != nil {
		return nil, false
	}
	ids := []uint32{}
	for _, id := range list.Ids[:min(int(list.Count), len(list.Ids))] {
		ids = append(ids, uint32(id))
	}
	return ids, true
}

// onlyWindows: a parancsból a cmd-ken kívül már csak olyan program fut, amelynek látható ablaka van.
func onlyWindows(group windows.Handle, before map[uintptr]uint32) bool {
	ids, known := processesOf(group)
	if !known {
		return false
	}
	owners := map[uint32]bool{}
	for _, owner := range visibleWindows() {
		owners[owner] = true
	}
	found := false
	for _, id := range ids {
		switch {
		case owners[id]:
			found = true
		case !shellProgram[strings.ToLower(programOf(id))]:
			return false
		}
	}
	if found {
		raiseWindows(before, func(process uint32) bool { return slices.Contains(ids, process) })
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
