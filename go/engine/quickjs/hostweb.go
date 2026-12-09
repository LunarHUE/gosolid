package quickjs

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"strconv"
)

const maxRandomBytes = 65536

// hostRandom serves crypto.getRandomValues and crypto.randomUUID from Go's
// crypto/rand. It needs no render state, so bundles may call it at module
// scope as well as during renders.
func (r *Runtime) hostRandom(arg string) (string, error) {
	if arg == "uuid" {
		var b [16]byte
		if _, err := rand.Read(b[:]); err != nil {
			return "", fmt.Errorf("crypto/rand: %w", err)
		}
		// RFC 4122 version 4, variant 10xx.
		b[6] = (b[6] & 0x0f) | 0x40
		b[8] = (b[8] & 0x3f) | 0x80
		return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
			b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
	}
	n, err := strconv.Atoi(arg)
	if err != nil || n < 1 || n > maxRandomBytes {
		return "", fmt.Errorf("crypto.getRandomValues: byte length must be between 1 and %d", maxRandomBytes)
	}
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("crypto/rand: %w", err)
	}
	return base64.StdEncoding.EncodeToString(buf), nil
}
