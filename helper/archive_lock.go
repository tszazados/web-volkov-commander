package main

// Jelszavas archívumok. A jelszót a Commander kéri, és csak a böngészőlap memóriájában tartja: minden kéréssel
// újra megkapjuk, egy fejlécben (nem az URL-ben, mert az a kiszolgáló naplójába kerülne). A 7z-t és a rart a
// könyvtáruk visszafejti; a zip két titkosítását (a régi ZipCrypto és a WinZip AES) ez a fájl ismeri.

import (
	"archive/zip"
	"bytes"
	"compress/bzip2"
	"compress/flate"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash"
	"hash/crc32"
	"io"
	"os"
	"reflect"

	"github.com/bodgit/sevenzip"
	"github.com/klauspost/compress/zstd"
	"github.com/nwaples/rardecode/v2"
	"golang.org/x/text/encoding/charmap"
)

// passwordError: az archívumhoz jelszó kell, vagy (wrong) a kapott nem jó; a Commander ilyenkor kérdez.
type passwordError struct {
	label string
	wrong bool
}

func (e passwordError) Error() string {
	if e.wrong {
		return "Wrong password: " + e.label
	}
	return "A password is needed: " + e.label
}

var (
	errEncrypted   = fail("The archive is password-protected")
	errBadPassword = fail("Wrong password")
)

const passwordHeader = "X-Commander-Passwords"

// newPassword: így kezdődik annak a kulcsa, amelyikkel új archívumot kell készíteni.
const newPassword = "new:"

// readPasswords: a fejlécben base64-ben egy JSON: {"az archívum útvonala": "jelszó"}.
func readPasswords(header string) map[string]string {
	result := map[string]string{}
	if data, err := base64.StdEncoding.DecodeString(header); err == nil {
		_ = json.Unmarshal(data, &result)
	}
	return result
}

func (a *archiveFiles) password() string { return a.session.passwords[a.label] }

// problem: a visszafejtés hibája, hogy a Commander kérdezhessen. guarded: a tétel biztosan titkosított.
func (a *archiveFiles) problem(err error, guarded bool) error {
	var seven *sevenzip.ReadError
	switch {
	case err == nil, err == io.EOF, errors.As(err, new(passwordError)), errors.As(err, new(loginError)),
		errors.Is(err, context.Canceled), errors.Is(err, os.ErrPermission), errors.Is(err, zip.ErrAlgorithm):
		return err
	case errors.Is(err, errEncrypted), errors.Is(err, errBadPassword), errors.Is(err, rardecode.ErrArchiveEncrypted),
		errors.Is(err, rardecode.ErrArchivedFileEncrypted), errors.Is(err, rardecode.ErrBadPassword),
		errors.As(err, &seven) && seven.Encrypted,
		guarded && a.password() != "":
		return passwordError{a.label, a.password() != ""}
	}
	return err
}

// guardedStream: egy titkosított tétel; rossz jelszónál sokszor csak olvasás közben derül ki a baj.
type guardedStream struct {
	io.ReadCloser
	archive *archiveFiles
	guarded bool
}

func (s guardedStream) Read(data []byte) (int, error) {
	count, err := s.ReadCloser.Read(data)
	return count, s.archive.problem(err, s.guarded)
}

func (a *archiveFiles) openEntry(index int) (io.ReadCloser, error) {
	guarded := a.entries[index].Locked
	if guarded && a.password() == "" {
		return nil, passwordError{a.label, false}
	}
	if guarded && a.kind.container == "7z" && !a.tried {
		// A tömörítés nélküli 7z-ben a rossz jelszó csak a fájl végén derül ki: egy kicsin előbb kipróbáljuk.
		a.tried = true
		if err := a.trySeven(); err != nil {
			a.tried = false
			return nil, err
		}
	}
	stream, err := a.reader.open(index)
	if err != nil {
		return nil, a.problem(err, guarded)
	}
	return guardedStream{stream, a, guarded}, nil
}

const probeSize = 1 << 20

