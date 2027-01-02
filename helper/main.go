// A tszazados' web commander segédprogramja: a böngésző gépének fájljait adja a Commandernek.
//
// Csak a 127.0.0.1-en figyel. Egy weboldal csak párosítás után kap hozzáférést: a program értesítésében
// megjelenő kódot be kell írni a Commanderbe, ami ezután egy titkos kulccsal (tokennel) kérdez.
// Ugyanazokat a kéréseket érti, mint a szerver api.php-je, csak az útvonalak "pc:" előtagúak.
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

var version = "dev" // a kiadásnál: -ldflags "-X main.version=v1.2.3"

const defaultPort = 36715

type pairing struct {
	Origin    string    `json:"origin"`
	TokenHash string    `json:"tokenHash"`
	Created   time.Time `json:"created"`
}

type settings struct {
	Pairings    []pairing `json:"pairings"`
	CommandsOff bool      `json:"commandsOff,omitempty"` // a párosított böngészők ne futtathassanak parancsokat; csak itt, a gépen állítható
}

// A folyamatban lévő párosítás: a kód értesítésben és a program ablakában jelenik meg.
type pendingPairing struct {
	origin   string
	code     string
	expires  time.Time
	attempts int
}

var (
	settingsPath string
	state        settings
	stateLock    sync.Mutex
	pending      *pendingPairing
	port         int
	wrongCodes   int       // az indulás óta; a végigpróbálgatás ellen
	lastStart    time.Time // az utolsó párosítási kérés
)

const maxWrongCodes = 10

var codeLife = 3 * time.Minute // eddig érvényes egy kód

func main() {
	if runDemo() {
		return
	}
	prepareConsole()
	flag.IntVar(&port, "port", defaultPort, "the port to listen on (127.0.0.1 only)")
	unpair := flag.Bool("unpair", false, "forget every paired browser and exit")
	commands := flag.String("commands", "", "\"off\" or \"on\": may the paired browsers run commands on this computer (they may, until it is turned off), and exit")
	autostart := flag.String("autostart", "", "\"on\" or \"off\": start in the background at every sign-in (on Linux right now too), and exit")
	flag.BoolVar(&background, "background", false, "start without a notification (used by the automatic start)")
	flag.BoolVar(&upgraded, "upgraded", false, "started by the previous version, after an upgrade")
	showVersion := flag.Bool("version", false, "print the version and exit")
	admin := flag.String("admin", "", "serve one operation as an administrator (the helper starts itself this way, after the system gave the permission)")
	adminCall := flag.String("admin-call", "", "where the helper waits for the one started as an administrator (on Windows)")
	api := flag.Bool("api", false, "serve one request from the standard input (used by api.php on the server)")
	licenses := flag.Bool("licenses", false, "print the licenses and exit")
	flag.Parse()
	if *api {
		serveOnce()
		return
	}
	if *admin != "" {
		if err := serveAdmin(*admin, *adminCall); err != nil {
			fmt.Fprintln(os.Stderr, explain(err))
			os.Exit(1)
		}
		return
	}
	if *licenses {
		fmt.Println(licenseText)
		return
	}
	if *showVersion {
		fmt.Println(version)
		return
	}

	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	settingsPath = filepath.Join(dir, "web-volkov-commander", "helper.json")
	loadSettings()
	loadNetwork()
	if *unpair {
		state.Pairings = nil
		saveSettings()
		fmt.Println("Every paired browser has been forgotten.")
		return
	}

	if *commands != "" {
		if *commands != "on" && *commands != "off" {
			fmt.Fprintln(os.Stderr, "Use -commands on or -commands off.")
			os.Exit(2)
		}
		allowCommands(*commands == "on")
		fmt.Println("If the helper is running, exit it and start it again.")
		return
	}

	if *autostart != "" {
		if *autostart != "on" && *autostart != "off" {
			fmt.Fprintln(os.Stderr, "Use -autostart on or -autostart off.")
			os.Exit(2)
		}
		if err := autostartSwitch(*autostart == "on"); err != nil {
			fmt.Fprintln(os.Stderr, explain(err))
			os.Exit(1)
		}
		return
	}

	address := fmt.Sprintf("127.0.0.1:%d", port)
	listener, err := net.Listen("tcp", address)
	if err != nil && replaceOlder() {
		for wait := 0; wait < 50 && err != nil; wait++ {
			time.Sleep(100 * time.Millisecond)
			listener, err = net.Listen("tcp", address)
		}
	}
	if err != nil {
		if alreadyRunning() {
			return
		}
		text := fmt.Sprintf("Can't listen on %s: %v\n\nAnother copy, perhaps an older version, may still be running: close that first.", address, err)
		fmt.Fprintln(os.Stderr, text)
		startProblem(text)
		os.Exit(1)
	}
	say(fmt.Sprintf("%s helper %s (%s/%s), listening on http://%s", programName, version, runtime.GOOS, runtime.GOARCH, address))
	say("Author: tszazados (Opus 5.6). Free software under the GNU AGPL 3.0 license; the source code is at " + sourceURL)
	if len(state.Pairings) > 0 {
		say(fmt.Sprintf("%d paired browser(s). To forget them, start the program with -unpair.", len(state.Pairings)))
	}
	server := &http.Server{Handler: http.HandlerFunc(handle), ReadHeaderTimeout: 30 * time.Second}
	loadPhone()
	go finishUpdate()
	go func() {
		err := server.Serve(listener)
		announce("Stopped", err.Error())
	}()
	runUI()
}

