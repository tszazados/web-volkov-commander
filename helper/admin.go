package main

// Műveletek rendszergazdaként. A segédprogram a felhasználó jogaival fut, és ez így is marad: ha egy művelet jogosultság miatt nem
// megy, a program elindítja saját magát még egyszer rendszergazdaként, és ehhez minden alkalommal a rendszer kér jelszót vagy
// engedélyt a saját ablakában (Linuxon a polkit, Windowson az UAC). A másodpéldány egyetlen művelet kéréseit szolgálja ki. A
// nézelődés (look) is egy ilyen művelet: mappákat és fájlokat olvas, és semmit sem változtat meg.
//
// action=permit for=copy          → {"permit": "..."}: az engedély megvan; a másodpéldány fut
// bármelyik kérés permit=...-tal  → a másodpéldány végzi el, ha az engedély arra szól
// action=permitend permit=...     → vége a műveletnek; a másodpéldány kilép
//
// Amelyik hibán ez segíthet, annak a válaszában ott a permit: true.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

// permitActions: melyik engedély milyen kérésekhez elég.
var permitActions = map[string][]string{
	"look": {"list", "info", "stat", "scan", "read", "find", "text", "image", "media", "download", "load", "bulk",
		"sizes", "tree", "digests", "checksums", "duplicates", "findfiles"},
	"copy":       {"scan", "stat", "copy", "mkdirs", "download", "upload", "uploadabort"},
	"move":       {"scan", "stat", "move", "mkdirs", "download", "upload", "uploadabort", "remove"},
	"delete":     {"scan", "delete", "remove"},
	"mkdir":      {"mkdir"},
	"attributes": {"attributes"},
	"edit":       {"load", "save"},
}

const (
	permitIdle = 5 * time.Minute // ennyi várakozás után újra engedélyt kell kérni
	adminReady = "ready\n"       // a másodpéldány első szava
)

var (
	// elevated: a másodpéldányban az engedély fajtája; a rendes segédprogramban üres.
	elevated string

	errPermitOver = apiError{message: "The permission of the administrator is over", cause: os.ErrPermission}
	errNoPermit   = fail("There was no permission from an administrator")
)

// permit: egy megadott engedély, és a másodpéldány, amelyik dolgozik vele.
type permit struct {
	kind    string
	browser string // a párosítás, amelyik kérte
	client  *http.ClientConn
	idle    *time.Timer
	lock    sync.Mutex
	busy    int    // ennyi kérés fut épp
	said    string // ami legutóbb a naplóba került
}

var (
	permits     = map[string]*permit{}
	permitsLock sync.Mutex
	asking      sync.Mutex // egyszerre egy ablak
)

// permitAction: az engedélyek kezelése, és a velük jövő kérések; found: hamis, ha a kérés nem ilyen.
func permitAction(q request) (result any, found bool, err error) {
	action, id := q.text("action"), q.text("permit")
	switch {
	case action == "permit":
		result, err = askPermit(q)
		return result, true, err
	case action == "permitend":
		if p := permitOf(q, id); p != nil {
			p.close()
		}
		return map[string]bool{"ended": true}, true, nil
	case id != "":
		p := permitOf(q, id)
		if p == nil {
			return nil, true, errPermitOver
		}
		if !slices.Contains(permitActions[p.kind], action) {
			return nil, true, fail("The permission of the administrator isn't for this")
		}
		return nil, true, p.forward(q)
	}
	return nil, false, nil
}

func permitOf(q request, id string) *permit {
	permitsLock.Lock()
	defer permitsLock.Unlock()
	if p := permits[id]; p != nil && p.browser == q.r.Header.Get("Authorization") {
		return p
	}
	return nil
}

func askPermit(q request) (any, error) {
	kind := q.text("for")
	if permitActions[kind] == nil {
		return nil, fail("Invalid parameter: for")
	}
	if !canElevate() {
		return nil, fail("This computer can't ask for the permission of an administrator")
	}
	if !asking.TryLock() {
		return nil, fail("Another window is already asking for the permission of an administrator")
	}
	defer asking.Unlock()
	say("Asking for the permission of an administrator: " + kind)
	conn, err := elevate(q.r.Context(), kind)
	if err != nil {
		say("No permission: " + explain(err))
		return nil, err
	}
	id, err := openPermit(kind, q.r.Header.Get("Authorization"), conn)
	if err != nil {
		return nil, err
	}
	if q.r.Context().Err() != nil { // közben elment a böngésző
		permitOf(q, id).close()
	}
	return map[string]string{"permit": id}, nil
}

