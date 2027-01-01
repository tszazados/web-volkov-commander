package main

// Windowson: ikon az óra mellett, értesítések, és egy ablak, amely bezárva vagy kis méretben csak az ikon marad.

import (
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	windowClass = "tszazados-web-commander"

	wmDestroy, wmSize, wmSetFocus, wmClose, wmSetFont         = 0x0002, 0x0005, 0x0007, 0x0010, 0x0030
	wmContextMenu, wmCtlColorStatic, wmLButtonUp, wmRButtonUp = 0x007B, 0x0138, 0x0202, 0x0205
	wmTray, wmRefresh, wmShow                                 = 0x8001, 0x8002, 0x8003

	ninSelect, ninKeySelect, ninBalloonClick = 0x0400, 0x0401, 0x0405

	nimAdd, nimModify, nimDelete, nimSetVersion   = 0, 1, 2, 4
	nifMessage, nifIcon, nifTip, nifInfo, nifShow = 1, 2, 4, 16, 128
	niifUser, niifLargeIcon                       = 4, 32
	menuOpen, menuExit, menuAutomatic, menuSource = 1, 2, 3, 4
	menuPhone, menuCommands, menuUpgrade          = 5, 6, 7
	emSetSel, emScrollCaret, emSetLimit           = 0x00B1, 0x00B7, 0x00C5
)

var (
	user32  = windows.NewLazySystemDLL("user32.dll")
	shell32 = windows.NewLazySystemDLL("shell32.dll")
	gdi32   = windows.NewLazySystemDLL("gdi32.dll")
	kernel  = windows.NewLazySystemDLL("kernel32.dll")

	registerClassEx       = user32.NewProc("RegisterClassExW")
	createWindowEx        = user32.NewProc("CreateWindowExW")
	defWindowProc         = user32.NewProc("DefWindowProcW")
	getMessage            = user32.NewProc("GetMessageW")
	translateMessage      = user32.NewProc("TranslateMessage")
	dispatchMessage       = user32.NewProc("DispatchMessageW")
	postMessage           = user32.NewProc("PostMessageW")
	sendMessage           = user32.NewProc("SendMessageW")
	postQuitMessage       = user32.NewProc("PostQuitMessage")
	destroyWindow         = user32.NewProc("DestroyWindow")
	showWindow            = user32.NewProc("ShowWindow")
	moveWindow            = user32.NewProc("MoveWindow")
	setFocus              = user32.NewProc("SetFocus")
	setWindowText         = user32.NewProc("SetWindowTextW")
	setForegroundWindow   = user32.NewProc("SetForegroundWindow")
	findWindow            = user32.NewProc("FindWindowW")
	getWindowThread       = user32.NewProc("GetWindowThreadProcessId")
	setWindowPos          = user32.NewProc("SetWindowPos")
	getWindowLong         = user32.NewProc("GetWindowLongW")
	allowSetForeground    = user32.NewProc("AllowSetForegroundWindow")
	loadImage             = user32.NewProc("LoadImageW")
	loadCursor            = user32.NewProc("LoadCursorW")
	getSystemMetrics      = user32.NewProc("GetSystemMetrics")
	getDpiForSystem       = user32.NewProc("GetDpiForSystem")
	getCursorPos          = user32.NewProc("GetCursorPos")
	createPopupMenu       = user32.NewProc("CreatePopupMenu")
	appendMenu            = user32.NewProc("AppendMenuW")
	setMenuDefaultItem    = user32.NewProc("SetMenuDefaultItem")
	trackPopupMenu        = user32.NewProc("TrackPopupMenu")
	destroyMenu           = user32.NewProc("DestroyMenu")
	isIconic              = user32.NewProc("IsIconic")
	isWindowVisible       = user32.NewProc("IsWindowVisible")
	getSysColor           = user32.NewProc("GetSysColor")
	getSysColorBrush      = user32.NewProc("GetSysColorBrush")
	setBkColor            = gdi32.NewProc("SetBkColor")
	registerWindowMessage = user32.NewProc("RegisterWindowMessageW")
	shellExecute          = shell32.NewProc("ShellExecuteW")
	notifyIcon            = shell32.NewProc("Shell_NotifyIconW")
	createFont            = gdi32.NewProc("CreateFontW")
	getModuleHandle       = kernel.NewProc("GetModuleHandleW")
	attachConsole         = kernel.NewProc("AttachConsole")
)

