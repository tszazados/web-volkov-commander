package main

// Közös vágólap a telefonnal, a Commander szerverén lévő postaládán át (commander/clip/box.php). A tartalmat a
// küldő titkosítja (AES-256-GCM), a kulcs csak a két eszközön van meg. A párosítás: a képernyőn megjelenő
// QR-kódban egy egyszer használható ajánlat kulcsa van, a valódi titkot a telefon azzal bontja ki.

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"rsc.io/qr"
)

const (
	clipLimit     = 20 << 20
	clipTextLimit = 4 << 20
	clipText      = "text/plain"
	clipPNG       = "image/png"
	clipJPEG      = "image/jpeg"
)

// clipContent: ami a vágólapon van: szöveg, vagy egy kép fájlja.
type clipContent struct {
	Type string
	Data []byte
}

// phoneSettings: a phone.json; a Secret titkosítva (Windowson a rendszerrel).
type phoneSettings struct {
	Server string `json:"server"` // "https://…/commander/clip/"
	Secret string `json:"secret"`
	Device string `json:"device"`
	Paused bool   `json:"paused,omitempty"`
	Last   int64  `json:"last,omitempty"`
}

var phone struct {
	lock     sync.Mutex
	settings phoneSettings
	draft    phoneSettings // amíg a Commander a szerveren létre nem hozta
	stop     context.CancelFunc
	problem  string
	changed  chan struct{} // új tartalom a vágólapon
}

func phonePath() string { return filepath.Join(filepath.Dir(settingsPath), "phone.json") }

func loadPhone() {
	phone.lock.Lock()
	defer phone.lock.Unlock()
	if data, err := os.ReadFile(phonePath()); err == nil {
		_ = json.Unmarshal(data, &phone.settings)
	}
	startPhone()
}

// savePhone: a lock alatt hívandó.
func savePhone() error {
	data, _ := json.MarshalIndent(phone.settings, "", "  ")
	_ = os.MkdirAll(filepath.Dir(phonePath()), 0o700)
	temporary := phonePath() + ".new"
	if err := os.WriteFile(temporary, data, 0o600); err != nil {
		return fail("Can't save the phone connection: " + explain(err))
	}
	return os.Rename(temporary, phonePath())
}

// ------------------------------------------------------------------ Kulcsok és titkosítás

func derive(secret []byte, purpose string, size int) []byte {
	key, _ := hkdf.Key(sha256.New, secret, nil, "commander clip "+purpose, size)
	return key
}

func seal(key, plain []byte, context string) []byte {
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	nonce := make([]byte, gcm.NonceSize())
	_, _ = rand.Read(nonce)
	return gcm.Seal(nonce, nonce, plain, []byte(context))
}

func unseal(key, sealed []byte, context string) ([]byte, error) {
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	if len(sealed) < gcm.NonceSize() {
		return nil, errors.New("too short")
	}
	return gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte(context))
}

type clipHeader struct {
	Type string `json:"type"`
	Time int64  `json:"time"` // ezredmásodperc, a küldő órája szerint
}

// ------------------------------------------------------------------ A postaláda

type mailbox struct {
	server  string
	channel string
	auth    string
	data    []byte
	device  string
}

func newMailbox(settings phoneSettings) (*mailbox, error) {
	secret, err := base64.RawURLEncoding.DecodeString(unprotect(settings.Secret))
	if err != nil || len(secret) != 32 || settings.Server == "" {
		return nil, errors.New("not paired")
	}
	return &mailbox{
		server: settings.Server, device: settings.Device,
		channel: hex.EncodeToString(derive(secret, "channel", 16)),
		auth:    hex.EncodeToString(derive(secret, "auth", 32)),
		data:    derive(secret, "data", 32),
	}, nil
}

var phoneClient = &http.Client{Timeout: 2 * time.Minute}

type mailboxError struct {
	status  int
	message string
}

func (e mailboxError) Error() string {
	return fmt.Sprintf("the server answered %d %s", e.status, e.message)
}

func (m *mailbox) request(ctx context.Context, query string, body []byte) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, m.server+"box.php?"+query, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/octet-stream")
	request.Header.Set("X-Clip-Channel", m.channel)
	request.Header.Set("X-Clip-Key", m.auth)
	request.Header.Set("X-Clip-Device", m.device)
	response, err := phoneClient.Do(request)
	if err != nil {
		return nil, err
	}
	if response.StatusCode >= 300 {
		var answer struct{ Error string }
		_ = json.NewDecoder(io.LimitReader(response.Body, 1000)).Decode(&answer)
		response.Body.Close()
		return nil, mailboxError{response.StatusCode, answer.Error}
	}
	return response, nil
}

