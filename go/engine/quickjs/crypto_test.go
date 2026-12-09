//go:build cgo

package quickjs_test

import (
	"context"
	"crypto/sha1" //nolint:gosec // test vectors for crypto.subtle.digest.
	"crypto/sha256"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
)

// scriptBundle returns a bundle that runs top at module scope and, on each
// render, the async function body, writing JSON of what body returns.
func scriptBundle(top, body string) []byte {
	return []byte(top + `
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const text = (u8) => new TextDecoder().decode(u8);
// settle takes a promise, or a function to call that may throw.
const settle = (p) => (async () => (typeof p === "function" ? p() : p))().then((v) => ({ ok: v }), (e) => ({ err: e.message, name: e.name }));
globalThis.__render = () => {
  (async () => { ` + body + ` })().then(
    (res) => { __hostWrite(JSON.stringify(res)); __hostDone(); },
    (e) => __hostDone(e),
  );
};`)
}

func runJSON(t *testing.T, rt *quickjs.Runtime, v any) {
	t.Helper()
	got := render(t, rt, "/", noLoader)
	if err := json.Unmarshal([]byte(got), v); err != nil {
		t.Fatalf("unmarshal %q: %v", got, err)
	}
}

// countingCrypto fills every buffer with 0, 1, 2, ...
type countingCrypto struct{}

func (countingCrypto) Random(p []byte) error {
	for i := range p {
		p[i] = byte(i)
	}
	return nil
}

type failingCrypto struct{}

func (failingCrypto) Random([]byte) error { return errors.New("entropy unavailable") }

func TestCryptoDeterministicRandom(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{
		Crypto: countingCrypto{},
		Bundle: scriptBundle(`const bootUUID = crypto.randomUUID();`, `
			const buf = new Uint16Array(4);
			crypto.getRandomValues(buf.subarray(1, 3));
			return { bytes: Array.from(new Uint8Array(buf.buffer)), uuid: crypto.randomUUID(), bootUUID };
		`),
	})
	var res struct {
		Bytes    []int  `json:"bytes"`
		UUID     string `json:"uuid"`
		BootUUID string `json:"bootUUID"`
	}
	runJSON(t, rt, &res)
	if want := []int{0, 0, 0, 1, 2, 3, 0, 0}; !slices.Equal(res.Bytes, want) {
		t.Errorf("getRandomValues bytes = %v, want %v", res.Bytes, want)
	}
	const wantUUID = "00010203-0405-4607-8809-0a0b0c0d0e0f"
	if res.UUID != wantUUID || res.BootUUID != wantUUID {
		t.Errorf("randomUUID = %q (boot %q), want %q", res.UUID, res.BootUUID, wantUUID)
	}
}

func TestCryptoRandomError(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{
		Crypto: failingCrypto{},
		Bundle: scriptBundle(``, `
			const r = {};
			try { crypto.getRandomValues(new Uint8Array(4)); } catch (e) { r.values = e.message; }
			try { crypto.randomUUID(); } catch (e) { r.uuid = e.message; }
			return r;
		`),
	})
	var res struct{ Values, UUID string }
	runJSON(t, rt, &res)
	if !strings.Contains(res.Values, "entropy unavailable") || !strings.Contains(res.UUID, "entropy unavailable") {
		t.Errorf("errors = %+v, want the Crypto error", res)
	}
}

func hexSum(alg string, data []byte) string {
	switch alg {
	case "SHA-1":
		s := sha1.Sum(data) //nolint:gosec // test vector.
		return hex.EncodeToString(s[:])
	case "SHA-256":
		s := sha256.Sum256(data)
		return hex.EncodeToString(s[:])
	case "SHA-384":
		s := sha512.Sum384(data)
		return hex.EncodeToString(s[:])
	}
	s := sha512.Sum512(data)
	return hex.EncodeToString(s[:])
}

