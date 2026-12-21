//go:build !windows

package main

// Itt nincs mindenhol elérhető titkosító szolgáltatás: a mentett jelszót a fájl jogai (0600) védik,
// a base64 csak az elkapott pillantás ellen jó.

import "encoding/base64"

func protect(secret string) (string, error) {
	return base64.StdEncoding.EncodeToString([]byte(secret)), nil
}

func unprotect(stored string) string {
	data, _ := base64.StdEncoding.DecodeString(stored)
	return string(data)
}
