package main

// ISO 9660 lemezkép olvasása, a hosszú neveket adó Rock Ridge és Joliet kiterjesztéssel.

import (
	"encoding/binary"
	"io"
	"os"
	"strings"
	"time"
	"unicode/utf16"
)

const (
	sectorSize   = 2048
	discDirLimit = 64 << 20
	discDepth    = 64
	discEntries  = 2_000_000
)

type extent struct{ start, size int64 }

type discReader struct {
	file    io.Closer
	source  io.ReaderAt
	size    int64
	list    []archiveEntry
	places  [][]extent
	block   int64
	rock    bool
	skip    int
	joliet  bool
	visited map[int64]bool
}

func newDiscReader(file io.Closer, source io.ReaderAt, size int64) (archiveReader, error) {
	d := &discReader{file: file, source: source, size: size, visited: map[int64]bool{}}
	var primary, wide []byte
	universal, ended := false, false
	for number := int64(16); number < 64; number++ {
		sector, err := d.read(number*sectorSize, sectorSize)
		if err != nil {
			break
		}
		switch id := string(sector[1:6]); {
		case id == "NSR02" || id == "NSR03":
			universal = true
		case id != "CD001" || ended:
		case sector[0] == 1 && primary == nil:
			primary = sector
		case sector[0] == 2 && wide == nil && sector[88] == '%' && strings.ContainsRune("@CE", rune(sector[90])):
			wide = sector
		case sector[0] == 255:
			ended = true
		}
	}
	if primary == nil {
		if universal {
			return nil, errUniversal
		}
		return nil, fail("Not a disc image, or it is damaged")
	}

	d.block = int64(binary.LittleEndian.Uint16(primary[128:]))
	if d.block == 0 {
		d.block = sectorSize
	}
	root := primary[156:190]
	if first, err := d.read(d.extentOf(root).start, sectorSize); err == nil && len(first) > 34 && first[0] > 34 {
		d.findRockRidge(first[:first[0]])
	}
	if !d.rock && wide != nil {
		d.joliet = true
		root = wide[156:190]
	}
	if err := d.walk(d.extentOf(root), "", 0); err != nil {
		return nil, err
	}
	if universal && !d.rock && !d.joliet && len(d.list) <= 2 { // a Windows telepítői: itt csak egy "olvass el" van
		return nil, errUniversal
	}
	return d, nil
}

var errUniversal = fail("This disc image uses the UDF format, which isn't supported yet")

func (d *discReader) read(offset, length int64) ([]byte, error) {
	if offset < 0 || length < 0 || offset+length > d.size {
		return nil, io.ErrUnexpectedEOF
	}
	data := make([]byte, length)
	_, err := io.ReadFull(io.NewSectionReader(d.source, offset, length), data)
	return data, err
}

func (d *discReader) extentOf(record []byte) extent {
	start := int64(binary.LittleEndian.Uint32(record[2:])) + int64(record[1])
	return extent{start * d.block, int64(binary.LittleEndian.Uint32(record[10:]))}
}

// systemUse: a bejegyzés vége, a név után; itt vannak a Rock Ridge adatai.
func systemUse(record []byte) []byte {
	start := 33 + int(record[32])
	if record[32]%2 == 0 {
		start++
	}
	if start >= len(record) {
		return nil
	}
	return record[start:]
}

func (d *discReader) findRockRidge(record []byte) {
	area := systemUse(record)
	if len(area) >= 7 && string(area[:2]) == "SP" && area[4] == 0xbe && area[5] == 0xef {
		d.rock, d.skip = true, int(area[6])
	}
}

type rockRidge struct {
	name, link string
	mode       uint32
	stamp      time.Time
	child      int64
	moved      bool // a mélyre ásott mappák gyűjtőhelyéről: máshol, a helyén is szerepel
}

func (d *discReader) rockRidge(record []byte) rockRidge {
	result := rockRidge{}
	area := systemUse(record)
	if d.skip < len(area) {
		area = area[d.skip:]
	} else {
		area = nil
	}
	separate := false // a link következő része elé kell-e /
	for round := 0; len(area) > 0 && round < 32; round++ {
		var more []byte
		for len(area) >= 4 && int(area[2]) >= 4 && int(area[2]) <= len(area) {
			field := area[:area[2]]
			area = area[area[2]:]
			switch string(field[:2]) {
			case "CE":
				if len(field) >= 28 {
					start := int64(binary.LittleEndian.Uint32(field[4:]))*d.block + int64(binary.LittleEndian.Uint32(field[12:]))
					if length := int64(binary.LittleEndian.Uint32(field[20:])); length <= 1<<16 {
						more, _ = d.read(start, length)
					}
				}
			case "NM":
				if len(field) > 5 && field[4]&6 == 0 {
					result.name += string(field[5:])
				}
			case "PX":
				if len(field) >= 8 {
					result.mode = binary.LittleEndian.Uint32(field[4:])
				}
			case "TF":
				if len(field) >= 5 && field[4]&2 != 0 && field[4]&0x80 == 0 {
					at := 5
					if field[4]&1 != 0 {
						at += 7
					}
					if len(field) >= at+7 {
						result.stamp = discTime(field[at:])
					}
				}
			case "SL":
				for part := field[min(5, len(field)):]; len(part) >= 2 && len(part) >= 2+int(part[1]); part = part[2+int(part[1]):] {
					if separate && !strings.HasSuffix(result.link, "/") {
						result.link += "/"
					}
					switch {
					case part[0]&8 != 0:
						result.link = "/"
					case part[0]&4 != 0:
						result.link += ".."
					case part[0]&2 != 0:
						result.link += "."
					default:
						result.link += string(part[2 : 2+int(part[1])])
					}
					separate = part[0]&1 == 0
				}
			case "CL":
				if len(field) >= 8 {
					result.child = int64(binary.LittleEndian.Uint32(field[4:])) * d.block
				}
			case "RE":
				result.moved = true
			}
		}
		area = more
	}
	return result
}

