package main

import (
	"os"
	"os/user"
	"strings"
)

// Memory info (Alt+F5) azon a gépen, ahol a segédprogram fut; a szerverét az api.php adja, ugyanilyen alakban.
type computerState struct {
	Memory    map[string]uint64 `json:"memory"`         // a /proc/meminfo neveivel; ami nem tudható, az nincs benne
	Load      []string          `json:"load,omitempty"` // a Windowson ilyen nincs, ott a Busy van
	Busy      *int              `json:"busy,omitempty"` // a processzorok kihasználtsága, százalék
	Uptime    int64             `json:"uptime"`         // másodperc
	Processes int               `json:"processes"`
	CPUs      int               `json:"cpus"`
	Host      string            `json:"host"`
	User      string            `json:"user"`
}

func memoryAction() (any, error) {
	state, err := readComputer()
	if err != nil {
		return nil, err
	}
	state.Host, _ = os.Hostname()
	if who, err := user.Current(); err == nil {
		state.User = who.Username[strings.LastIndex(who.Username, `\`)+1:] // a Windowson GÉP\név
	}
	return state, nil
}
