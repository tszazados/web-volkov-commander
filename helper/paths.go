package main

// Útvonalak. A Commander a segédprogram fájljait "pc:" előtaggal látja: Linuxon "pc:/home/tib",
// Windowson "pc:/C:/Users/tib", ahol a "pc:/" gyökér a meghajtók listája.

import (
	"errors"
	"path/filepath"
	"runtime"
	"strings"
)

var prefix = "pc:" // a szerveren üres

var (
	errInvalidPath = errors.New("Invalid path")
	errNoDrive     = errors.New("Choose a drive first")
)

// clientPath: a Commander útvonala ("pc:/…") a "pc:" nélkül, a . és .. feloldásával; mindig /-rel kezdődik.
func clientPath(path string) (string, error) {
	if !strings.HasPrefix(path, prefix+"/") || strings.ContainsRune(path, 0) {
		return "", errInvalidPath
	}
	parts := []string{}
	for _, part := range strings.Split(path[len(prefix):], "/") {
		switch part {
		case "", ".":
		case "..":
			if len(parts) > 0 {
				parts = parts[:len(parts)-1]
			}
		default:
			parts = append(parts, part)
		}
	}
	return "/" + strings.Join(parts, "/"), nil
}

// native: a Commander útvonala a gép saját alakjában. Windowson a "/" gyökérnek nincs saját alakja ("", nil).
func native(path string) (string, error) {
	clean, err := clientPath(path)
	if err != nil {
		return "", err
	}
	if runtime.GOOS != "windows" {
		return clean, nil
	}
	if clean == "/" {
		return "", nil
	}
	rest := clean[1:]
	drive, tail, _ := strings.Cut(rest, "/")
	if len(drive) != 2 || drive[1] != ':' || !isLetter(drive[0]) {
		return "", errInvalidPath
	}
	// Ami Windowson nem fájlnév, azt el kell utasítani: a kettőspont pl. rejtett adatfolyamba írna, a \ mappát váltana.
	for _, part := range strings.Split(tail, "/") {
		if strings.ContainsAny(part, `<>:"|?*\`) || strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
			return "", errors.New("Windows doesn't allow this file name: " + part)
		}
	}
	return strings.ToUpper(drive) + `\` + strings.ReplaceAll(tail, "/", `\`), nil
}

// mustNative: mint a native, de a meghajtók listája (Windowson a "pc:/") nem fájl és nem mappa.
func mustNative(path string) (string, error) {
	result, err := native(path)
	if err == nil && result == "" {
		return "", errNoDrive
	}
	return result, err
}

// toClient: a gép útvonala a Commander alakjában.
func toClient(path string) string {
	if runtime.GOOS != "windows" {
		return prefix + filepath.ToSlash(path)
	}
	path = strings.TrimRight(filepath.ToSlash(path), "/")
	if len(path) >= 2 && path[1] == ':' {
		path = strings.ToUpper(path[:1]) + path[1:]
	}
	return prefix + "/" + path
}

// isRootPath: a meghajtók listája (Windowson), vagy a "/" (máshol).
func isRootPath(path string) bool {
	clean, err := clientPath(path)
	return err == nil && clean == "/"
}

func isLetter(char byte) bool {
	return (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z')
}

// joinClient: a Commander útvonalához egy név.
func joinClient(path, name string) string {
	if strings.HasSuffix(path, "/") {
		return path + name
	}
	return path + "/" + name
}

// validName: egyetlen fájlnév, útvonal nélkül.
func validName(name string) bool {
	if runtime.GOOS == "windows" && strings.ContainsAny(name, `\:`) {
		return false
	}
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\x00")
}
