package main

import (
	"flag"
	"fmt"
	"os"
	"testing"
)

// A próbákban a segédprogram a próbaprogramot indítja el másodpéldánynak.
func TestMain(m *testing.M) {
	admin, call := flag.String("admin", "", ""), flag.String("admin-call", "", "")
	flag.Parse()
	if *admin != "" {
		if err := serveAdmin(*admin, *call); err != nil {
			fmt.Fprintln(os.Stderr, explain(err))
			os.Exit(1)
		}
		return
	}
	os.Exit(m.Run())
}
