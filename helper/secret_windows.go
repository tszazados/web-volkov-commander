package main

// A mentett jelszavakat a Windows titkosítja (DPAPI): csak ez a Windows-felhasználó tudja visszafejteni.

import (
	"encoding/base64"
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

func dpapi(data []byte, work func(in, out *windows.DataBlob) error) ([]byte, error) {
	if len(data) == 0 {
		return nil, errors.New("nothing to protect")
	}
	in := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	var out windows.DataBlob
	if err := work(&in, &out); err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte{}, unsafe.Slice(out.Data, out.Size)...), nil
}

func protect(secret string) (string, error) {
	data, err := dpapi([]byte(secret), func(in, out *windows.DataBlob) error {
		return windows.CryptProtectData(in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, out)
	})
	return base64.StdEncoding.EncodeToString(data), err
}

func unprotect(stored string) string {
	raw, err := base64.StdEncoding.DecodeString(stored)
	if err != nil {
		return ""
	}
	data, err := dpapi(raw, func(in, out *windows.DataBlob) error {
		return windows.CryptUnprotectData(in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, out)
	})
	if err != nil {
		return ""
	}
	return string(data)
}