type wndClassEx struct {
	size, style          uint32
	proc                 uintptr
	classExtra, wndExtra int32
	instance, icon       uintptr
	cursor, background   uintptr
	menuName, className  *uint16
	smallIcon            uintptr
}

type point struct{ x, y int32 }

type message struct {
	window  uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	at      point
	private uint32
}

type notifyIconData struct {
	size        uint32
	window      uintptr
	id, flags   uint32
	callback    uint32
	icon        uintptr
	tip         [128]uint16
	state, mask uint32
	info        [256]uint16
	version     uint32
	infoTitle   [64]uint16
	infoFlags   uint32
	guid        windows.GUID
	balloonIcon uintptr
}

type balloon struct{ title, text string }

var ui struct {
	window, edit       uintptr
	bigIcon, smallIcon uintptr
	taskbarCreated     uint32
	modern             bool // az ikon az új (4-es) fajta üzeneteket küldi
	lock               sync.Mutex
	balloons           []balloon
	lastBalloon        string // a legutóbbi értesítés címe
}

func wide(text string) *uint16 {
	result, err := windows.UTF16PtrFromString(text)
	if err != nil {
		return new(uint16)
	}
	return result
}

func pointer[T any](value *T) uintptr { return uintptr(unsafe.Pointer(value)) }

// copyWide: szöveg egy rögzített hosszú mezőbe, csonkolva, lezáró nullával.
func copyWide(into []uint16, text string) {
	encoded := windows.StringToUTF16(text)
	count := copy(into[:len(into)-1], encoded)
	into[count] = 0
}

// prepareConsole: az ablakos programnak nincs konzolja; ha parancssorból indították, az üzenetei oda is mennek.
func prepareConsole() {
	if handle, err := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE); err == nil && handle != 0 && handle != windows.InvalidHandle {
		return // átirányított kimenet
	}
	if ok, _, _ := attachConsole.Call(^uintptr(0)); ok == 0 {
		return
	}
	if output, err := os.OpenFile("CONOUT$", os.O_RDWR, 0); err == nil {
		os.Stdout, os.Stderr = output, output
	}
}

func startProblem(text string) {
	_, _ = windows.MessageBox(0, wide(text), wide(programName), windows.MB_OK|windows.MB_ICONERROR|windows.MB_SETFOREGROUND)
}

// alreadyRunning: ha már fut egy példány, annak az ablakát nyitja meg.
func alreadyRunning() bool {
	window, _, _ := findWindow.Call(pointer(wide(windowClass)), 0)
	if window == 0 {
		return false
	}
	process := uint32(0)
	getWindowThread.Call(window, pointer(&process))
	allowSetForeground.Call(uintptr(process))
	postMessage.Call(window, wmShow, 0, 0)
	return true
}

// replaceOlder: ha egy régebbi verzió fut, bezárja, hogy az újonnan elindított vehesse át a helyét.
func replaceOlder() bool {
	if !olderVersion(runningVersion(), version) {
		return false
	}
	window, _, _ := findWindow.Call(pointer(wide(windowClass)), 0)
	if window == 0 {
		return false
	}
	postMessage.Call(window, wmDestroy, 0, 0) // a menü Exitje is ezt váltja ki: elköszön, és leveszi az ikonját
	return true
}

const howToUpgrade = "Click here to upgrade, or choose it later in the menu of this icon."

// restart: az új változat zárja be ezt a példányt (replaceOlder), amikor már fut.
func restart(program string) error {
	command := exec.Command(program, "-upgraded", "-port", strconv.Itoa(port))
	if err := command.Start(); err != nil {
		return err
	}
	return command.Process.Release()
}

func upgradeNow() {
	if err := installUpdate(readyVersion()); err != nil {
		announce("Can't upgrade", explain(err))
	}
}

