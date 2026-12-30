package main

// Kié egy fájl: "felhasználó:csoport" alakban, mint az ls-ben. Akinek a nevét nem tudni, annak a száma.

import (
	"io"
	"os"
	"os/user"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

// ownerName: az ftpInfo, az adbInfo és a nodeInfo Sys()-e: ott a lista mondja meg, vagy üres.
type ownerName string

const (
	accountsFor   = time.Minute // ennyi ideig jegyezzük meg a gép felhasználóinak a nevét
	accountsLimit = 1 << 20
)

var accounts struct {
	lock  sync.Mutex
	until time.Time
	names map[string]string
}

func ownerOf(fs filesystem, info os.FileInfo) string {
	switch sys := info.Sys().(type) {
	case ownerName:
		return string(sys)
	case *sftp.FileStat:
		if remote, ok := fs.(sftpFiles); ok && remote.accounts != nil {
			return remote.accounts.owner(remote.conn, sys.UID, sys.GID)
		}
		return joinOwner(strconv.Itoa(int(sys.UID)), strconv.Itoa(int(sys.GID)))
	}
	uid, gid, ok := ownerIDs(info)
	if !ok {
		return ""
	}
	return joinOwner(accountName("u", uid), accountName("g", gid))
}

func joinOwner(name, group string) string {
	if group == "" {
		return name
	}
	return name + ":" + group
}

// accountName: a gép saját felhasználója ("u") vagy csoportja ("g").
func accountName(kind string, id uint32) string {
	number := strconv.FormatUint(uint64(id), 10)
	accounts.lock.Lock()
	defer accounts.lock.Unlock()
	if now := time.Now(); accounts.names == nil || now.After(accounts.until) {
		accounts.names, accounts.until = map[string]string{}, now.Add(accountsFor)
	}
	name, known := accounts.names[kind+number]
	if known {
		return name
	}
	name = number
	if kind == "g" {
		if found, err := user.LookupGroupId(number); err == nil {
			name = found.Name
		}
	} else if found, err := user.LookupId(number); err == nil {
		name = found.Username
	}
	accounts.names[kind+number] = name
	return name
}

// sftpAccounts: az SFTP csak számokat ad; a nevek a kiszolgáló /etc/passwd és /etc/group fájljában vannak, ha olvashatók.
type sftpAccounts struct {
	once          sync.Once
	users, groups map[string]string
}

func (a *sftpAccounts) owner(conn *sftp.Client, uid, gid uint32) string {
	a.once.Do(func() {
		var wait sync.WaitGroup
		wait.Add(1)
		go func() {
			defer wait.Done()
			a.groups = readAccounts(conn, "/etc/group")
		}()
		a.users = readAccounts(conn, "/etc/passwd")
		wait.Wait()
	})
	name := func(names map[string]string, id uint32) string {
		number := strconv.FormatUint(uint64(id), 10)
		if name := names[number]; name != "" {
			return name
		}
		return number
	}
	return joinOwner(name(a.users, uid), name(a.groups, gid))
}

func readAccounts(conn *sftp.Client, name string) map[string]string {
	// Csak közönséges fájlt nyit meg: egy különös kiszolgálón más is állhat a helyén, amin az olvasás örökre várna.
	if info, err := conn.Stat(name); err != nil || !info.Mode().IsRegular() {
		return nil
	}
	file, err := conn.Open(name)
	if err != nil {
		return nil
	}
	defer file.Close()
	text, _ := io.ReadAll(io.LimitReader(file, accountsLimit))
	return parseAccounts(string(text))
}

// parseAccounts: a passwd és a group sorai: név:x:szám:…; ha egy szám kétszer van benne, az első az igazi.
func parseAccounts(text string) map[string]string {
	names := map[string]string{}
	for _, line := range strings.Split(text, "\n") {
		if fields := strings.Split(line, ":"); len(fields) > 2 && names[fields[2]] == "" {
			names[fields[2]] = fields[0]
		}
	}
	return names
}

// androidOwner: a telefonon nincs ilyen lista, a rendszer számai viszont állandóak, az alkalmazásoké 10000-től megy.
func androidOwner(uid, gid uint32) string {
	fixed := map[uint32]string{0: "root", 1000: "system", 1001: "radio", 1013: "media", 1015: "sdcard_rw", 1023: "media_rw", 1078: "ext_data_rw", 1079: "ext_obb_rw", 2000: "shell", 9997: "everybody"}
	name := func(id uint32) string {
		if name := fixed[id]; name != "" {
			return name
		}
		if app := id % 100000; app >= 10000 && app < 20000 {
			return "u" + strconv.Itoa(int(id/100000)) + "_a" + strconv.Itoa(int(app-10000))
		}
		return strconv.FormatUint(uint64(id), 10)
	}
	return joinOwner(name(uid), name(gid))
}

// tarOwner: a tar a neveket és a számokat is tárolja, de a nevek hiányozhatnak.
func tarOwner(name, group string, uid, gid int) string {
	if name == "" {
		name = strconv.Itoa(uid)
	}
	if group == "" {
		group = strconv.Itoa(gid)
	}
	return joinOwner(name, group)
}
