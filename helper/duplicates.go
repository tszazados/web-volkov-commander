package main

// Azonos tartalmú fájlok keresése: előbb a méret, aztán az eleje, végül az egész tartalom ellenőrző összege.

import (
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"sort"
)

const headSize = 64 << 10 // ha már az eleje különbözik, nem olvassuk végig

type duplicate struct {
	fs filesystem
	place
}

// duplicatesAction: {"list": [...]} üzenetenként egy csoport, minden tételben a csoport sorszámával (group).
// Az üres fájlok, a linkek és ugyanannak a fájlnak a további nevei (kemény link) nem számítanak.
func duplicatesAction(q request) error {
	w, err := newWalker(q, true)
	if err != nil {
		return err
	}
	w.options.Archives = false
	bySize := map[int64][]duplicate{}
	finished, err := w.run(func(fs filesystem, at place) error {
		if at.info.Mode().IsRegular() && at.info.Size() > 0 && w.options.matches(at.info) {
			bySize[at.info.Size()] = append(bySize[at.info.Size()], duplicate{fs, at})
		}
		return w.alive()
	})
	if err != nil || !finished {
		return err
	}
	sizes := []int64{}
	total := int64(0)
	for size, files := range bySize {
		if len(files) > 1 {
			sizes = append(sizes, size)
			total += size * int64(len(files))
		}
	}
	sort.Slice(sizes, func(i, j int) bool { return sizes[i] > sizes[j] })

	s := sameFinder{w: w, total: total}
	groups, found := 0, 0
	for _, size := range sizes {
		sets, err := s.split(bySize[size], size)
		if err != nil {
			return nil // a böngésző már nem figyel
		}
		for _, set := range sets {
			groups++
			list := make([]map[string]any, len(set))
			for i, file := range set {
				list[i] = describe(file.fs, file.path, file.info)
				list[i]["group"] = groups
			}
			if w.stream.send(map[string]any{"list": list}) != nil {
				return nil
			}
			found += len(set)
		}
		if found >= bulkLimit {
			w.finish(map[string]any{"limit": true, "denied": s.denied})
			return nil
		}
	}
	w.finish(map[string]any{"denied": s.denied})
	return nil
}

type sameFinder struct {
	w      *walker
	total  int64
	read   int64
	denied int
	buffer []byte
}

type digest [sha256.Size]byte

// split: az egyforma méretűek közül az azonos tartalmúak csoportjai.
func (s *sameFinder) split(files []duplicate, size int64) ([][]duplicate, error) {
	before := s.read
	defer func() { s.read = before + size*int64(len(files)) }()
	// Archívumban sorban, egyszer olvasunk mindent; különben az eleje után sok fájl már kiesik.
	_, packed := files[0].fs.(*archiveFiles)
	if packed {
		sort.SliceStable(files, func(i, j int) bool { return orderOf(files[i].info) < orderOf(files[j].info) })
	}
	sets := [][]duplicate{files}
	if size > headSize && !packed {
		var err error
		if sets, err = s.refine(files, headSize); err != nil {
			return nil, err
		}
	}
	result := [][]duplicate{}
	for _, set := range sets {
		same, err := s.refine(set, size)
		if err != nil {
			return nil, err
		}
		for _, set := range same {
			if set = distinct(set); len(set) > 1 {
				result = append(result, set)
			}
		}
	}
	return result, nil
}

// refine: csoportok az első limit bájt szerint, a megtalálás sorrendjében; az egyedüliek kiesnek.
func (s *sameFinder) refine(files []duplicate, limit int64) ([][]duplicate, error) {
	places := map[digest]int{}
	sets := [][]duplicate{}
	for _, file := range files {
		sum, err := s.sum(file, limit)
		if errors.Is(err, errAborted) {
			return nil, err
		}
		if err != nil { // közben eltűnt, megváltozott, vagy nem olvasható
			s.denied++
			continue
		}
		at, known := places[sum]
		if !known {
			at = len(sets)
			places[sum] = at
			sets = append(sets, nil)
		}
		sets[at] = append(sets[at], file)
	}
	result := sets[:0]
	for _, set := range sets {
		if len(set) > 1 {
			result = append(result, set)
		}
	}
	return result, nil
}

func (s *sameFinder) sum(file duplicate, limit int64) (digest, error) {
	handle, err := file.fs.OpenFile(file.path, os.O_RDONLY, 0)
	if err != nil {
		return digest{}, err
	}
	defer handle.Close()
	if s.buffer == nil {
		s.buffer = make([]byte, readLimit)
	}
	hash := sha256.New()
	for offset := int64(0); offset < limit; {
		if err := s.w.tell(map[string]any{"scan": file.fs.client(file.path), "bytes": s.read, "size": s.total}); err != nil {
			return digest{}, err
		}
		part := s.buffer[:min(int64(len(s.buffer)), limit-offset)]
		count, err := handle.ReadAt(part, offset)
		hash.Write(part[:count])
		offset += int64(count)
		if limit == file.info.Size() {
			s.read += int64(count)
		}
		if err != nil && err != io.EOF {
			return digest{}, err
		}
		if count < len(part) {
			return digest{}, io.ErrUnexpectedEOF
		}
	}
	return digest(hash.Sum(nil)), nil
}

// distinct: ugyanannak a fájlnak több neve (kemény link) közül csak az első; azokat törölve nem lenne több hely.
func distinct(files []duplicate) []duplicate {
	result := files[:0]
	for _, file := range files {
		known := false
		for _, other := range result {
			known = known || os.SameFile(other.info, file.info)
		}
		if !known {
			result = append(result, file)
		}
	}
	return result
}