func loadSettings() {
	data, err := os.ReadFile(settingsPath)
	if err == nil {
		_ = json.Unmarshal(data, &state)
	}
}

func saveSettings() {
	data, _ := json.MarshalIndent(state, "", "  ")
	_ = os.MkdirAll(filepath.Dir(settingsPath), 0o700)
	if err := os.WriteFile(settingsPath, data, 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "Can't save %s: %v\n", settingsPath, err)
	}
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// authorized: a kérés tokenje egy párosított böngészőé, és ugyanarról az oldalról jön.
func authorized(r *http.Request) bool {
	stateLock.Lock()
	defer stateLock.Unlock()
	return pairingOf(r) != nil
}

// pairingOf: a kérés párosítása; a stateLock már a hívóé.
func pairingOf(r *http.Request) *pairing {
	token, found := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !found || token == "" {
		return nil
	}
	hash := hashToken(token)
	origin := r.Header.Get("Origin")
	for i, p := range state.Pairings {
		if subtle.ConstantTimeCompare([]byte(p.TokenHash), []byte(hash)) == 1 && (origin == "" || origin == p.Origin) {
			return &state.Pairings[i]
		}
	}
	return nil
}

// runningVersion: a kapunkon már futó segédprogram verziója, vagy "".
func runningVersion() string {
	client := http.Client{Timeout: 2 * time.Second}
	response, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/hello", port))
	if err != nil {
		return ""
	}
	defer response.Body.Close()
	var hello struct{ App, Version string }
	if json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&hello) != nil || hello.App != "web-volkov-commander-helper" {
		return ""
	}
	return hello.Version
}

// olderVersion: az a régebbi-e, mint a b ("0.9.0" < "0.12.0"). Ami nem ilyen szám, azt nem hasonlítja.
func olderVersion(a, b string) bool {
	var x, y [3]int
	if n, _ := fmt.Sscanf(strings.TrimPrefix(a, "v"), "%d.%d.%d", &x[0], &x[1], &x[2]); n != 3 {
		return false
	}
	if n, _ := fmt.Sscanf(strings.TrimPrefix(b, "v"), "%d.%d.%d", &y[0], &y[1], &y[2]); n != 3 {
		return false
	}
	return slices.Compare(x[:], y[:]) < 0
}

// localHost: más névvel érkező kérés egy idegen domain trükkje lehet (DNS rebinding).
func localHost(r *http.Request) bool {
	host, hostPort, err := net.SplitHostPort(r.Host)
	if err != nil || hostPort != strconv.Itoa(port) {
		return false
	}
	return host == "127.0.0.1" || host == "localhost" || host == "::1"
}

func handle(w http.ResponseWriter, r *http.Request) {
	if !localHost(r) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	header := w.Header()
	if origin := r.Header.Get("Origin"); origin != "" {
		header.Set("Access-Control-Allow-Origin", origin)
		header.Set("Vary", "Origin")
		header.Set("Access-Control-Expose-Headers", "X-File-Size, X-File-Time, X-File-Offset, X-File-Writable")
	}
	if r.Method == http.MethodOptions {
		header.Set("Access-Control-Allow-Methods", "GET, POST")
		header.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, "+passwordHeader)
		header.Set("Access-Control-Allow-Private-Network", "true")
		header.Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	header.Set("Cache-Control", "no-store")
	if strings.HasPrefix(r.URL.Path, mediaPrefix) {
		handleMedia(w, r)
		return
	}

	switch r.URL.Path {
	case "/hello":
		writeJSON(w, http.StatusOK, map[string]any{"app": "web-volkov-commander-helper", "version": version, "os": runtime.GOOS, "platform": platform, "authorized": authorized(r), "commands": authorized(r) && commandsAllowed()})
	case "/pair":
		handlePairing(w, r)
	case "/api":
		if !authorized(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "This browser is not paired with the helper"})
			return
		}
		handleAPI(w, r)
	default:
		http.NotFound(w, r)
	}
}

