package main

// Videó és hang az F3-hoz. A böngésző lejátszója maga kéri a fájlt, darabokban, és nem tud kulcsot küldeni: ezért a
// párosított oldal előbb egy egyszeri címet kér, amely csak ezt az egy fájlt adja, a program leállásáig.

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// mediaTypes: csak ezeket adjuk ki így; a típus a névből jön, hogy a fájl ne lehessen például weboldal.
var mediaTypes = map[string]string{
	"mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/mp4", "webm": "video/webm", "mkv": "video/webm", "ogv": "video/ogg", "3gp": "video/3gpp",
	"mp3": "audio/mpeg", "m4a": "audio/mp4", "aac": "audio/aac", "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg", "flac": "audio/flac", "wav": "audio/wav",
}

const (
	mediaPrefix = "/media/"
	mediaPiece  = 4 << 20 // egy válasz legfeljebb ekkora, hogy a megállított film ne foglaljon kapcsolatot
	mediaTicket = 64      // ennyi cím él egyszerre
)

var (
	mediaLock    sync.Mutex
	mediaTickets = map[string]string{}
	mediaOrder   []string
)

func mediaType(name string) string {
	return mediaTypes[strings.ToLower(strings.TrimPrefix(path.Ext(name), "."))]
}

// mediaAction: egy cím a fájlhoz; üres, ha csak egészben letöltve játszható le (egy tömörített fájlban van, vagy csak a
// rendszergazda olvashatja).
func mediaAction(q request) (any, error) {
	fs, name, err := q.path("path")
	if err != nil {
		return nil, err
	}
	if mediaType(name) == "" {
		return nil, fail("Not a video or audio file")
	}
	file, _, err := openFile(fs, name)
	if err != nil {
		return nil, err
	}
	file.Close()
	if _, inside := fs.(*archiveFiles); inside || serverMode || elevated != "" {
		return map[string]string{"url": ""}, nil
	}
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	ticket := hex.EncodeToString(raw)
	mediaLock.Lock()
	defer mediaLock.Unlock()
	if len(mediaOrder) >= mediaTicket {
		delete(mediaTickets, mediaOrder[0])
		mediaOrder = mediaOrder[1:]
	}
	mediaTickets[ticket] = q.text("path")
	mediaOrder = append(mediaOrder, ticket)
	return map[string]string{"url": mediaPrefix + ticket}, nil
}

var openRange = regexp.MustCompile(`^bytes=(\d{1,18})-(\d{0,18})$`)

// handleMedia: a fájl egy darabja a lejátszónak.
func handleMedia(w http.ResponseWriter, r *http.Request) {
	mediaLock.Lock()
	name, found := mediaTickets[strings.TrimPrefix(r.URL.Path, mediaPrefix)]
	mediaLock.Unlock()
	if !found || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		http.NotFound(w, r)
		return
	}
	fs, name, err := resolve(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	file, info, err := openFile(fs, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	if part := openRange.FindStringSubmatch(r.Header.Get("Range")); part != nil {
		from, _ := strconv.ParseInt(part[1], 10, 64)
		to, err := strconv.ParseInt(part[2], 10, 64)
		if err != nil || to-from >= mediaPiece {
			r.Header.Set("Range", "bytes="+part[1]+"-"+strconv.FormatInt(from+mediaPiece-1, 10))
		}
	}
	w.Header().Set("Content-Type", mediaType(name))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), file)
}
