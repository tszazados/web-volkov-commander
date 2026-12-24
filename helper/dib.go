package main

// A Windows vágólapjának képformátuma (DIB): fejléc, esetleg színmaszkok vagy paletta, aztán a sorok alulról.

import (
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"math/bits"
)

var errBitmap = errors.New("unsupported bitmap")

func decodeDIB(data []byte) (image.Image, error) {
	if len(data) < 40 {
		return nil, errBitmap
	}
	word := func(at int) int { return int(binary.LittleEndian.Uint32(data[at:])) }
	header := word(0)
	width, height := int(int32(word(4))), int(int32(word(8)))
	depth, packing := int(binary.LittleEndian.Uint16(data[14:])), word(16)
	colors := word(32)
	topDown := height < 0
	if topDown {
		height = -height
	}
	if header < 40 || header > len(data) || width < 1 || height < 1 || width > 1<<16 || height > 1<<16 {
		return nil, errBitmap
	}
	masks := [3]uint32{0xff0000, 0xff00, 0xff}
	start := header
	switch {
	case packing == 3 && (depth == 32 || depth == 16):
		at := 40
		if header == 40 {
			start += 12
		}
		if len(data) < at+12 {
			return nil, errBitmap
		}
		for i := range masks {
			masks[i] = binary.LittleEndian.Uint32(data[at+4*i:])
		}
	case packing == 0 && depth == 16:
		masks = [3]uint32{0x7c00, 0x3e0, 0x1f}
	case packing == 0 && (depth == 24 || depth == 32 || depth == 8 || depth == 4 || depth == 1):
	default:
		return nil, errBitmap
	}
	palette := []color.RGBA{}
	if depth <= 8 {
		if colors == 0 {
			colors = 1 << depth
		}
		if colors < 0 || colors > 256 || len(data) < start+4*colors {
			return nil, errBitmap
		}
		for i := 0; i < colors; i++ {
			at := start + 4*i
			palette = append(palette, color.RGBA{data[at+2], data[at+1], data[at], 255})
		}
	} else if colors < 0 || colors > 256 {
		colors = 0
	}
	start += 4 * colors
	stride := (width*depth + 31) / 32 * 4
	if len(data)-start < stride*height {
		return nil, errBitmap
	}
	channel := func(value, mask uint32) uint8 {
		if mask == 0 {
			return 0
		}
		shift := bits.TrailingZeros32(mask)
		return uint8(uint64(value&mask>>shift) * 255 / uint64(mask>>shift))
	}
	result := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		from := height - 1 - y
		if topDown {
			from = y
		}
		row := data[start+from*stride:]
		out := result.Pix[y*result.Stride:]
		for x := 0; x < width; x++ {
			var c color.RGBA
			switch depth {
			case 32:
				value := binary.LittleEndian.Uint32(row[4*x:])
				c = color.RGBA{channel(value, masks[0]), channel(value, masks[1]), channel(value, masks[2]), 255}
			case 24:
				c = color.RGBA{row[3*x+2], row[3*x+1], row[3*x], 255}
			case 16:
				value := uint32(binary.LittleEndian.Uint16(row[2*x:]))
				c = color.RGBA{channel(value, masks[0]), channel(value, masks[1]), channel(value, masks[2]), 255}
			default:
				number := int(row[x*depth/8]) >> (8 - depth - x*depth%8) & (1<<depth - 1)
				if number >= len(palette) {
					return nil, errBitmap
				}
				c = palette[number]
			}
			out[4*x], out[4*x+1], out[4*x+2], out[4*x+3] = c.R, c.G, c.B, 255
		}
	}
	return result, nil
}

// encodeDIB: 24 bites kép; az átlátszó részek fehérre kerülnek.
func encodeDIB(picture image.Image) []byte {
	area := picture.Bounds()
	width, height := area.Dx(), area.Dy()
	stride := (width*24 + 31) / 32 * 4
	data := make([]byte, 40+stride*height)
	put := binary.LittleEndian
	put.PutUint32(data, 40)
	put.PutUint32(data[4:], uint32(width))
	put.PutUint32(data[8:], uint32(height))
	put.PutUint16(data[12:], 1)
	put.PutUint16(data[14:], 24)
	put.PutUint32(data[20:], uint32(stride*height))
	for y := 0; y < height; y++ {
		row := data[40+(height-1-y)*stride:]
		for x := 0; x < width; x++ {
			r, g, b, a := picture.At(area.Min.X+x, area.Min.Y+y).RGBA() // az alfával már szorozva
			rest := 0xffff - a
			row[3*x], row[3*x+1], row[3*x+2] = byte((b+rest)>>8), byte((g+rest)>>8), byte((r+rest)>>8)
		}
	}
	return data
}
