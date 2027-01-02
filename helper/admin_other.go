//go:build !linux && !windows

package main

import (
	"context"
	"net"
	"os"
)

func canElevate() bool { return false }

func elevate(context.Context, string) (net.Conn, error) { return nil, errNoPermit }
func adminConnection(string) (net.Conn, error)          { return nil, errNoPermit }

func becomeAdmin()                     {}
func giveFile(*os.File)                {}
func giveDirectory(string)             {}
func keepSecurityLabel(string, string) {}
