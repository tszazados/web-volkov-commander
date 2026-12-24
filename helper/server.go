package main

// A segédprogram a szerveren: az api.php indítja (-api), ha a kérés egy tömörített fájl belsejét érinti.
// Egy kérést szolgál ki: a bemenet első sora a paraméterek JSON-ban, utána a kérés törzse; a kimenet első
// sora az állapotkód és a fejlécek JSON-ban, utána a válasz törzse. Az útvonalak itt a szerveréi ("/var/www").

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
)

var serverMode bool

func serveOnce() {
	serverMode = true
	prefix = ""
	signal.Ignore(syscall.SIGPIPE) // a megszakadt válasz írási hiba legyen, hogy takarítani tudjunk
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGHUP, syscall.SIGINT)
	defer stop()

	input := bufio.NewReader(os.Stdin)
	line, err := input.ReadBytes('\n')
	var start struct {
		Params    map[string]string `json:"params"`
		Passwords string            `json:"passwords"`
	}
	if err == nil {
		err = json.Unmarshal(line, &start)
	}
	output := &pipeResponse{header: http.Header{}, out: os.Stdout}
	if err != nil {
		writeJSON(output, http.StatusBadRequest, map[string]string{"error": "Invalid request"})
		return
	}
	form := url.Values{}
	for name, value := range start.Params {
		form.Set(name, value)
	}
	r := (&http.Request{Method: http.MethodPost, Header: http.Header{passwordHeader: {start.Passwords}}, Form: form, PostForm: form, Body: io.NopCloser(input)}).WithContext(ctx)
	handleAPI(output, r)
	output.WriteHeader(http.StatusOK)
}

type pipeResponse struct {
	header  http.Header
	out     io.Writer
	started bool
}

func (p *pipeResponse) Header() http.Header { return p.header }

func (p *pipeResponse) WriteHeader(status int) {
	if p.started {
		return
	}
	p.started = true
	headers := map[string]string{}
	for name := range p.header {
		headers[name] = p.header.Get(name)
	}
	data, _ := json.Marshal(map[string]any{"status": status, "headers": headers})
	_, _ = p.out.Write(append(data, '\n'))
}

func (p *pipeResponse) Write(data []byte) (int, error) {
	p.WriteHeader(http.StatusOK)
	return p.out.Write(data)
}

func (p *pipeResponse) Flush() {}
