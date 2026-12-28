package main

import (
	"strings"
	"unicode"
	"unicode/utf16"
)

// A kötetcímke (Volume label): csak a Windows meghajtóié, és csak a gép saját segédprogramján át.
//
// action=label path [set=1 label] [admin=1]
//
// A válasz a meghajtó, a mostani címke, és hogy milyen hosszú lehet. A beépített lemezekét a Windows csak rendszergazdának engedi
// átírni: ilyenkor a válasz needs: "admin", és az admin=1-gyel megismételt kérésre a Windows a saját ablakában kér engedélyt.
type volumeLabel struct {
	Drive string `json:"drive"`
	Label string `json:"label"`
	Most  int    `json:"most"`
	Needs string `json:"needs,omitempty"`
}

func labelAction(q request) (any, error) {
	path, err := q.param("path")
	if err != nil {
		return nil, err
	}
	drive, err := labelledDrive(path)
	if err != nil {
		return nil, err
	}
	found, err := readLabel(drive)
	if err != nil || q.text("set") != "1" {
		return found, err
	}
	label := strings.TrimSpace(q.text("label"))
	if len(utf16.Encode([]rune(label))) > found.Most {
		return nil, fail("This label is too long")
	}
	if strings.ContainsFunc(label, unicode.IsControl) {
		return nil, fail("This label has a character that can't be in it")
	}
	return changeLabel(found, label, q.text("admin") == "1")
}
