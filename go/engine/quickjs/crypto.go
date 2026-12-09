//go:build cgo

package quickjs

import (
	"context"
	"crypto/rand"
	"crypto/sha1" //nolint:gosec // crypto.subtle.digest must offer SHA-1; DigestCrypto can refuse it.
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Crypto supplies the randomness behind crypto.getRandomValues and
// crypto.randomUUID. Random must fill all of p or return an error, which
// JS sees as a thrown Error. It runs on the render goroutine, inside the
// call from JS, so it must not block for long.
//
// The default reads from Go's crypto/rand. A deterministic Crypto makes
// SSR snapshot tests stable; a FIPS build can plug in its own DRBG.
//
// If the value also implements [DigestCrypto], crypto.subtle.digest uses
// it too.
type Crypto interface {
	Random(p []byte) error
}

// DigestCrypto computes crypto.subtle.digest in place of the built-in
// SHA-1, SHA-256, SHA-384 and SHA-512 from Go's standard library. Set a
// [Crypto] that implements it as [Config.Crypto].
//
// alg is "SHA-1", "SHA-256", "SHA-384" or "SHA-512" whatever case the
// bundle used; any other name reaches Digest exactly as JS passed it.
// Return an error wrapping [ErrUnsupportedAlgorithm] to make the promise
// reject with a NotSupportedError DOMException; any other error rejects
// it with an OperationError. ctx is the render's context, or a context
// bounded by [Limits.RenderTimeout] when the bundle hashes at module
// scope. [StdDigest] is the built-in implementation, for wrappers that
// only want to refuse some algorithms:
//
//	func (fips) Digest(ctx context.Context, alg string, data []byte) ([]byte, error) {
//		if alg == "SHA-1" {
//			return nil, fmt.Errorf("SHA-1 is disabled: %w", quickjs.ErrUnsupportedAlgorithm)
//		}
//		return quickjs.StdDigest(alg, data)
//	}
type DigestCrypto interface {
	Digest(ctx context.Context, alg string, data []byte) ([]byte, error)
}

// ErrUnsupportedAlgorithm means crypto.subtle.digest was asked for an
// algorithm it doesn't compute. JS sees a NotSupportedError DOMException.
var ErrUnsupportedAlgorithm = errors.New("quickjs: unsupported digest algorithm")

// stdCrypto is the default Crypto.
type stdCrypto struct{}

func (stdCrypto) Random(p []byte) error {
	_, err := rand.Read(p)
	return err
}

// StdDigest hashes data with the named algorithm from Go's standard
// library: SHA-1, SHA-256, SHA-384 or SHA-512, in any case. Other names
// return an error wrapping [ErrUnsupportedAlgorithm].
func StdDigest(alg string, data []byte) ([]byte, error) {
	switch canonicalDigest(alg) {
	case "SHA-1":
		s := sha1.Sum(data) //nolint:gosec // see the import.
		return s[:], nil
	case "SHA-256":
		s := sha256.Sum256(data)
		return s[:], nil
	case "SHA-384":
		s := sha512.Sum384(data)
		return s[:], nil
	case "SHA-512":
		s := sha512.Sum512(data)
		return s[:], nil
	}
	return nil, fmt.Errorf("%w: %q", ErrUnsupportedAlgorithm, alg)
}

// canonicalDigest returns the WebCrypto spelling of a known digest name,
// matched without regard to case, and any other name unchanged.
func canonicalDigest(alg string) string {
	for _, name := range [...]string{"SHA-1", "SHA-256", "SHA-384", "SHA-512"} {
		if strings.EqualFold(alg, name) {
			return name
		}
	}
	return alg
}

const (
	maxRandomBytes = 65536
	// maxDigestBytes caps what crypto.subtle.digest hashes in one call.
	// prelude/crypto.js has the same constant.
	maxDigestBytes = 16 << 20
)

func (r *Runtime) random(p []byte) error {
	c := r.crypto
	if c == nil {
		c = stdCrypto{}
	}
	if err := c.Random(p); err != nil {
		return fmt.Errorf("quickjs: crypto random: %w", err)
	}
	return nil
}

// hostRandom serves crypto.getRandomValues and crypto.randomUUID from
// [Config.Crypto]. It needs no render state, so bundles may call it at
// module scope as well as during renders.
func (r *Runtime) hostRandom(arg string) (string, error) {
	if arg == "uuid" {
		var b [16]byte
		if err := r.random(b[:]); err != nil {
			return "", err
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
	if err := r.random(buf); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(buf), nil
}

// hostDigest serves crypto.subtle.digest. arg is "<algorithm>\n<base64
// data>". The reply starts with a status byte prelude/crypto.js reads:
// '+' then the base64 digest, 'N' then a NotSupportedError message, or
// 'E' then an OperationError message.
func (r *Runtime) hostDigest(ctx context.Context, arg string) (string, error) {
	alg, b64, ok := strings.Cut(arg, "\n")
	if !ok {
		return "", errors.New("crypto.subtle.digest: malformed host call")
	}
	if len(b64) > base64.StdEncoding.EncodedLen(maxDigestBytes) {
		return fmt.Sprintf("Ecrypto.subtle.digest: data is over %d bytes", maxDigestBytes), nil
	}
	data, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return "", fmt.Errorf("crypto.subtle.digest: %w", err)
	}
	alg = canonicalDigest(alg)
	if d, ok := r.crypto.(DigestCrypto); ok {
		return r.digestReply(d.Digest(ctx, alg, data)), nil
	}
	return r.digestReply(StdDigest(alg, data)), nil
}

// digestReply encodes a digest or its error for prelude/crypto.js.
func (r *Runtime) digestReply(sum []byte, err error) string {
	switch {
	case errors.Is(err, ErrUnsupportedAlgorithm):
		return "N" + err.Error()
	case err != nil:
		return "E" + err.Error()
	case len(sum) > r.limits.MaxHostCallBytes:
		return fmt.Sprintf("Ecrypto.subtle.digest: digest is over MaxHostCallBytes (%d)", r.limits.MaxHostCallBytes)
	}
	return "+" + base64.StdEncoding.EncodeToString(sum)
}