func (m *mailbox) put(ctx context.Context, content clipContent) error {
	header, _ := json.Marshal(clipHeader{content.Type, time.Now().UnixMilli()})
	plain := append(append(header, '\n'), content.Data...)
	ctx, stop := context.WithTimeout(ctx, 2*time.Minute)
	defer stop()
	response, err := m.request(ctx, "a=put", seal(m.data, plain, "clip "+m.device))
	if err == nil {
		response.Body.Close()
	}
	return err
}

// wait: a következő tartalom az after után; a nil azt jelenti, hogy még nem jött.
func (m *mailbox) wait(ctx context.Context, after int64) (*clipContent, int64, error) {
	ctx, stop := context.WithTimeout(ctx, 90*time.Second)
	defer stop()
	response, err := m.request(ctx, fmt.Sprintf("a=wait&after=%d", after), nil)
	if err != nil {
		return nil, after, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, after, nil
	}
	var number int64
	if _, err := fmt.Sscan(response.Header.Get("X-Clip-Number"), &number); err != nil {
		return nil, after, errors.New("the server answered something else")
	}
	sealed, err := io.ReadAll(io.LimitReader(response.Body, clipLimit+(1<<20)))
	if err != nil {
		return nil, after, err
	}
	plain, err := unseal(m.data, sealed, "clip "+response.Header.Get("X-Clip-Device"))
	if err != nil {
		return nil, number, nil // nem a mi kulcsunkkal készült: átlépjük
	}
	line, data, _ := bytes.Cut(plain, []byte("\n"))
	var header clipHeader
	if json.Unmarshal(line, &header) != nil {
		return nil, number, nil
	}
	return &clipContent{header.Type, data}, number, nil
}

// ------------------------------------------------------------------ A két irány

// startPhone: a lock alatt hívandó; az előző futását leállítja.
func startPhone() {
	if phone.stop != nil {
		phone.stop()
		phone.stop = nil
	}
	phone.problem = ""
	if phone.settings.Paused {
		return
	}
	box, err := newMailbox(phone.settings)
	if err != nil {
		return
	}
	ctx, stop := context.WithCancel(context.Background())
	phone.stop = stop
	phone.changed = make(chan struct{}, 1)
	go receiveLoop(ctx, box, phone.settings.Last)
	go sendLoop(ctx, box, phone.changed)
}

// clipboardChanged: a rendszer jelezte, hogy új tartalom van a vágólapon.
func clipboardChanged() {
	phone.lock.Lock()
	changed := phone.changed
	phone.lock.Unlock()
	select {
	case changed <- struct{}{}: // a nil csatorna sosem kész
	default:
	}
}

func setProblem(ctx context.Context, problem string) {
	phone.lock.Lock()
	defer phone.lock.Unlock()
	if ctx.Err() != nil || phone.problem == problem {
		return
	}
	phone.problem = problem
	if problem != "" {
		go say("Phone clipboard: " + problem)
	}
}

func receiveLoop(ctx context.Context, box *mailbox, last int64) {
	pause := time.Second
	for ctx.Err() == nil {
		content, number, err := box.wait(ctx, last)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			var answer mailboxError
			if errors.As(err, &answer) && answer.status == http.StatusForbidden {
				setProblem(ctx, "the server doesn't know this connection any more; connect the phone again")
				pause = 5 * time.Minute
			} else {
				setProblem(ctx, "can't reach the server ("+explain(err)+")")
			}
			select {
			case <-ctx.Done():
			case <-time.After(pause):
			}
			pause = min(pause*2, 5*time.Minute)
			continue
		}
		pause = time.Second
		setProblem(ctx, "")
		if number == last {
			continue
		}
		last = number
		phone.lock.Lock()
		if ctx.Err() == nil {
			phone.settings.Last = last
			_ = savePhone()
		}
		phone.lock.Unlock()
		if content == nil || ctx.Err() != nil {
			continue
		}
		what := map[string]string{clipText: "Text", clipPNG: "An image", clipJPEG: "An image"}[content.Type]
		if what == "" {
			continue
		}
		if err := writeClip(*content); err != nil {
			announce("From the phone", "It couldn't be put on the clipboard: "+explain(err))
		} else {
			announce("From the phone", what+" is on the clipboard; you can paste it.")
		}
	}
}

func sendLoop(ctx context.Context, box *mailbox, changed chan struct{}) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-changed:
		}
		select { // a programok több lépésben töltik fel a vágólapot
		case <-ctx.Done():
			return
		case <-time.After(300 * time.Millisecond):
		}
		select {
		case <-changed:
		default:
		}
		content, err := readClip()
		if err != nil || content == nil {
			continue
		}
		limit := clipLimit
		if content.Type == clipText {
			limit = clipTextLimit
		}
		if len(content.Data) > limit {
			say("Phone clipboard: too large to send")
			continue
		}
		if err := box.put(ctx, *content); err != nil && ctx.Err() == nil {
			setProblem(ctx, "can't send to the server ("+explain(err)+")")
		}
	}
}

