package main

import (
	"archive/tar"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestFTPOwners(t *testing.T) {
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	for line, want := range map[string]string{
		"-rw-r--r--   1 ftp      www-data       12 Dec 23 21:05 a b.txt": "ftp:www-data 12 a b.txt",
		"-rw-r--r--   1 1000     1001           12 Dec 23 21:05 x":       "1000:1001 12 x",
		"-rw-r--r-- 1 user 12 Dec 23 21:05 x":                            "user 12 x",
		"-rw-r--r-- 1 12 Dec 23 21:05 x":                                 " 12 x",
		"-rw-r--r-- 1 bob Domain Users 12 Dec 23 21:05 x":                " 12 x",
	} {
		info, ok := listLine(line, now)
		if got := info.owner + " " + text(info.size) + " " + info.name; !ok || got != want {
			t.Errorf("%q\n got %q\nwant %q", line, got, want)
		}
	}
	for line, want := range map[string]string{
		"type=file;size=1;UNIX.group=100;UNIX.groupname=users;UNIX.mode=0644;UNIX.owner=1000;UNIX.ownername=bob; x": "bob:users",
		"type=file;size=1;UNIX.mode=0644;UNIX.uid=1000;UNIX.gid=100; x":                                             "1000:100",
		"type=file;size=1; x": "",
	} {
		if info, _, ok := factsInfo(line); !ok || info.owner != want {
			t.Errorf("%q: got %q, want %q", line, info.owner, want)
		}
	}
}

func text(size int64) string { return string(rune('0'+size/10)) + string(rune('0'+size%10)) }

func TestOwnerNames(t *testing.T) {
	names := parseAccounts("root:x:0:0:root:/root:/bin/sh\ntoor:x:0:0::/:\n\n# note\nbob:x:1000:1000::/home/bob:\n+::\n")
	if names["0"] != "root" || names["1000"] != "bob" {
		t.Errorf("accounts: %v", names)
	}
	for ids, want := range map[[2]uint32]string{{0, 2000}: "root:shell", {10123, 1015}: "u0_a123:sdcard_rw", {1010123, 9997}: "u10_a123:everybody", {5555, 5555}: "5555:5555"} {
		if got := androidOwner(ids[0], ids[1]); got != want {
			t.Errorf("%v: %q", ids, got)
		}
	}
}

func TestListedOwners(t *testing.T) {
	root := t.TempDir()
	must(t, os.WriteFile(filepath.Join(root, "a.txt"), []byte("a"), 0o644))
	output, err := os.Create(filepath.Join(root, "b.tar"))
	must(t, err)
	archive := tar.NewWriter(output)
	must(t, archive.WriteHeader(&tar.Header{Name: "dir/", Typeflag: tar.TypeDir, Mode: 0o755, Uname: "bob", Gname: "users"}))
	must(t, archive.WriteHeader(&tar.Header{Name: "dir/file", Typeflag: tar.TypeReg, Mode: 0o644, Uid: 12, Gid: 13}))
	must(t, archive.Close())
	must(t, output.Close())
	owners := func(path string) map[string]any {
		found := map[string]any{}
		for _, item := range call(t, map[string]string{"action": "list", "path": path})["items"].([]any) {
			found[item.(map[string]any)["name"].(string)] = item.(map[string]any)["owner"]
		}
		return found
	}
	if inside := owners(toClient(root) + "/b.tar"); inside["dir"] != "bob:users" {
		t.Errorf("tar: %v", inside)
	}
	if inside := owners(toClient(root) + "/b.tar/dir"); inside["file"] != "12:13" {
		t.Errorf("tar: %v", inside)
	}
	var want any
	if runtime.GOOS != "windows" {
		me, err := user.Current()
		must(t, err)
		group, err := user.LookupGroupId(me.Gid)
		must(t, err)
		want = me.Username + ":" + group.Name
	}
	if local := owners(toClient(root)); local["a.txt"] != want {
		t.Errorf("local: %v, want %v", local, want)
	}
}