func TestSubtleDigest(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{Bundle: scriptBundle(``, `
		const abc = new TextEncoder().encode("abc");
		// "abc" at byte offset 2 of a larger buffer, seen through several views.
		const big = new Uint8Array(8);
		big.set(abc, 2);
		const d = async (alg, data) => {
			const buf = await crypto.subtle.digest(alg, data);
			return { hex: hex(buf), isBuffer: buf instanceof ArrayBuffer };
		};
		const pending = crypto.subtle.digest("MD5", abc);
		pending.catch(() => {});
		return {
			sha1: await d("SHA-1", abc),
			sha256: await d("sha-256", abc.buffer),
			sha384: await d({ name: "SHA-384" }, new DataView(big.buffer, 2, 3)),
			sha512: await d({ name: "Sha-512", length: 1 }, big.subarray(2, 5)),
			u16: await d("SHA-256", new Uint16Array(big.buffer, 2, 1)),
			empty: await d("SHA-256", new Uint8Array(0)),
			returnsPromise: pending instanceof Promise,
			md5: await settle(pending),
			noName: await settle(crypto.subtle.digest({}, abc)),
			nullAlg: await settle(crypto.subtle.digest(null, abc)),
			newline: await settle(crypto.subtle.digest("SHA-256\nx", abc)),
			stringData: await settle(crypto.subtle.digest("SHA-256", "abc")),
			noData: await settle(crypto.subtle.digest("SHA-256")),
		};
	`)})
	type sum struct {
		Hex      string `json:"hex"`
		IsBuffer bool   `json:"isBuffer"`
	}
	type failure struct{ Err, Name string }
	var res struct {
		SHA1, SHA256, SHA384, SHA512, U16, Empty          sum
		ReturnsPromise                                    bool
		MD5, NoName, NullAlg, Newline, StringData, NoData failure
	}
	runJSON(t, rt, &res)
	abc := []byte("abc")
	for _, c := range []struct {
		alg  string
		got  sum
		data []byte
	}{
		{"SHA-1", res.SHA1, abc},
		{"SHA-256", res.SHA256, abc},
		{"SHA-384", res.SHA384, abc},
		{"SHA-512", res.SHA512, abc},
		{"SHA-256", res.U16, []byte{'a', 'b'}},
		{"SHA-256", res.Empty, nil},
	} {
		if want := hexSum(c.alg, c.data); c.got.Hex != want || !c.got.IsBuffer {
			t.Errorf("%s(%q) = %+v, want %s as an ArrayBuffer", c.alg, c.data, c.got, want)
		}
	}
	if !res.ReturnsPromise {
		t.Error("digest with an unsupported algorithm didn't return a Promise")
	}
	if res.MD5.Name != "NotSupportedError" || res.Newline.Name != "NotSupportedError" {
		t.Errorf("unsupported algorithms: md5=%+v newline=%+v, want NotSupportedError", res.MD5, res.Newline)
	}
	for name, f := range map[string]failure{"noName": res.NoName, "nullAlg": res.NullAlg, "stringData": res.StringData, "noData": res.NoData} {
		if f.Name != "TypeError" {
			t.Errorf("%s = %+v, want a TypeError rejection", name, f)
		}
	}
}

// fipsCrypto refuses SHA-1, adds X-TEST and fails X-BROKEN.
type fipsCrypto struct {
	countingCrypto
	sawDeadline atomic.Bool
}

func (f *fipsCrypto) Digest(ctx context.Context, alg string, data []byte) ([]byte, error) {
	if _, ok := ctx.Deadline(); ok {
		f.sawDeadline.Store(true)
	}
	switch alg {
	case "SHA-1":
		return nil, fmt.Errorf("SHA-1 is disabled: %w", quickjs.ErrUnsupportedAlgorithm)
	case "X-TEST":
		return []byte{byte(len(data))}, nil
	case "X-BROKEN":
		return nil, errors.New("hsm offline")
	}
	return quickjs.StdDigest(alg, data)
}

func TestDigestCryptoOverride(t *testing.T) {
	fips := &fipsCrypto{}
	rt := newRuntime(t, quickjs.Config{
		Crypto: fips,
		Bundle: scriptBundle(``, `
			const abc = new TextEncoder().encode("abc");
			return {
				sha1: await settle(crypto.subtle.digest("sha-1", abc)),
				sha256: hex(await crypto.subtle.digest("SHA-256", abc)),
				custom: hex(await crypto.subtle.digest("X-TEST", abc)),
				broken: await settle(crypto.subtle.digest("X-BROKEN", abc)),
				random: Array.from(crypto.getRandomValues(new Uint8Array(3))),
			};
		`),
	})
	var res struct {
		SHA1, Broken   struct{ Err, Name string }
		SHA256, Custom string
		Random         []int
	}
	runJSON(t, rt, &res)
	if res.SHA1.Name != "NotSupportedError" || !strings.Contains(res.SHA1.Err, "SHA-1 is disabled") {
		t.Errorf("SHA-1 = %+v, want NotSupportedError from the DigestCrypto", res.SHA1)
	}
	if res.Broken.Name != "OperationError" || !strings.Contains(res.Broken.Err, "hsm offline") {
		t.Errorf("X-BROKEN = %+v, want OperationError", res.Broken)
	}
	if res.SHA256 != hexSum("SHA-256", []byte("abc")) || res.Custom != "03" {
		t.Errorf("sha256=%s custom=%s", res.SHA256, res.Custom)
	}
	if !slices.Equal(res.Random, []int{0, 1, 2}) {
		t.Errorf("random = %v, want the embedded Crypto's bytes", res.Random)
	}
	if !fips.sawDeadline.Load() {
		t.Error("Digest got a context without the render deadline")
	}
}