// trySeven: a legkisebb titkosított fájl a végéig olvasva.
func (a *archiveFiles) trySeven() error {
	smallest := -1
	for index, entry := range a.entries {
		if entry.Locked && entry.Size > 0 && (smallest < 0 || entry.Size < a.entries[smallest].Size) {
			smallest = index
		}
	}
	if smallest < 0 || a.entries[smallest].Size > 16*probeSize {
		return nil
	}
	stream, err := a.openEntry(smallest)
	if err != nil {
		return err
	}
	defer stream.Close()
	_, err = io.Copy(io.Discard, stream)
	return err
}

// sevenGuarded: a tétel tömörítési láncában van-e titkosítás. A könyvtár ezt csak hibaként jelzi, amikor már
// késő, ezért a belső adataiból olvassuk ki (csak olvasva); a TestLockedReading figyeli, hogy megvannak-e még.
func sevenGuarded(reader *sevenzip.Reader) (result func(stream int) bool) {
	defer func() {
		if recover() != nil {
			result = func(int) bool { return false }
		}
	}()
	folders := reflect.ValueOf(reader).Elem().FieldByName("si").Elem().FieldByName("unpackInfo").Elem().FieldByName("folder")
	guarded := map[int]bool{}
	for i := 0; i < folders.Len(); i++ {
		coders := folders.Index(i).Elem().FieldByName("coder")
		for k := 0; k < coders.Len(); k++ {
			if bytes.Equal(coders.Index(k).Elem().FieldByName("id").Bytes(), []byte{0x06, 0xf1, 0x07, 0x01}) { // AES-256 + SHA-256
				guarded[i] = true
			}
		}
	}
	return func(stream int) bool { return guarded[stream] }
}

// probe: megnyílik-e a tétel; a hosszú műveletek előtt, amíg még kérdezni lehet.
func (a *archiveFiles) probe(index int) error {
	stream, err := a.openEntry(index)
	if err == nil {
		_, err = io.CopyN(io.Discard, stream, probeSize)
		stream.Close()
	}
	if errors.As(err, new(passwordError)) || errors.As(err, new(loginError)) {
		return err
	}
	return nil // más hiba a művelet közben derül ki, a saját tételénél
}

// firstLocked: az első tétel, amelyikhez jelszó kell, vagy -1.
func (a *archiveFiles) firstLocked() int {
	for index, entry := range a.entries {
		if entry.Locked && entry.Size > 0 {
			return index
		}
	}
	return -1
}

// readable: a tétel kiolvasható-e a mostani jelszóval. Archívumonként egyszer nézzük meg.
func (a *archiveFiles) readable(n *node) error {
	if a.probed || n.index < 0 || n.content != nil || n.dir() || a.reader == nil {
		return nil
	}
	index := n.index
	if !a.entries[index].Locked {
		return nil
	}
	if a.kind.container == "rar" { // elölről kell olvasni: a legközelebbi is jó
		index = max(a.firstLocked(), 0)
	}
	a.probed = true
	return a.probe(index)
}

// sealing: milyen jelszóval kell az új tételeket titkosítani; "", ha semmilyennel. A meglévő archívumét előbb
// ellenőrizzük, hogy ne kerüljenek bele két különböző jelszóval védett fájlok.
func (a *archiveFiles) sealing() (string, error) {
	fresh := a.session.passwords[newPassword+a.label]
	if a.opened == nil || a.reader == nil {
		return fresh, nil
	}
	index := a.firstLocked()
	if index < 0 && a.hidden { // a nevek is titkosítva vannak, de fájl nincs benne
		return a.password(), nil
	}
	if index < 0 {
		return fresh, nil
	}
	if err := a.probe(index); err != nil {
		return "", err
	}
	if a.password() == "" {
		return "", passwordError{a.label, false}
	}
	return a.password(), nil
}