// onlyHTTP2: egy engedély egy kapcsolat. Azon így egyszerre több kérés is mehet, és amelyiket a böngésző abbahagyja, az nem viszi
// magával a többit.
func onlyHTTP2() *http.Protocols {
	protocols := new(http.Protocols)
	protocols.SetUnencryptedHTTP2(true)
	return protocols
}

// openPermit: a másodpéldány már vár; a visszaadott jellel lehet neki kérést küldeni.
func openPermit(kind, browser string, conn net.Conn) (string, error) {
	transport := &http.Transport{DisableCompression: true, Protocols: onlyHTTP2(), DialContext: func(context.Context, string, string) (net.Conn, error) {
		return conn, nil
	}}
	client, err := transport.NewClientConn(context.Background(), "http", "administrator:80")
	if err != nil {
		conn.Close()
		return "", err
	}
	p := &permit{kind: kind, browser: browser, client: client}
	p.idle = time.AfterFunc(permitIdle, p.close)
	id := randomHex(16)
	permitsLock.Lock()
	permits[id] = p
	permitsLock.Unlock()
	return id, nil
}

// working: amíg egy kérés fut, az engedély nem jár le. A visszaadott függvény jelzi, hogy a kérésnek vége.
func (p *permit) working() func() {
	p.lock.Lock()
	defer p.lock.Unlock()
	p.busy++
	p.idle.Stop()
	return func() {
		p.lock.Lock()
		defer p.lock.Unlock()
		if p.busy--; p.busy == 0 {
			p.idle.Reset(permitIdle)
		}
	}
}

// close: a másodpéldány a kapcsolat bontására befejezi, amit épp csinál, és kilép.
func (p *permit) close() {
	permitsLock.Lock()
	for id, other := range permits {
		if other == p {
			delete(permits, id)
			defer say("The permission of the administrator is over: " + p.kind)
		}
	}
	permitsLock.Unlock()
	p.idle.Stop()
	_ = p.client.Close()
}

