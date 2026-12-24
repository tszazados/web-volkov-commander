package main

import (
	"encoding/binary"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	cfUnicodeText = 13
	cfHDrop       = 15
	dropCopy      = 5 // másolás vagy parancsikon, mint az Intéző Ctrl+C-je
	dropMove      = 2
)

var (
	openClipboard              = user32.NewProc("OpenClipboard")
	closeClipboard             = user32.NewProc("CloseClipboard")
	emptyClipboard             = user32.NewProc("EmptyClipboard")
	setClipboardData           = user32.NewProc("SetClipboardData")
	getClipboardSequenceNumber = user32.NewProc("GetClipboardSequenceNumber")
	registerClipboardFormat    = user32.NewProc("RegisterClipboardFormatW")
	globalAlloc                = kernel.NewProc("GlobalAlloc")
	globalLock                 = kernel.NewProc("GlobalLock")
	globalUnlock               = kernel.NewProc("GlobalUnlock")
	globalFree                 = kernel.NewProc("GlobalFree")
	moveMemory                 = kernel.NewProc("RtlMoveMemory")
)

var errClipboard = fail("Another program is using the clipboard; try again")

func putOnClipboard(files []string, cut bool) (uint32, error) {
	runtime.LockOSThread() // a vágólapot az a szál zárhatja be, amelyik megnyitotta
	defer runtime.UnlockOSThread()
	opened := uintptr(0)
	for attempt := 0; attempt < 20 && opened == 0; attempt++ {
		if opened, _, _ = openClipboard.Call(ui.window); opened == 0 {
			time.Sleep(50 * time.Millisecond)
		}
	}
	if opened == 0 {
		return 0, errClipboard
	}
	err := func() error {
		defer closeClipboard.Call()
		if done, _, _ := emptyClipboard.Call(); done == 0 {
			return errClipboard
		}
		// DROPFILES: a fejléc után a nevek nullával zárva, a végén még egy nulla.
		list := make([]byte, 20)
		binary.LittleEndian.PutUint32(list, 20)
		binary.LittleEndian.PutUint32(list[16:], 1) // széles karakterek
		for _, file := range files {
			list = append(list, wideBytes(file)...)
		}
		list = append(list, 0, 0)
		if err := setClipboard(cfHDrop, list); err != nil {
			return err
		}
		effect := uint32(dropCopy)
		if cut {
			effect = dropMove
		}
		if format, _, _ := registerClipboardFormat.Call(pointer(wide("Preferred DropEffect"))); format != 0 {
			if err := setClipboard(format, binary.LittleEndian.AppendUint32(nil, effect)); err != nil {
				return err
			}
		}
		return setClipboard(cfUnicodeText, wideBytes(strings.Join(files, "\r\n")))
	}()
	return clipboardSerial(), err
}

// wideBytes: UTF-16 szöveg lezáró nullával.
func wideBytes(text string) []byte {
	result := []byte{}
	for _, unit := range windows.StringToUTF16(text) {
		result = binary.LittleEndian.AppendUint16(result, unit)
	}
	return result
}

func setClipboard(format uintptr, data []byte) error {
	memory, _, _ := globalAlloc.Call(2, uintptr(len(data))) // GMEM_MOVEABLE
	if memory == 0 {
		return errClipboard
	}
	target, _, _ := globalLock.Call(memory)
	if target == 0 {
		globalFree.Call(memory)
		return errClipboard
	}
	moveMemory.Call(target, uintptr(unsafe.Pointer(&data[0])), uintptr(len(data)))
	runtime.KeepAlive(data)
	globalUnlock.Call(memory)
	if placed, _, _ := setClipboardData.Call(format, memory); placed == 0 {
		globalFree.Call(memory) // ha sikerült, a rendszeré
		return errClipboard
	}
	return nil
}

func clipboardSerial() uint32 {
	serial, _, _ := getClipboardSequenceNumber.Call()
	return uint32(serial)
}