// handlePairing: step=start értesítésben és az ablakban mutatja a kódot, step=confirm a helyes kódért tokent ad.
func handlePairing(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if r.Method != http.MethodPost || origin == "" || origin == "null" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Pairing works only from a web page"})
		return
	}
	stateLock.Lock()
	defer stateLock.Unlock()
	if wrongCodes >= maxWrongCodes {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Too many wrong codes; restart the helper program"})
		return
	}
	switch r.FormValue("step") {
	case "start":
		if time.Since(lastStart) < 2*time.Second {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Wait a moment and try again"})
			return
		}
		lastStart = time.Now()
		number, _ := rand.Int(rand.Reader, big.NewInt(1_000_000))
		code := fmt.Sprintf("%06d", number.Int64())
		pending = &pendingPairing{origin: origin, code: code, expires: time.Now().Add(codeLife)}
		announceCode("Code: "+code[:3]+" "+code[3:], origin+" wants to use this computer's files and programs. If that is you, type this code into the Commander.")
		writeJSON(w, http.StatusOK, map[string]bool{"started": true})
	case "confirm":
		code := strings.ReplaceAll(r.FormValue("code"), " ", "")
		if pending == nil || pending.origin != origin || time.Now().After(pending.expires) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The code has expired; start again"})
			return
		}
		if subtle.ConstantTimeCompare([]byte(code), []byte(pending.code)) != 1 {
			pending.attempts++
			wrongCodes++
			if pending.attempts >= 3 {
				pending = nil
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Wrong code three times; start again"})
			} else {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Wrong code"})
			}
			return
		}
		pending = nil
		raw := make([]byte, 32)
		_, _ = rand.Read(raw)
		token := hex.EncodeToString(raw)
		state.Pairings = append(state.Pairings, pairing{Origin: origin, TokenHash: hashToken(token), Created: time.Now()})
		saveSettings()
		what := "files and programs"
		if state.CommandsOff {
			what = "files"
		}
		announce("Paired", origin+" can use this computer's "+what+" from now on.")
		writeJSON(w, http.StatusOK, map[string]string{"token": token})
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Unknown step"})
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// apiError: a felhasználónak szóló hiba; a többi hibát is így adjuk tovább, a rendszer szövegével.
type apiError struct {
	message string
	lost    bool  // a kapcsolat szakadt meg: később még sikerülhet
	cause   error // a rendszer hibája, amelyből lett
}

func (e apiError) Error() string { return e.message }
func (e apiError) Unwrap() error { return e.cause }

func fail(message string) error { return apiError{message: message} }

// because: mi nem sikerült, és a rendszer szerint miért.
func because(message string, err error) error {
	return apiError{message: message + ": " + explain(err), cause: err}
}

// connectionLost: a távoli kiszolgálóval szakadt-e meg a kapcsolat; ilyenkor a böngésző egy ideig újra próbálja.
func connectionLost(err error) bool {
	var api apiError
	if errors.As(err, &api) {
		return api.lost
	}
	var answer ftpError
	if errors.As(err, &answer) { // a kiszolgáló bontott, vagy az adatkapcsolat nem jött létre
		return answer.code == 421 || answer.code == 425 || answer.code == 426
	}
	var timeout net.Error // a rendszer minden hibája ilyen, ezért csak az időtúllépés számít
	return errors.Is(err, sftp.ErrSSHFxConnectionLost) || errors.Is(err, io.EOF) || errors.Is(err, net.ErrClosed) ||
		errors.As(err, new(*net.OpError)) || errors.As(err, &timeout) && timeout.Timeout()
}

// explain: a rendszer hibaüzenete röviden, mint a szerveren ("Permission denied", "File not found").
func explain(err error) string {
	var api apiError
	switch {
	case errors.As(err, &api):
		return api.message
	case errors.Is(err, os.ErrNotExist):
		return "File not found"
	case errors.Is(err, os.ErrPermission):
		return "Permission denied"
	case errors.Is(err, os.ErrExist):
		return "A file with this name already exists"
	}
	var status *sftp.StatusError
	if errors.As(err, &status) {
		switch status.FxCode() {
		case sftp.ErrSSHFxFailure:
			return "The server refused the operation"
		case sftp.ErrSSHFxOpUnsupported:
			return "The server doesn't support this operation"
		}
	}
	if errors.Is(err, sftp.ErrSSHFxConnectionLost) || (errors.Is(err, io.EOF) || errors.Is(err, net.ErrClosed)) {
		return "The network connection was lost"
	}
	var pathError *os.PathError
	if errors.As(err, &pathError) {
		return capitalize(pathError.Err.Error())
	}
	var linkError *os.LinkError
	if errors.As(err, &linkError) {
		return capitalize(linkError.Err.Error())
	}
	return capitalize(err.Error())
}

func capitalize(text string) string {
	if text == "" {
		return text
	}
	return strings.ToUpper(text[:1]) + text[1:]
}
