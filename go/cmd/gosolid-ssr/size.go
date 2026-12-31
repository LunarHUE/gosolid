//go:build cgo

package main

import (
	"errors"
	"math"
	"strconv"
	"strings"
)

// byteSize is a flag.Value for a positive number of bytes, written plain
// or with a KiB, MiB or GiB suffix.
type byteSize uint64

var sizeUnits = []struct {
	suffix string
	bytes  uint64
}{{"GiB", 1 << 30}, {"MiB", 1 << 20}, {"KiB", 1 << 10}}

// String formats b in the largest unit that divides it.
func (b *byteSize) String() string {
	n := uint64(*b)
	for _, u := range sizeUnits {
		if n >= u.bytes && n%u.bytes == 0 {
			return strconv.FormatUint(n/u.bytes, 10) + u.suffix
		}
	}
	return strconv.FormatUint(n, 10)
}

// Set parses s. It rejects zero, which quickjs.Limits would read as the
// default.
func (b *byteSize) Set(s string) error {
	unit := uint64(1)
	for _, u := range sizeUnits {
		if num, ok := strings.CutSuffix(s, u.suffix); ok {
			s, unit = num, u.bytes
			break
		}
	}
	n, err := strconv.ParseUint(s, 10, 64)
	if err != nil || n == 0 || n > math.MaxUint64/unit {
		return errors.New("want a positive size such as 67108864 or 64MiB")
	}
	*b = byteSize(n * unit)
	return nil
}