func runUI() {
	runtime.LockOSThread() // az ablak üzenetei ahhoz a szálhoz jönnek, amelyik létrehozta
	instance, _, _ := getModuleHandle.Call(0)
	icon := func(metric uintptr) uintptr {
		size, _, _ := getSystemMetrics.Call(metric)
		handle, _, _ := loadImage.Call(instance, 1, 1, size, size, 0)
		return handle
	}
	ui.bigIcon, ui.smallIcon = icon(11), icon(49)
	cursor, _, _ := loadCursor.Call(0, 32512)
	class := wndClassEx{proc: syscall.NewCallback(windowProc), instance: instance, icon: ui.bigIcon, smallIcon: ui.smallIcon, cursor: cursor, background: 6, className: wide(windowClass)}
	class.size = uint32(unsafe.Sizeof(class))
	registerClassEx.Call(pointer(&class))
	created, _, _ := registerWindowMessage.Call(pointer(wide("TaskbarCreated")))
	ui.taskbarCreated = uint32(created)

	dpi := uintptr(96)
	if getDpiForSystem.Find() == nil {
		dpi, _, _ = getDpiForSystem.Call()
	}
	const useDefault = 0x80000000
	window, _, err := createWindowEx.Call(0, pointer(wide(windowClass)), pointer(wide(programName)), 0x00CF0000,
		useDefault, useDefault, 640*dpi/96, 360*dpi/96, 0, 0, instance, 0)
	if window == 0 {
		startProblem("Can't open the window: " + err.Error())
		os.Exit(1)
	}
	ui.window = window
	// Csak olvasható, többsoros szövegmező; kijelölni és másolni lehet belőle.
	ui.edit, _, _ = createWindowEx.Call(0, pointer(wide("EDIT")), 0, 0x50200000|0x0004|0x0040|0x0800, 0, 0, 0, 0, window, 0, instance, 0)
	font, _, _ := createFont.Call(^(11*dpi/72)+1, 0, 0, 0, 400, 0, 0, 0, 1, 0, 0, 5, 0, pointer(wide("Consolas")))
	sendMessage.Call(ui.edit, wmSetFont, font, 0)
	sendMessage.Call(ui.edit, emSetLimit, 0, 0)

	addClipboardListener.Call(window)
	trayIcon(nimAdd, nil)
	connectUI(func() { postMessage.Call(window, wmRefresh, 0, 0) }, func(title, text string, _ bool) { // a kód az ikonra kattintva is megvan
		ui.lock.Lock()
		ui.balloons = append(ui.balloons, balloon{title, text})
		ui.lock.Unlock()
		postMessage.Call(window, wmRefresh, 0, 0)
	})
	welcome(inTray)

	var next message
	for {
		result, _, _ := getMessage.Call(pointer(&next), 0, 0, 0)
		if int32(result) <= 0 {
			break
		}
		translateMessage.Call(pointer(&next))
		dispatchMessage.Call(pointer(&next))
	}
	quit()
}

func trayIcon(action uintptr, show *balloon) {
	data := notifyIconData{window: ui.window, id: 1, flags: nifMessage | nifIcon | nifTip | nifShow, callback: wmTray, icon: ui.smallIcon}
	data.size = uint32(unsafe.Sizeof(data))
	copyWide(data.tip[:], programName+" "+version)
	if show != nil {
		data.flags |= nifInfo
		data.infoFlags = niifUser | niifLargeIcon
		data.balloonIcon = ui.bigIcon
		copyWide(data.infoTitle[:], show.title)
		copyWide(data.info[:], show.text)
	}
	notifyIcon.Call(action, pointer(&data))
	if action == nimAdd {
		data.version = 4
		done, _, _ := notifyIcon.Call(nimSetVersion, pointer(&data))
		ui.modern = done != 0
	}
}

func openWindow() {
	how := uintptr(5) // SW_SHOW
	if minimized, _, _ := isIconic.Call(ui.window); minimized != 0 {
		how = 9 // SW_RESTORE
	}
	showWindow.Call(ui.window, how)
	refreshText() // csak a végleges méretben, különben elcsúszva jelenne meg
	setForegroundWindow.Call(ui.window)
}

func refreshText() {
	if visible, _, _ := isWindowVisible.Call(ui.window); visible == 0 {
		return
	}
	setWindowText.Call(ui.edit, pointer(wide(journalText("\r\n"))))
	sendMessage.Call(ui.edit, emSetSel, 1<<30, 1<<30) // a végére
	sendMessage.Call(ui.edit, emScrollCaret, 0, 0)
}