// forward: a kérés a másodpéldányé, a válasza a böngészőé.
func (p *permit) forward(q request) error {
	defer p.working()()
	params := url.Values{}
	for name, values := range q.r.Form {
		if name != "permit" {
			params[name] = values
		}
	}
	p.tell(permitted(p.kind, q))
	address, body, size := "http://administrator/api", io.Reader(strings.NewReader(params.Encode())), int64(-1)
	kind := q.r.Header.Get("Content-Type")
	if strings.HasPrefix(kind, "application/octet-stream") {
		address, body, size = address+"?"+params.Encode(), q.r.Body, q.r.ContentLength
	}
	ctx, cancel := context.WithCancel(q.r.Context())
	defer cancel() // ha a böngésző nem várja meg a válasz végét, a másodpéldány is abbahagyja
	r, err := http.NewRequestWithContext(ctx, http.MethodPost, address, body)
	if err != nil {
		return err
	}
	if size >= 0 {
		r.ContentLength = size
	}
	r.Header.Set("Content-Type", kind)
	r.Header.Set(passwordHeader, q.r.Header.Get(passwordHeader))
	response, err := p.client.RoundTrip(r)
	if err != nil {
		if q.r.Context().Err() == nil {
			p.close()
		}
		return errPermitOver
	}
	defer response.Body.Close()
	for name, values := range response.Header {
		q.w.Header()[name] = values
	}
	q.w.WriteHeader(response.StatusCode)
	flusher, _ := q.w.(http.Flusher)
	buffer := make([]byte, 64<<10)
	for {
		count, err := response.Body.Read(buffer)
		if count > 0 {
			if _, problem := q.w.Write(buffer[:count]); problem != nil {
				return nil // a böngésző abbahagyta
			} else if flusher != nil {
				flusher.Flush()
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			if q.r.Context().Err() == nil { // a másodpéldány hagyta abba: a böngésző se higgye, hogy ez az egész
				p.close()
				panic(http.ErrAbortHandler)
			}
			return nil
		}
	}
}

// tell: a naplóba, de ugyanaz egymás után csak egyszer.
func (p *permit) tell(text string) {
	p.lock.Lock()
	fresh := text != "" && text != p.said
	if fresh {
		p.said = text
	}
	p.lock.Unlock()
	if fresh {
		say("As administrator: " + text)
	}
}

// permitted: a kérés a naplóba; üres, ha csak az előzőhöz tartozik.
func permitted(kind string, q request) string {
	action, path := q.text("action"), q.text("path")
	switch action {
	case "scan", "stat", "info", "find", "media", "uploadabort":
		return ""
	case "load", "download": // a nézelődésnél ez maga a művelet
		if kind != "look" {
			return ""
		}
	case "read":
		if q.number("offset") > 0 {
			return ""
		}
	case "sizes", "bulk":
		var paths []string
		if _ = q.list(&paths); len(paths) > 0 {
			path = paths[0]
			if len(paths) > 1 {
				path += fmt.Sprintf(" and %d more", len(paths)-1)
			}
		}
	case "upload":
		if q.number("offset") > 0 {
			return ""
		}
	case "mkdir":
		if name := q.text("name"); strings.HasPrefix(name, prefix+"/") {
			path = name
		} else {
			path = joinClient(path, name)
		}
	case "attributes":
		var names []string
		_ = q.list(&names)
		path += ": " + strings.Join(names[:min(len(names), 5)], ", ")
		if len(names) > 5 {
			path += fmt.Sprintf(" and %d more", len(names)-5)
		}
	case "copy", "move", "delete":
		var items []entry
		if _ = q.list(&items); len(items) > 0 {
			path = items[0].From
			if items[0].To != "" {
				path += " to " + items[0].To
			}
			if len(items) > 1 {
				path += fmt.Sprintf(" and %d more", len(items)-1)
			}
		}
	}
	return action + " " + path
}

// permitHelps: a jogosultság hiánya volt-e a baj, és ezen a gépen egy rendszergazda segíthet-e rajta.
func permitHelps(err error, places ...filesystem) bool {
	if serverMode || elevated != "" || !errors.Is(err, os.ErrPermission) || !canElevate() {
		return false
	}
	for _, fs := range places {
		if _, local := homeOf(fs).(localFiles); !local {
			return false
		}
	}
	return true
}

// permitHelpsRequest: ugyanez a rövid kérésekre, amelyeknek egy útvonaluk van.
func permitHelpsRequest(q request, err error) bool {
	action, possible := q.text("action"), false
	for _, actions := range permitActions {
		possible = possible || slices.Contains(actions, action)
	}
	if !possible {
		return false
	}
	if strings.HasPrefix(q.text("path"), networkPrefix) || strings.HasPrefix(q.text("name"), networkPrefix) {
		return false
	}
	return permitHelps(err)
}

// inherit: rendszergazdaként a lecserélt fájl tulajdonosa és biztonsági címkéje az újé is lesz. Felhasználóként nem volna jogunk hozzá.
func inherit(fs filesystem, old, replacement string) {
	if _, local := fs.(localFiles); !local || elevated == "" {
		return
	}
	if info, err := os.Lstat(old); err == nil && info.Mode().IsRegular() {
		keepOwner(replacement, info)
		keepSecurityLabel(old, replacement)
	}
}

// ------------------------------------------------------------------ A másodpéldány

// serveAdmin: egyetlen kapcsolaton, a rendes segédprogram kéréseire válaszol, amíg az le nem bontja.
func serveAdmin(kind, call string) error {
	if permitActions[kind] == nil {
		return fail("Unknown permission")
	}
	conn, err := adminConnection(call)
	if err != nil {
		return err
	}
	elevated = kind
	becomeAdmin()
	if _, err := conn.Write([]byte(adminReady)); err != nil {
		return err
	}
	over := make(chan struct{})
	ended := sync.OnceFunc(func() { close(over) })
	var running sync.WaitGroup
	server := &http.Server{Protocols: onlyHTTP2(), Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		running.Add(1)
		defer running.Done()
		handleAPI(w, r)
	}), ConnState: func(_ net.Conn, state http.ConnState) {
		if state == http.StateClosed {
			ended()
		}
	}}
	go func() { _ = server.Serve(&singleConnection{conn: conn, over: over}) }()
	<-over
	running.Wait() // ami még fut, az is abbahagyja, és eltakarítja a félkész fájljait
	return nil
}

// singleConnection: a http.Server „kapuja", amelyen egyetlen kapcsolat jön.
type singleConnection struct {
	conn net.Conn
	over chan struct{}
}

func (s *singleConnection) Accept() (net.Conn, error) {
	if conn := s.conn; conn != nil {
		s.conn = nil
		return conn, nil
	}
	<-s.over
	return nil, net.ErrClosed
}

func (s *singleConnection) Close() error   { return nil }
func (s *singleConnection) Addr() net.Addr { return &net.UnixAddr{Name: "administrator", Net: "unix"} }

// waitReady: a másodpéldány első szava; hiba, ha előbb kilépett.
func waitReady(conn net.Conn) error {
	word := make([]byte, len(adminReady))
	if _, err := io.ReadFull(conn, word); err != nil {
		return err
	}
	if string(word) != adminReady {
		return fail("The program started as administrator gave an unknown answer")
	}
	return nil
}
