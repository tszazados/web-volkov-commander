package main

import (
	"bytes"
	"io"
	"strings"
	"unicode/utf8"
)

// A Windows cmd kimenetének olvasása. A cmd a készenléti jelével (PROMPT) árulja el a mappáját: a jel elé egy
// láthatatlan vezérlősort teszünk, benne a mappával. Ezeket kivesszük, és az utolsó jelet (a parancs utánit) is.

const (
	folderMark = "\x1b]7;"
	folderEnd  = "\x1b\\"
	cmdPrompt  = "$E]7;$P$E\\$P$G"
)

type cmdOutput struct {
	from     io.Reader
	decode   func([]byte) []byte // ami nem UTF-8, az a rendszer régi kódlapján van
	raw      []byte              // még nem teljes sor vagy vezérlősor
	ready    []byte
	held     []byte // az utolsó készenléti jel óta: ha ez a vége, nem kell
	holding  bool
	folder   string
	returned bool // az eddigi utolsó betű kocsivissza volt
	failed   error
}

func (c *cmdOutput) Read(p []byte) (int, error) {
	buffer := make([]byte, 32768)
	for len(c.ready) == 0 {
		if c.failed != nil {
			return 0, c.failed
		}
		count, err := c.from.Read(buffer)
		c.raw = append(c.raw, buffer[:count]...)
		c.failed = err
		c.process(err != nil)
	}
	count := copy(p, c.ready)
	c.ready = c.ready[count:]
	return count, nil
}

func (c *cmdOutput) process(last bool) {
	for {
		at := bytes.Index(c.raw, []byte(folderMark))
		if at < 0 {
			break
		}
		end := bytes.Index(c.raw[at:], []byte(folderEnd))
		if end < 0 {
			if !last {
				c.text(c.raw[:at])
				c.raw = c.raw[at:]
				return
			}
			break
		}
		c.text(c.raw[:at])
		c.flush() // ami az előző jel óta jött, az mégsem a vége volt
		name := c.raw[at+len(folderMark) : at+end]
		if !utf8.Valid(name) {
			name = c.decode(name)
		}
		c.folder = string(name)
		c.holding = true
		c.raw = c.raw[at+end+len(folderEnd):]
	}
	// A végén egy félbevágott betű vagy vezérlősor lehet: az megvárja a folytatást.
	keep := 0
	if !last {
		keep = unfinished(c.raw)
	}
	c.text(c.raw[:len(c.raw)-keep])
	c.raw = append([]byte{}, c.raw[len(c.raw)-keep:]...)
	if last && c.holding {
		c.ready = bytes.TrimSuffix(c.ready, []byte("\r\n")) // a cmd a jel elé üres sort tesz
	}
}

// unfinished: hány bájt marad a következő olvasásig.
func unfinished(data []byte) int {
	if at := bytes.LastIndexByte(data, 0x1b); at >= 0 && strings.HasPrefix(folderMark, string(data[at:])) {
		return len(data) - at
	}
	for back := 1; back <= min(3, len(data)); back++ {
		if b := data[len(data)-back]; utf8.RuneStart(b) {
			if b >= 0x80 && !utf8.FullRune(data[len(data)-back:]) {
				return back
			}
			break
		}
	}
	return 0
}

func (c *cmdOutput) text(data []byte) {
	if len(data) == 0 {
		return
	}
	text := c.convert(data)
	if !c.holding {
		c.ready = append(c.ready, text...)
		return
	}
	c.held = append(c.held, text...)
	if rest := strings.TrimPrefix(string(c.held), c.folder+">"); len(c.held) > len(c.folder)+1 && strings.TrimSpace(rest) != "" {
		c.flush()
	}
}

func (c *cmdOutput) flush() {
	c.ready = append(c.ready, c.held...)
	c.held, c.holding = nil, false
}

// convert: soronként dönt a kódolásról; a magányos újsor elé kocsivissza kell a terminálnak.
func (c *cmdOutput) convert(data []byte) []byte {
	var result []byte
	for len(data) > 0 {
		line := data
		if at := bytes.IndexByte(data, '\n'); at >= 0 {
			line = data[:at+1]
		}
		data = data[len(line):]
		if !utf8.Valid(line) {
			line = c.decode(line)
		}
		n := len(line)
		if n == 0 {
			continue
		}
		returned := c.returned
		c.returned = line[n-1] == '\r'
		if n > 1 {
			returned = line[n-2] == '\r'
		}
		if line[n-1] == '\n' && !returned {
			line = append(append([]byte{}, line[:n-1]...), '\r', '\n')
		}
		result = append(result, line...)
	}
	return result
}

// escapeForCmd: a külső cmd a parancsból semmit ne értelmezzen, és betűről betűre adja tovább a belsőnek.
// A % után is kell a ^, különben egy létező változót már a külső behelyettesítene.
func escapeForCmd(command string) string {
	const special = `"&|<>^()%!`
	var result strings.Builder
	percent := false
	for _, char := range command {
		if percent || strings.ContainsRune(special, char) {
			result.WriteByte('^')
		}
		result.WriteRune(char)
		percent = char == '%'
	}
	return result.String()
}