func discTime(field []byte) time.Time {
	zone := time.FixedZone("", int(int8(field[6]))*15*60)
	return time.Date(1900+int(field[0]), time.Month(field[1]), int(field[2]), int(field[3]), int(field[4]), int(field[5]), 0, zone)
}

func (d *discReader) recordName(record []byte) string {
	raw := record[33 : 33+int(record[32])]
	name := string(raw)
	if d.joliet {
		units := make([]uint16, len(raw)/2)
		for i := range units {
			units[i] = binary.BigEndian.Uint16(raw[2*i:])
		}
		name = string(utf16.Decode(units))
	}
	if at := strings.LastIndexByte(name, ';'); at > 0 {
		name = name[:at]
	}
	if !d.joliet {
		name = strings.TrimSuffix(name, ".")
	}
	return name
}

func (d *discReader) walk(dir extent, path string, depth int) error {
	if depth > discDepth || dir.size > discDirLimit || d.visited[dir.start] {
		return fail("The disc image is damaged")
	}
	d.visited[dir.start] = true
	data, err := d.read(dir.start, dir.size)
	if err != nil {
		return err
	}
	type folder struct {
		place extent
		path  string
	}
	folders := []folder{}
	joined := false // az előző bejegyzés folytatása (4 GB-nál nagyobb fájl)
	for at := 0; at < len(data); {
		length := int(data[at])
		if length == 0 { // a bejegyzések nem lépnek át szektorhatárt
			at = (at/sectorSize + 1) * sectorSize
			continue
		}
		if length < 34 || at+length > len(data) || 33+int(data[at+32]) > length {
			return fail("The disc image is damaged")
		}
		record := data[at : at+length]
		at += length
		if record[32] == 1 && record[33] <= 1 { // maga a mappa és a szülője
			continue
		}
		place := d.extentOf(record)
		if joined {
			last := len(d.places) - 1
			d.places[last] = append(d.places[last], place)
			d.list[last].Size += place.size
			joined = record[25]&0x80 != 0
			continue
		}
		entry := archiveEntry{Name: d.recordName(record), Dir: record[25]&2 != 0, Size: place.size, Time: discTime(record[18:])}
		if d.rock {
			extra := d.rockRidge(record)
			if extra.moved {
				continue
			}
			if extra.name != "" {
				entry.Name = extra.name
			}
			if !extra.stamp.IsZero() {
				entry.Time = extra.stamp
			}
			entry.Mode = os.FileMode(extra.mode & 0o777)
			if extra.child > 0 {
				first, err := d.read(extra.child, sectorSize)
				if err != nil {
					return err
				}
				entry.Dir, place = true, extent{extra.child, d.extentOf(first).size}
			} else if extra.link != "" {
				entry.Link, entry.Size, entry.Mode = extra.link, 0, 0o777|os.ModeSymlink
			}
		}
		if entry.Mode.Perm() == 0 {
			entry.Mode |= plainMode(entry.Dir)
		}
		entry.Name = cleanName(path + "/" + strings.ReplaceAll(entry.Name, "/", "_"))
		if entry.Dir {
			entry.Size = 0
			folders = append(folders, folder{place, entry.Name})
		} else {
			joined = record[25]&0x80 != 0
		}
		d.list = append(d.list, entry)
		d.places = append(d.places, []extent{place})
		if len(d.list) > discEntries {
			return fail("The disc image is damaged")
		}
	}
	for _, next := range folders {
		if err := d.walk(next.place, next.path, depth+1); err != nil {
			return err
		}
	}
	return nil
}

func (d *discReader) entries() ([]archiveEntry, error) { return d.list, nil }

func (d *discReader) open(index int) (io.ReadCloser, error) {
	parts := []io.Reader{}
	for _, place := range d.places[index] {
		if place.start+place.size > d.size {
			return nil, io.ErrUnexpectedEOF
		}
		parts = append(parts, io.NewSectionReader(d.source, place.start, place.size))
	}
	return io.NopCloser(io.MultiReader(parts...)), nil
}

func (d *discReader) Close() { d.file.Close() }