// ------------------------------------------------------------------ A Commander kérései

func phoneState() map[string]any {
	phone.lock.Lock()
	defer phone.lock.Unlock()
	return map[string]any{
		"paired": phone.settings.Secret != "", "server": phone.settings.Server, "paused": phone.settings.Paused,
		"problem": phone.problem, "sends": canWatchClip, "receives": canWriteClip(),
	}
}

func setPaused(paused bool) error {
	phone.lock.Lock()
	defer phone.lock.Unlock()
	phone.settings.Paused = paused
	startPhone()
	return savePhone()
}

func phonePaired() (paired, paused bool) {
	phone.lock.Lock()
	defer phone.lock.Unlock()
	return phone.settings.Secret != "", phone.settings.Paused
}

// phoneAction: found hamis, ha nem ilyen kérés.
func phoneAction(q request) (result any, found bool, err error) {
	switch q.text("action") {
	case "phonestate":
		return phoneState(), true, nil
	case "phonestart":
		result, err = offerPhone(q)
		return result, true, err
	case "phoneconfirm": // a Commander létrehozta a csatornát a szerveren
		phone.lock.Lock()
		defer phone.lock.Unlock()
		if phone.draft.Secret == "" {
			return nil, true, fail("Start the pairing again")
		}
		phone.settings, phone.draft = phone.draft, phoneSettings{}
		phone.settings.Paused = false
		startPhone()
		return map[string]bool{"started": true}, true, savePhone()
	case "phonepause":
		return map[string]bool{"done": true}, true, setPaused(q.text("on") == "1")
	case "phoneforget":
		phone.lock.Lock()
		defer phone.lock.Unlock()
		channel := ""
		if box, err := newMailbox(phone.settings); err == nil {
			channel = box.channel
		}
		phone.settings = phoneSettings{}
		startPhone()
		return map[string]string{"channel": channel}, true, savePhone()
	}
	return nil, false, nil
}

// offerPhone: ajánlat egy új telefonnak. A titok a szervernek csak visszafejthetetlenül jut el.
func offerPhone(q request) (any, error) {
	server := q.text("server")
	target, err := url.Parse(server)
	origin := q.r.Header.Get("Origin")
	if err != nil || origin == "" || !strings.HasPrefix(server, origin+"/") || !(strings.HasSuffix(target.Path, "/") && target.RawQuery == "" || target.RawQuery == "f=clip/") || target.Fragment != "" {
		return nil, fail("Invalid parameter: server")
	}
	if host := target.Hostname(); target.Scheme != "https" && host != "127.0.0.1" && host != "localhost" {
		return nil, fail("The phone clipboard needs HTTPS")
	}
	phone.lock.Lock()
	defer phone.lock.Unlock()
	draft := phone.settings
	if draft.Secret == "" || draft.Server != server {
		secret := make([]byte, 32)
		_, _ = rand.Read(secret)
		stored, err := protect(base64.RawURLEncoding.EncodeToString(secret))
		if err != nil {
			return nil, err
		}
		draft = phoneSettings{Server: server, Secret: stored, Device: randomHex(8)}
	}
	box, err := newMailbox(draft)
	if err != nil {
		return nil, fail("The saved phone connection can't be read; disconnect it first")
	}
	phone.draft = draft

	once := make([]byte, 32)
	_, _ = rand.Read(once)
	name, _ := os.Hostname()
	plain, _ := json.Marshal(map[string]string{"secret": unprotect(draft.Secret), "name": name})
	link := server + "#" + base64.RawURLEncoding.EncodeToString(once)
	code, err := qr.Encode(link, qr.M)
	if err != nil {
		return nil, err
	}
	rows := make([]string, code.Size)
	for y := range rows {
		row := make([]byte, code.Size)
		for x := range row {
			row[x] = '0'
			if code.Black(x, y) {
				row[x] = '1'
			}
		}
		rows[y] = string(row)
	}
	keyHash := sha256.Sum256([]byte(box.auth))
	return map[string]any{
		"channel": box.channel, "key": hex.EncodeToString(keyHash[:]),
		"offer": hex.EncodeToString(derive(once, "offer id", 16)),
		"blob":  base64.StdEncoding.EncodeToString(seal(derive(once, "offer key", 32), plain, "offer")),
		"link":  link, "qr": rows,
	}, nil
}
