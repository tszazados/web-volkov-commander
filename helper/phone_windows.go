package main

import (
	"bytes"
	"encoding/binary"
	"image"
	_ "image/jpeg"
	"image/png"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	canWatchClip      = true
	wmClipboardUpdate = 0x031D
	cfDIB             = 8
	pixelLimit        = 100 << 20
)

var (
	addClipboardListener = user32.NewProc("AddClipboardFormatListener")
	getClipboardData     = user32.NewProc("GetClipboardData")
	isClipboardFormat    = user32.NewProc("IsClipboardFormatAvailable")
	globalSize           = kernel.NewProc("GlobalSize")
)

// ownMark: ezzel a formátummal jelöljük, amit mi tettünk oda; azt nem küldjük vissza. A sorszám erre nem jó:
// a rendszer a formátumok átalakításakor is lépteti.
const ownMark = "tszazados.WebCommander.FromPhone"

func canWriteClip() bool { return true }

func namedFormat(name string) uintptr {
	format, _, _ := registerClipboardFormat.Call(pointer(wide(name)))
	return format
}

// withClipboard: a megnyitott vágólappal dolgozik; mindent ugyanazon a szálon.
func withClipboard(work func() error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	for attempt := 0; ; attempt++ {
		if opened, _, _ := openClipboard.Call(ui.window); opened != 0 {
			break
		}
		if attempt == 20 {
			return errClipboard
		}
		time.Sleep(50 * time.Millisecond)
	}
	defer closeClipboard.Call()
	return work()
}

func available(format uintptr) bool {
	found, _, _ := isClipboardFormat.Call(format)
	return found != 0
}

func clipboardBytes(format uintptr) []byte {
	memory, _, _ := getClipboardData.Call(format)
	if memory == 0 {
		return nil
	}
	size, _, _ := globalSize.Call(memory)
	source, _, _ := globalLock.Call(memory)
	if source == 0 || size == 0 {
		return nil
	}
	defer globalUnlock.Call(memory)
	data := make([]byte, size)
	moveMemory.Call(uintptr(unsafe.Pointer(&data[0])), source, size)
	runtime.KeepAlive(data)
	return data
}

// secretClip: a jelszókezelők így jelzik, hogy a tartalom ne kerüljön előzménybe vagy másik gépre.
func secretClip() bool {
	if available(namedFormat("ExcludeClipboardContentFromMonitorProcessing")) || available(namedFormat("Clipboard Viewer Ignore")) {
		return true
	}
	for _, name := range []string{"CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"} {
		if format := namedFormat(name); available(format) {
			if data := clipboardBytes(format); len(data) >= 4 && binary.LittleEndian.Uint32(data) == 0 {
				return true
			}
		}
	}
	return false
}

// readClip: a vágólap szövege vagy képe; nil, ha más van rajta, titkos, vagy mi magunk tettük oda.
func readClip() (*clipContent, error) {
	var result *clipContent
	var bitmap []byte
	err := withClipboard(func() error {
		if available(namedFormat(ownMark)) || available(cfHDrop) || secretClip() {
			return nil
		}
		if available(cfUnicodeText) {
			data := clipboardBytes(cfUnicodeText)
			units := make([]uint16, len(data)/2)
			for i := range units {
				units[i] = binary.LittleEndian.Uint16(data[2*i:])
			}
			if text := windows.UTF16ToString(units); text != "" {
				result = &clipContent{clipText, bytes.ReplaceAll([]byte(text), []byte("\r\n"), []byte("\n"))}
				return nil
			}
		}
		if format := namedFormat("PNG"); available(format) {
			if data := clipboardBytes(format); bytes.HasPrefix(data, []byte("\x89PNG")) {
				result = &clipContent{clipPNG, data}
				return nil
			}
		}
		if available(cfDIB) {
			bitmap = clipboardBytes(cfDIB)
		}
		return nil
	})
	if err != nil || bitmap == nil {
		return result, err
	}
	picture, err := decodeDIB(bitmap)
	if err != nil {
		return nil, err
	}
	var packed bytes.Buffer
	if err := png.Encode(&packed, picture); err != nil {
		return nil, err
	}
	return &clipContent{clipPNG, packed.Bytes()}, nil
}

func writeClip(content clipContent) error {
	formats := []uintptr{cfUnicodeText}
	parts := [][]byte{}
	if content.Type == clipText {
		text := bytes.ReplaceAll(bytes.ReplaceAll(content.Data, []byte("\r\n"), []byte("\n")), []byte("\n"), []byte("\r\n"))
		parts = append(parts, wideBytes(string(bytes.ReplaceAll(text, []byte{0}, nil))))
	} else {
		config, _, err := image.DecodeConfig(bytes.NewReader(content.Data))
		if err != nil || config.Width < 1 || config.Height < 1 || config.Width*config.Height > pixelLimit {
			return fail("the image can't be read")
		}
		picture, _, err := image.Decode(bytes.NewReader(content.Data))
		if err != nil {
			return fail("the image can't be read")
		}
		formats, parts = []uintptr{cfDIB}, [][]byte{encodeDIB(picture)}
		if content.Type == clipPNG { // az átlátszóság miatt
			formats, parts = append(formats, namedFormat("PNG")), append(parts, content.Data)
		}
	}
	return withClipboard(func() error {
		if done, _, _ := emptyClipboard.Call(); done == 0 {
			return errClipboard
		}
		for i, format := range formats {
			if err := setClipboard(format, parts[i]); err != nil {
				return err
			}
		}
		return setClipboard(namedFormat(ownMark), []byte{1})
	})
}