func showMenu() {
	menu, _, _ := createPopupMenu.Call()
	if ready := readyVersion(); ready != "" {
		appendMenu.Call(menu, 0, menuUpgrade, pointer(wide("&Upgrade to "+ready)))
		appendMenu.Call(menu, 0x0800, 0, 0)
	}
	appendMenu.Call(menu, 0, menuOpen, pointer(wide("&Open")))
	checked := uintptr(0)
	if autostartEnabled() {
		checked = 8 // MF_CHECKED
	}
	appendMenu.Call(menu, checked, menuAutomatic, pointer(wide("&Start with Windows")))
	allowed := commandsAllowed()
	checked = 0
	if allowed {
		checked = 8
	}
	appendMenu.Call(menu, checked, menuCommands, pointer(wide("Allow &commands from the Commander")))
	paired, paused := phonePaired()
	if paired {
		checked = 8
		if paused {
			checked = 0
		}
		appendMenu.Call(menu, checked, menuPhone, pointer(wide("&Phone clipboard")))
	}
	appendMenu.Call(menu, 0, menuSource, pointer(wide("&GitHub page")))
	appendMenu.Call(menu, 0x0800, 0, 0)
	appendMenu.Call(menu, 0, menuExit, pointer(wide("E&xit")))
	setMenuDefaultItem.Call(menu, menuOpen, 0)
	var at point
	getCursorPos.Call(pointer(&at))
	setForegroundWindow.Call(ui.window) // enélkül a menü nem tűnne el, ha máshová kattintanak
	chosen, _, _ := trackPopupMenu.Call(menu, 0x0100|0x0002, uintptr(at.x), uintptr(at.y), 0, ui.window, 0)
	destroyMenu.Call(menu)
	switch chosen {
	case menuUpgrade:
		go upgradeNow()
	case menuOpen:
		openWindow()
	case menuAutomatic:
		toggleAutostart()
	case menuCommands:
		allowCommands(!allowed)
	case menuPhone:
		if err := setPaused(!paused); err != nil {
			say(explain(err))
		}
	case menuSource:
		shellExecute.Call(ui.window, 0, pointer(wide(sourceURL)), 0, 0, 1) // az alapértelmezett böngészőben
	case menuExit:
		destroyWindow.Call(ui.window)
	}
}

func windowProc(window, kind, wParam, lParam uintptr) uintptr {
	switch uint32(kind) {
	case wmTray:
		event := lParam & 0xFFFF
		switch {
		case event == ninBalloonClick && ui.lastBalloon == updateTitle:
			go upgradeNow()
		case event == ninSelect, event == ninKeySelect, event == ninBalloonClick, event == wmLButtonUp && !ui.modern:
			openWindow()
		case event == wmContextMenu, event == wmRButtonUp && !ui.modern:
			showMenu()
		}
		return 0
	case wmCtlColorStatic: // a csak olvasható mező háttere szürke lenne
		color, _, _ := getSysColor.Call(5)
		setBkColor.Call(wParam, color)
		brush, _, _ := getSysColorBrush.Call(5)
		return brush
	case wmRefresh:
		refreshText()
		ui.lock.Lock()
		balloons := ui.balloons
		ui.balloons = nil
		ui.lock.Unlock()
		for i := range balloons {
			ui.lastBalloon = balloons[i].title
			trayIcon(nimModify, &balloons[i])
		}
		return 0
	case wmClipboardUpdate:
		clipboardChanged()
		return 0
	case wmShow:
		openWindow()
		return 0
	case wmSize:
		if wParam == 1 { // kis méret: csak az ikon marad
			showWindow.Call(window, 0)
			return 0
		}
		moveWindow.Call(ui.edit, 0, 0, lParam&0xFFFF, lParam>>16&0xFFFF, 1)
		return 0
	case wmSetFocus:
		setFocus.Call(ui.edit)
		return 0
	case wmClose:
		showWindow.Call(window, 0)
		return 0
	case wmDestroy:
		trayIcon(nimDelete, nil)
		postQuitMessage.Call(0)
		return 0
	}
	if ui.taskbarCreated != 0 && uint32(kind) == ui.taskbarCreated { // az Intéző újraindult
		trayIcon(nimAdd, nil)
		return 0
	}
	result, _, _ := defWindowProc.Call(window, kind, wParam, lParam)
	return result
}
