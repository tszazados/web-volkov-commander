package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const adminStart = 30 * time.Second // az engedély megadása után ennyi idő alatt kell jelentkeznie

func canElevate() bool { return !windows.GetCurrentProcessToken().IsElevated() }

// elevate: a Windows egy rendszergazdaként indított programnak nem adja tovább a mi csatornáinkat, ezért az kapcsolódik vissza
// hozzánk. A két titok bizonyítja, hogy a két vég összetartozik.
func elevate(ctx context.Context, kind string) (net.Conn, error) {
	program, err := os.Executable()
	if err != nil {
		return nil, err
	}
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return nil, err
	}
	defer listener.Close()
	theirs, ours := randomHex(16), randomHex(16)
	call := fmt.Sprintf("%d:%s:%s", listener.Addr().(*net.TCPAddr).Port, theirs, ours)
	process, err := runAsAdministrator(program, "-admin "+kind+" -admin-call "+call)
	if errors.Is(err, syscall.Errno(windows.ERROR_CANCELLED)) {
		return nil, errNoPermit
	} else if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(process)
	stop := context.AfterFunc(ctx, func() { listener.Close() })
	defer stop()
	_ = listener.SetDeadline(time.Now().Add(adminStart))
	for {
		conn, err := listener.Accept()
		if err != nil {
			return nil, fail("The program started as administrator doesn't answer")
		}
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		word := make([]byte, len(theirs))
		if _, err := io.ReadFull(conn, word); err != nil || subtle.ConstantTimeCompare(word, []byte(theirs)) != 1 {
			conn.Close() // más kopogott
			continue
		}
		if _, err = conn.Write([]byte(ours + "\n")); err == nil {
			err = waitReady(conn)
		}
		if err != nil {
			conn.Close()
			return nil, fail("The program started as administrator has stopped")
		}
		_ = conn.SetDeadline(time.Time{})
		return conn, nil
	}
}

func adminConnection(call string) (net.Conn, error) {
	parts := strings.Split(call, ":")
	if len(parts) != 3 {
		return nil, fail("Invalid parameter: admin-call")
	}
	conn, err := net.DialTimeout("tcp4", "127.0.0.1:"+parts[0], 5*time.Second)
	if err != nil {
		return nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	_, err = conn.Write([]byte(parts[1]))
	answer := ""
	if err == nil {
		answer, err = bufio.NewReader(conn).ReadString('\n') // a túloldal ezután a mi első szavunkra vár
	}
	if err != nil || subtle.ConstantTimeCompare([]byte(answer), []byte(parts[2]+"\n")) != 1 {
		conn.Close()
		return nil, fail("The caller is not the helper program")
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

// Az x/sys/windows-ban csak a ShellExecuteW van meg, az pedig nem adja vissza az elindított programot.
type shellExecuteInfo struct {
	size       uint32
	mask       uint32
	window     uintptr
	verb       *uint16
	file       *uint16
	parameters *uint16
	folder     *uint16
	show       int32
	instance   uintptr
	idList     uintptr
	class      *uint16
	classKey   uintptr
	hotKey     uint32
	icon       uintptr
	process    windows.Handle
}

var shellExecuteEx = shell32.NewProc("ShellExecuteExW")

// runAsAdministrator: a Windows a saját ablakában kér hozzá engedélyt. Az elindított programot a hívónak kell elengednie.
func runAsAdministrator(program, arguments string) (windows.Handle, error) {
	verb, _ := windows.UTF16PtrFromString("runas")
	file, err := windows.UTF16PtrFromString(program)
	if err != nil {
		return 0, err
	}
	parameters, err := windows.UTF16PtrFromString(arguments)
	if err != nil {
		return 0, err
	}
	const keepProcess, waitForStart, noErrorWindow = 0x40, 0x100, 0x400
	info := shellExecuteInfo{mask: keepProcess | waitForStart | noErrorWindow, verb: verb, file: file, parameters: parameters, show: windows.SW_HIDE}
	info.size = uint32(unsafe.Sizeof(info))
	done := make(chan error)
	go func() { // mint az openFileWithProgram-ban
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE); err == nil {
			defer windows.CoUninitialize()
		}
		result, _, err := shellExecuteEx.Call(uintptr(unsafe.Pointer(&info)))
		if result != 0 {
			err = nil
		}
		done <- err
	}()
	err = <-done
	return info.process, err
}

// Windowson az új fájlok a mappájuktól öröklik a jogaikat.
func becomeAdmin()                     {}
func giveFile(*os.File)                {}
func giveDirectory(string)             {}
func keepSecurityLabel(string, string) {}