// needPasswords: a művelet előtt kiderül, kell-e jelszó: a források olvasásához, vagy egy védett archívum
// módosításához. A zip átnevezéséhez és törléséhez nem kell; a 7z-t és a rart ilyenkor is újra kell csomagolni.
func needPasswords(q request, action string, items []entry) error {
	changes := func(archive *archiveFiles, adding bool) error {
		tool := archive.kind.container == "7z" || archive.kind.container == "rar"
		if archive.sealed || !(tool || adding) {
			return nil
		}
		archive.sealed = true
		_, err := archive.sealing()
		return err
	}
	for _, item := range items {
		fs, path, err := q.archives.resolve(item.From, asFile)
		if err != nil {
			return err
		}
		source, _ := fs.(*archiveFiles)
		var target *archiveFiles
		if item.To != "" && !item.Remove {
			fs, _, err := q.archives.resolve(item.To, asTarget)
			if err != nil {
				return err
			}
			target, _ = fs.(*archiveFiles)
		}
		inside := action == "move" && source == target
		if target != nil {
			if err := changes(target, !inside); err != nil {
				return err
			}
		}
		if source != nil && action != "copy" {
			if err := changes(source, false); err != nil {
				return err
			}
		}
		if source != nil && action != "delete" && !inside {
			if found, err := source.lookup(path, false); err == nil {
				if err := source.readable(found); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// ------------------------------------------------------------------ zip: olvasás

const (
	zipLocked    = 0x1
	zipDescribed = 0x8
	zipStrong    = 0x40 // a PKWARE saját, zárt titkosítása
	zipUTF8      = 0x800
	zipAES       = 99
	zipAESExtra  = 0x9901
	aesMACSize   = 10
)

// passwordForms: a régi programok az ékezetes jelszót a saját kódlapjukkal használták.
func passwordForms(password string) [][]byte {
	result := [][]byte{[]byte(password)}
	if !ascii(password) {
		for _, page := range []*charmap.Charmap{charmap.CodePage852, charmap.Windows1250} {
			if form, err := page.NewEncoder().Bytes([]byte(password)); err == nil {
				result = append(result, form)
			}
		}
	}
	return result
}

// zipTrial: a régi titkosítás egyetlen ellenőrző bájtja minden századik rossz jelszót átengedi; ennyi tartalmat
// próbálunk ki előre, hogy ne szemetet mutassunk.
const zipTrial = 1 << 20

func openLockedZip(f *zip.File, password string) (io.ReadCloser, error) {
	if f.Flags&zipStrong != 0 {
		return nil, zip.ErrAlgorithm
	}
	if password == "" {
		return nil, errEncrypted
	}
	if f.Method == zipAES {
		return openZipForm(f, password, nil)
	}
	for _, form := range passwordForms(password) {
		trial, err := openZipForm(f, "", form)
		if err == nil {
			_, err = io.CopyN(io.Discard, trial, zipTrial)
			trial.Close()
		}
		if err == nil || err == io.EOF {
			return openZipForm(f, "", form)
		}
		if errors.Is(err, zip.ErrAlgorithm) || errors.Is(err, context.Canceled) {
			return nil, err
		}
	}
	return nil, errBadPassword
}

// openZipForm: AES esetén a jelszóval, a régi titkosításnál a jelszó egyik kódolt alakjával.
func openZipForm(f *zip.File, password string, form []byte) (io.ReadCloser, error) {
	raw, err := f.OpenRaw()
	if err != nil {
		return nil, err
	}
	method, checked := f.Method, true
	var plain io.Reader
	if method == zipAES {
		if plain, method, checked, err = openAES(f, raw, password); err != nil {
			return nil, err
		}
	} else if plain, err = openZipCrypto(f, raw, form); err != nil {
		return nil, err
	}
	var content io.ReadCloser
	switch method {
	case zip.Store:
		content = io.NopCloser(plain)
	case zip.Deflate:
		content = flate.NewReader(plain)
	case 12:
		content = io.NopCloser(bzip2.NewReader(plain))
	case 93:
		content = zstd.ZipDecompressor()(plain)
	default:
		return nil, zip.ErrAlgorithm
	}
	return &checkedZip{content: content, plain: plain, file: f, sum: crc32.NewIEEE(), checked: checked}, nil
}

// checkedZip: a végén a méret, az ellenőrző összeg, és az AES aláírása is stimmeljen.
type checkedZip struct {
	content io.ReadCloser
	plain   io.Reader
	file    *zip.File
	sum     hash.Hash32
	size    uint64
	checked bool
}

func (c *checkedZip) Read(data []byte) (int, error) {
	count, err := c.content.Read(data)
	c.sum.Write(data[:count])
	c.size += uint64(count)
	if err != io.EOF {
		return count, err
	}
	if c.size != c.file.UncompressedSize64 || (c.checked && c.sum.Sum32() != c.file.CRC32) {
		return count, zip.ErrChecksum
	}
	if _, err := io.Copy(io.Discard, c.plain); err != nil { // az aláírás a tömörített adat vége után jön
		return count, err
	}
	return count, io.EOF
}

func (c *checkedZip) Close() error { return c.content.Close() }

// zipCrypto: a PKZIP 2 folyamtitkosítása.
type zipCrypto struct {
	source io.Reader
	keys   [3]uint32
}

func newZipCrypto(password []byte) *zipCrypto {
	c := &zipCrypto{keys: [3]uint32{0x12345678, 0x23456789, 0x34567890}}
	for _, char := range password {
		c.update(char)
	}
	return c
}

func (c *zipCrypto) update(plain byte) {
	step := func(sum uint32, char byte) uint32 { return crc32.IEEETable[byte(sum)^char] ^ sum>>8 }
	c.keys[0] = step(c.keys[0], plain)
	c.keys[1] = (c.keys[1]+c.keys[0]&0xff)*134775813 + 1
	c.keys[2] = step(c.keys[2], byte(c.keys[1]>>24))
}

func (c *zipCrypto) decrypt(data []byte) {
	for i, char := range data {
		mix := c.keys[2] | 2
		data[i] = char ^ byte(uint16(mix)*uint16(mix^1)>>8)
		c.update(data[i])
	}
}

func (c *zipCrypto) Read(data []byte) (int, error) {
	count, err := c.source.Read(data)
	c.decrypt(data[:count])
	return count, err
}

func openZipCrypto(f *zip.File, raw io.Reader, password []byte) (io.Reader, error) {
	head := make([]byte, 12)
	if _, err := io.ReadFull(raw, head); err != nil {
		return nil, err
	}
	c := newZipCrypto(password)
	c.decrypt(head)
	// Az utolsó bájt ellenőrzés: az összeg, vagy ha az még nem volt meg, az idő felső bájtja.
	if head[11] != byte(f.CRC32>>24) && (f.Flags&zipDescribed == 0 || head[11] != byte(f.ModifiedTime>>8)) {
		return nil, errBadPassword
	}
	c.source = raw
	return c, nil
}

type aesKeys struct {
	stream cipher.Stream
	mac    hash.Hash
	verify []byte
}

func deriveAES(password, salt []byte) (aesKeys, error) {
	size := len(salt) * 2
	key, err := pbkdf2.Key(sha1.New, string(password), salt, 1000, 2*size+2)
	if err != nil {
		return aesKeys{}, err
	}
	block, err := aes.NewCipher(key[:size])
	if err != nil {
		return aesKeys{}, err
	}
	return aesKeys{&littleCounter{block: block, used: aes.BlockSize}, hmac.New(sha1.New, key[size:2*size]), key[2*size:]}, nil
}

// littleCounter: a WinZip számlálója 1-ről indul, és a kisebb helyi értékű bájt van elöl; a Go-é fordítva.
type littleCounter struct {
	block   cipher.Block
	counter uint64
	mask    [aes.BlockSize]byte
	used    int
}

func (c *littleCounter) XORKeyStream(target, source []byte) {
	for i, char := range source {
		if c.used == aes.BlockSize {
			c.counter++
			var number [aes.BlockSize]byte
			binary.LittleEndian.PutUint64(number[:], c.counter)
			c.block.Encrypt(c.mask[:], number[:])
			c.used = 0
		}
		target[i] = char ^ c.mask[c.used]
		c.used++
	}
}

// aesExtra: a titkosítás adatai a tétel fejlécében.
func aesExtra(extra []byte) (kind uint16, salt int, method uint16, found bool) {
	for len(extra) >= 4 {
		id, size := binary.LittleEndian.Uint16(extra), int(binary.LittleEndian.Uint16(extra[2:]))
		if 4+size > len(extra) {
			break
		}
		if data := extra[4 : 4+size]; id == zipAESExtra && size >= 7 && data[4] >= 1 && data[4] <= 3 {
			return binary.LittleEndian.Uint16(data), 4 + 4*int(data[4]), binary.LittleEndian.Uint16(data[5:]), true
		}
		extra = extra[4+size:]
	}
	return 0, 0, 0, false
}

func openAES(f *zip.File, raw io.Reader, password string) (plain io.Reader, method uint16, checked bool, err error) {
	kind, saltSize, method, found := aesExtra(f.Extra)
	size := int64(f.CompressedSize64) - int64(saltSize) - 2 - aesMACSize
	if !found || size < 0 {
		return nil, 0, false, zip.ErrFormat
	}
	head := make([]byte, saltSize+2)
	if _, err := io.ReadFull(raw, head); err != nil {
		return nil, 0, false, err
	}
	for _, form := range passwordForms(password) {
		keys, err := deriveAES(form, head[:saltSize])
		if err != nil {
			return nil, 0, false, err
		}
		if bytes.Equal(keys.verify, head[saltSize:]) {
			return &aesReader{keys: keys, body: io.LimitReader(raw, size), raw: raw, left: size}, method, kind == 1, nil
		}
	}
	return nil, 0, false, errBadPassword
}

type aesReader struct {
	keys aesKeys
	body io.Reader
	raw  io.Reader
	left int64
	done bool
}

func (r *aesReader) Read(data []byte) (int, error) {
	if r.done {
		return 0, io.EOF
	}
	count, err := r.body.Read(data)
	r.left -= int64(count)
	r.keys.mac.Write(data[:count])
	r.keys.stream.XORKeyStream(data[:count], data[:count])
	if err != io.EOF {
		return count, err
	}
	sum := make([]byte, aesMACSize)
	if _, err := io.ReadFull(r.raw, sum); err != nil || r.left != 0 {
		return count, io.ErrUnexpectedEOF
	}
	if !hmac.Equal(sum, r.keys.mac.Sum(nil)[:aesMACSize]) {
		return count, zip.ErrChecksum
	}
	r.done = true
	return count, io.EOF
}

// ------------------------------------------------------------------ zip: írás

// addLocked: új tétel AES-256-tal (AE-2: ellenőrző összeg helyett aláírás védi a tartalmat).
func (w *zipWriter) addLocked(header *zip.FileHeader, content io.Reader) error {
	method := header.Method
	header.Method = zipAES
	header.Flags |= zipLocked | zipDescribed
	if !ascii(header.Name) {
		header.Flags |= zipUTF8
	}
	header.ReaderVersion = 51
	header.ModifiedDate, header.ModifiedTime = dosTime(header.Modified)
	header.Extra = append(unixTime(header.Modified), 0x01, 0x99, 7, 0, 2, 0, 'A', 'E', 3, byte(method), byte(method>>8))
	target, err := w.out.CreateRaw(header)
	if err != nil {
		return err
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return err
	}
	keys, err := deriveAES([]byte(w.password), salt)
	if err != nil {
		return err
	}
	sealed := &aesWriter{keys: keys, target: target}
	if err := sealed.raw(append(salt, keys.verify...)); err != nil {
		return err
	}
	var size int64
	if method == zip.Deflate {
		packer, _ := flate.NewWriter(sealed, flate.DefaultCompression)
		if size, err = io.Copy(packer, content); err == nil {
			err = packer.Close()
		}
	} else {
		size, err = io.Copy(sealed, content)
	}
	if err == nil {
		err = sealed.raw(keys.mac.Sum(nil)[:aesMACSize])
	}
	if err != nil {
		return err
	}
	// A méretek a tartalom után, a leíróba és a végén a tartalomjegyzékbe kerülnek.
	header.UncompressedSize64, header.CompressedSize64 = uint64(size), uint64(sealed.size)
	header.UncompressedSize = uint32(min(header.UncompressedSize64, 1<<32-1))
	header.CompressedSize = uint32(min(header.CompressedSize64, 1<<32-1))
	return nil
}

type aesWriter struct {
	keys   aesKeys
	target io.Writer
	size   int64
	buffer []byte
}

func (w *aesWriter) raw(data []byte) error {
	w.size += int64(len(data))
	_, err := w.target.Write(data)
	return err
}

func (w *aesWriter) Write(data []byte) (int, error) {
	if cap(w.buffer) < len(data) {
		w.buffer = make([]byte, len(data))
	}
	out := w.buffer[:len(data)]
	w.keys.stream.XORKeyStream(out, data)
	w.keys.mac.Write(out)
	return len(data), w.raw(out)
}
