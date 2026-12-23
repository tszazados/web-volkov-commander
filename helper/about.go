package main

import _ "embed"

const sourceURL = "https://github.com/tszazados/web-volkov-commander"

// licenseText: a program és a benne lévő könyvtárak licencei (tools/licenses.sh gyűjti össze).
//
//go:embed licenses.txt
var licenseText string
