package quickjs

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func runWebScript(t *testing.T, body string) string {
	t.Helper()
	bundle := `globalThis.__render = (req) => {
		Promise.resolve().then(async () => {
			const res = await (async () => { ` + body + ` })();
			__hostWrite(JSON.stringify(res));
		}).then(() => __hostDone(), (e) => __hostDone(e));
	};`
	var logs bytes.Buffer
	rt, err := New(Config{
		Bundle:   []byte(bundle),
		PoolSize: 1,
		Logger:   slog.New(slog.NewTextHandler(&logs, nil)),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = rt.Close() }()

	var out bytes.Buffer
	req := gosolid.RenderRequest{URL: "/", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}}}
	if err := rt.Render(context.Background(), req, nopLoader, &out); err != nil {
		t.Fatalf("Render: %v (logs: %s)", err, logs.String())
	}
	return out.String()
}

func TestWebGlobalsPreludeHygiene(t *testing.T) {
	got := runWebScript(t, `
		const rawNames = Object.getOwnPropertyNames(globalThis).filter(
			(k) => k.startsWith("__qjs")
		);
		return {
			hasPrelude: "__qjsPrelude" in globalThis,
			rawNames,
			atob: atob(btoa("hello world")),
			domErr: new DOMException("boom", "AbortError").name,
			perfNow: typeof performance.now() === "number" && performance.now() >= 0,
			perfOrigin: typeof performance.timeOrigin === "number" && performance.timeOrigin > 0,
			perfEntries: performance.getEntries().length,
			microtask: typeof queueMicrotask === "function",
			weakRef: typeof WeakRef === "function",
			finReg: typeof FinalizationRegistry === "function",
		};
	`)
	var res struct {
		HasPrelude  bool     `json:"hasPrelude"`
		RawNames    []string `json:"rawNames"`
		Atob        string   `json:"atob"`
		DomErr      string   `json:"domErr"`
		PerfNow     bool     `json:"perfNow"`
		PerfOrigin  bool     `json:"perfOrigin"`
		PerfEntries int      `json:"perfEntries"`
		Microtask   bool     `json:"microtask"`
		WeakRef     bool     `json:"weakRef"`
		FinReg      bool     `json:"finReg"`
	}
	if err := json.Unmarshal([]byte(got), &res); err != nil {
		t.Fatalf("unmarshal %q: %v", got, err)
	}
	if res.HasPrelude || len(res.RawNames) != 0 {
		t.Errorf("leaked prelude internals: hasPrelude=%v raw=%v", res.HasPrelude, res.RawNames)
	}
	if res.Atob != "hello world" || res.DomErr != "AbortError" || !res.PerfNow || !res.PerfOrigin || res.PerfEntries != 0 || !res.Microtask || !res.WeakRef || !res.FinReg {
		t.Errorf("unexpected native global check: %+v", res)
	}
}

func TestTextEncoderDecoder(t *testing.T) {
	got := runWebScript(t, `
		const enc = new TextEncoder();
		const dec = new TextDecoder("  UTF8 \t");
		const sample = "hello 🚀 café \uD800 end";
		const bytes = enc.encode(sample);
		const roundtrip = dec.decode(bytes);

		// encodeInto with tight buffer splits cleanly before a 4-byte emoji.
		const dest = new Uint8Array(7);
		const into = enc.encodeInto("hello🚀", dest);

		// Stream decoding splits a 4-byte UTF-8 sequence across chunks.
		const rocket = enc.encode("🚀");
		const sdec = new TextDecoder("utf-8");
		const part1 = sdec.decode(rocket.subarray(0, 2), { stream: true });
		const part2 = sdec.decode(rocket.subarray(2), { stream: false });

		// BOM handling.
		const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
		const stripBom = new TextDecoder().decode(bomBytes);
		const keepBom = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bomBytes);

		// Fatal vs replacement on invalid UTF-8.
		const bad = new Uint8Array([0x61, 0xff, 0x62]);
		const replaced = new TextDecoder().decode(bad);
		let fatalThrew = false;
		try { new TextDecoder("utf-8", { fatal: true }).decode(bad); } catch (e) { fatalThrew = e instanceof TypeError; }

		// Unsupported label throws RangeError.
		let badLabel = false;
		try { new TextDecoder("latin1"); } catch (e) { badLabel = e instanceof RangeError; }

		return {
			encoding: enc.encoding,
			decEncoding: dec.encoding,
			roundtripMatch: roundtrip === sample.toWellFormed(),
			into,
			streamed: part1 + part2,
			stripBom,
			keepBomCode: keepBom.charCodeAt(0),
			replaced,
			fatalThrew,
			badLabel,
		};
	`)
	var res struct {
		Encoding       string `json:"encoding"`
		DecEncoding    string `json:"decEncoding"`
		RoundtripMatch bool   `json:"roundtripMatch"`
		Into           struct {
			Read    int `json:"read"`
			Written int `json:"written"`
		} `json:"into"`
		Streamed    string `json:"streamed"`
		StripBom    string `json:"stripBom"`
		KeepBomCode int    `json:"keepBomCode"`
		Replaced    string `json:"replaced"`
		FatalThrew  bool   `json:"fatalThrew"`
		BadLabel    bool   `json:"badLabel"`
	}
	if err := json.Unmarshal([]byte(got), &res); err != nil {
		t.Fatalf("unmarshal %q: %v", got, err)
	}
	if res.Encoding != "utf-8" || res.DecEncoding != "utf-8" || !res.RoundtripMatch {
		t.Errorf("basic encode/decode failed: %+v", res)
	}
	if res.Into.Read != 5 || res.Into.Written != 5 {
		t.Errorf("encodeInto = %+v, want {5 5}", res.Into)
	}
	if res.Streamed != "🚀" || res.StripBom != "a" || res.KeepBomCode != 0xfeff || res.Replaced != "a\ufffdb" || !res.FatalThrew || !res.BadLabel {
		t.Errorf("decoder edge cases failed: %+v", res)
	}
}

func TestURLAndSearchParams(t *testing.T) {
	got := runWebScript(t, `
		const u = new URL("../items?b=2&a=1+2&a=3#top", "https://User:Pass@Example.COM:443/dir/sub/");
		const initial = {
			href: u.href,
			origin: u.origin,
			protocol: u.protocol,
			username: u.username,
			password: u.password,
			host: u.host,
			hostname: u.hostname,
			port: u.port,
			pathname: u.pathname,
			search: u.search,
			hash: u.hash,
			aAll: u.searchParams.getAll("a"),
			size: u.searchParams.size,
		};
		// Live searchParams <-> URL.search sync.
		u.searchParams.set("a", "x y");
		u.searchParams.sort();
		const afterParam = { search: u.search, href: u.href };
		u.search = "?k=9&k=10";
		const afterSearch = { kAll: u.searchParams.getAll("k"), has9: u.searchParams.has("k", "9") };
		u.searchParams.delete("k", "9");
		const afterDel = { kAll: u.searchParams.getAll("k"), search: u.search };

		// IPv6, IPv4, punycode, non-special scheme, canParse/parse.
		const ipv6 = new URL("http://[2001:0db8:0000:0000:0000:0000:0000:0001]:8080/a").href;
		const ipv4 = new URL("http://0x7f.1/").href;
		const idn = new URL("https://bücher.example/path").hostname;
		const mailto = new URL("mailto:test@example.com?subject=hi");
		const canOk = URL.canParse("/rel", "https://example.com");
		const canBad = URL.canParse("not a url");
		const parsedNull = URL.parse("not a url");

		// URLSearchParams constructors.
		const spRec = new URLSearchParams({ z: "1", a: "2" });
		spRec.sort();
		const spSeq = new URLSearchParams([["x", "1"], ["x", "2"]]);

		return {
			initial,
			afterParam,
			afterSearch,
			afterDel,
			ipv6,
			ipv4,
			idn,
			mailtoOrigin: mailto.origin,
			mailtoPath: mailto.pathname,
			canOk,
			canBad,
			parsedNull,
			spRec: spRec.toString(),
			spSeq: spSeq.toString(),
		};
	`)
	var res struct {
		Initial struct {
			Href     string   `json:"href"`
			Origin   string   `json:"origin"`
			Protocol string   `json:"protocol"`
			Username string   `json:"username"`
			Password string   `json:"password"`
			Host     string   `json:"host"`
			Hostname string   `json:"hostname"`
			Port     string   `json:"port"`
			Pathname string   `json:"pathname"`
			Search   string   `json:"search"`
			Hash     string   `json:"hash"`
			AAll     []string `json:"aAll"`
			Size     int      `json:"size"`
		} `json:"initial"`
		AfterParam struct {
			Search string `json:"search"`
			Href   string `json:"href"`
		} `json:"afterParam"`
		AfterSearch struct {
			KAll []string `json:"kAll"`
			Has9 bool     `json:"has9"`
		} `json:"afterSearch"`
		AfterDel struct {
			KAll   []string `json:"kAll"`
			Search string   `json:"search"`
		} `json:"afterDel"`
		IPv6         string `json:"ipv6"`
		IPv4         string `json:"ipv4"`
		IDN          string `json:"idn"`
		MailtoOrigin string `json:"mailtoOrigin"`
		MailtoPath   string `json:"mailtoPath"`
		CanOk        bool   `json:"canOk"`
		CanBad       bool   `json:"canBad"`
		ParsedNull   any    `json:"parsedNull"`
		SpRec        string `json:"spRec"`
		SpSeq        string `json:"spSeq"`
	}
	if err := json.Unmarshal([]byte(got), &res); err != nil {
		t.Fatalf("unmarshal %q: %v", got, err)
	}
	if res.Initial.Href != "https://User:Pass@example.com/dir/items?b=2&a=1+2&a=3#top" {
		t.Errorf("href = %q", res.Initial.Href)
	}
	if res.Initial.Origin != "https://example.com" || res.Initial.Port != "" || res.Initial.Size != 3 {
		t.Errorf("initial = %+v", res.Initial)
	}
	if res.AfterParam.Search != "?a=x+y&b=2" || !res.AfterSearch.Has9 || res.AfterDel.Search != "?k=10" {
		t.Errorf("search sync failed: param=%+v search=%+v del=%+v", res.AfterParam, res.AfterSearch, res.AfterDel)
	}
	if res.IPv6 != "http://[2001:db8::1]:8080/a" || res.IPv4 != "http://127.0.0.1/" || res.IDN != "xn--bcher-kva.example" {
		t.Errorf("hosts failed: ipv6=%q ipv4=%q idn=%q", res.IPv6, res.IPv4, res.IDN)
	}
	if res.MailtoOrigin != "null" || res.MailtoPath != "test@example.com" || !res.CanOk || res.CanBad || res.ParsedNull != nil {
		t.Errorf("misc URL failed: %+v", res)
	}
	if res.SpRec != "a=2&z=1" || res.SpSeq != "x=1&x=2" {
		t.Errorf("URLSearchParams ctors failed: rec=%q seq=%q", res.SpRec, res.SpSeq)
	}
}

func TestCryptoRandomAndSubtleStubs(t *testing.T) {
	got := runWebScript(t, `
		const u1 = crypto.randomUUID();
		const u2 = crypto.randomUUID();
		const buf = new Uint8Array(32);
		const view = buf.subarray(4, 20);
		const ret = crypto.getRandomValues(view);
		const untouched = buf.slice(0, 4).every((b) => b === 0) && buf.slice(20).every((b) => b === 0);
		const nonZero = view.some((b) => b !== 0);
		const emptyOk = crypto.getRandomValues(new Uint8Array(0)).length === 0;

		let floatRejected = false;
		try { crypto.getRandomValues(new Float32Array(4)); } catch (e) { floatRejected = e instanceof TypeError; }

		let quotaName = "";
		try { crypto.getRandomValues(new Uint8Array(65537)); } catch (e) { quotaName = e.name; }

		let subtleErr = "";
		try { await crypto.subtle.sign("HMAC", null, new Uint8Array(4)); } catch (e) { subtleErr = e.name; }

		return { u1, u2, sameRef: ret === view, untouched, nonZero, emptyOk, floatRejected, quotaName, subtleErr };
	`)
	var res struct {
		U1            string `json:"u1"`
		U2            string `json:"u2"`
		SameRef       bool   `json:"sameRef"`
		Untouched     bool   `json:"untouched"`
		NonZero       bool   `json:"nonZero"`
		EmptyOk       bool   `json:"emptyOk"`
		FloatRejected bool   `json:"floatRejected"`
		QuotaName     string `json:"quotaName"`
		SubtleErr     string `json:"subtleErr"`
	}
	if err := json.Unmarshal([]byte(got), &res); err != nil {
		t.Fatalf("unmarshal %q: %v", got, err)
	}
	uuidValid := func(s string) bool {
		return len(s) == 36 && s[8] == '-' && s[13] == '-' && s[14] == '4' && s[18] == '-' && strings.ContainsRune("89ab", rune(s[19])) && s[23] == '-'
	}
	if !uuidValid(res.U1) || !uuidValid(res.U2) || res.U1 == res.U2 {
		t.Errorf("invalid UUIDs: %q, %q", res.U1, res.U2)
	}
	if !res.SameRef || !res.Untouched || !res.NonZero || !res.EmptyOk || !res.FloatRejected || res.QuotaName != "QuotaExceededError" || res.SubtleErr != "NotSupportedError" {
		t.Errorf("crypto checks failed: %+v", res)
	}
}

func TestHostRandomGoValidation(t *testing.T) {
	r := &Runtime{}
	for _, bad := range []string{"", "0", "-5", "65537", "999999", "not-a-number"} {
		if _, err := r.hostRandom(bad); err == nil {
			t.Errorf("hostRandom(%q) succeeded, want error", bad)
		}
	}
	if out, err := r.hostRandom("65536"); err != nil || out == "" {
		t.Errorf("hostRandom(65536) = (%d bytes, %v), want success", len(out), err)
	}
}

func TestEventsAbortStructuredCloneAndIntervals(t *testing.T) {
	got := runWebScript(t, `
		// EventTarget + CustomEvent + AbortSignal.
		const target = new EventTarget();
		const log = [];
		const ac = new AbortController();
		target.addEventListener("ping", (e) => { log.push("a:" + e.detail); }, { signal: ac.signal });
		target.addEventListener("ping", { handleEvent(e) { log.push("once:" + e.detail); } }, { once: true });
		target.dispatchEvent(new CustomEvent("ping", { detail: 1 }));
		ac.abort("done");
		target.dispatchEvent(new CustomEvent("ping", { detail: 2 }));

		// AbortSignal.any + AbortSignal.timeout.
		const ac1 = new AbortController();
		const ac2 = new AbortController();
		const anySig = AbortSignal.any([ac1.signal, ac2.signal]);
		let anyFired = false;
		anySig.onabort = () => { anyFired = true; };
		ac2.abort("from2");
		const timed = AbortSignal.timeout(10);
		await new Promise((r) => timed.addEventListener("abort", r, { once: true }));

		// structuredClone with cycles, Map/Set, TypedArray, transfer, DataCloneError.
		const obj = { a: 1, d: new Date(1700000000000), re: /abc/gi, m: new Map([["k", new Set([1, 2])]]) };
		obj.self = obj;
		const ab = new ArrayBuffer(4);
		new Uint8Array(ab).set([10, 20, 30, 40]);
		obj.view = new Uint8Array(ab);
		const cloned = structuredClone(obj, { transfer: [ab] });
		let cloneFnErr = "";
		try { structuredClone(() => {}); } catch (e) { cloneFnErr = e.name; }

		// setInterval + clearInterval inside callback.
		let ticks = 0;
		await new Promise((resolve) => {
			const id = setInterval(() => {
				ticks++;
				if (ticks === 3) {
					clearInterval(id);
					setTimeout(resolve, 25);
				}
			}, 5);
		});

		// Console extras + reportError shouldn't throw.
		console.group("g");
		console.dir({ a: 1 });
		console.table([1, 2]);
		console.trace("t");
		console.assert(false, "msg");
		console.time("x");
		console.timeEnd("x");
		console.count("c");
		console.groupEnd();
		reportError(new Error("reported"));

		return {
			log,
			anyAborted: anySig.aborted,
			anyReason: anySig.reason,
			anyFired,
			timedName: timed.reason.name,
			cycleOk: cloned.self === cloned && cloned !== obj,
			dateOk: cloned.d instanceof Date && cloned.d.getTime() === 1700000000000,
			reOk: cloned.re instanceof RegExp && cloned.re.source === "abc" && cloned.re.flags === "gi",
			mapOk: cloned.m.get("k").has(2),
			transferredDetached: ab.byteLength === 0 && cloned.view[2] === 30,
			cloneFnErr,
			ticks,
		};
	`)
	var res struct {
		Log                 []string `json:"log"`
		AnyAborted          bool     `json:"anyAborted"`
		AnyReason           string   `json:"anyReason"`
		AnyFired            bool     `json:"anyFired"`
		TimedName           string   `json:"timedName"`
		CycleOk             bool     `json:"cycleOk"`
		DateOk              bool     `json:"dateOk"`
		ReOk                bool     `json:"reOk"`
		MapOk               bool     `json:"mapOk"`
		TransferredDetached bool     `json:"transferredDetached"`
		CloneFnErr          string   `json:"cloneFnErr"`
		Ticks               int      `json:"ticks"`
	}
	if err := json.Unmarshal([]byte(got), &res); err != nil {
		t.Fatalf("unmarshal %q: %v", got, err)
	}
	if len(res.Log) != 2 || res.Log[0] != "a:1" || res.Log[1] != "once:1" {
		t.Errorf("event log = %v", res.Log)
	}
	if !res.AnyAborted || res.AnyReason != "from2" || !res.AnyFired || res.TimedName != "TimeoutError" {
		t.Errorf("abort failed: %+v", res)
	}
	if !res.CycleOk || !res.DateOk || !res.ReOk || !res.MapOk || !res.TransferredDetached || res.CloneFnErr != "DataCloneError" {
		t.Errorf("structuredClone failed: %+v", res)
	}
	if res.Ticks != 3 {
		t.Errorf("interval ticks = %d, want 3", res.Ticks)
	}
}

// structuredClone copies class instances to plain objects, as browsers do.
func TestStructuredCloneClassInstances(t *testing.T) {
	got := runWebScript(t, `
		class Point { constructor(x, y) { this.x = x; this.y = y; } norm() { return 1; } }
		class Secret { #hidden = 1; shown = 2; get hidden() { return this.#hidden; } }
		class Node { constructor() { this.self = this; this.child = { parent: this }; } }
		const plain = (o) => Object.getPrototypeOf(o) === Object.prototype;
		const same = (o, want) => plain(o) && JSON.stringify(o) === JSON.stringify(want);
		const inherit = (proto, own) => Object.assign(Object.create(proto), own);

		const checks = {
			instance: () => same(structuredClone(new Point(3, 4)), { x: 3, y: 4 }),
			subclass: () => same(structuredClone(new (class extends Point { z = 5; })(3, 4)), { x: 3, y: 4, z: 5 }),
			inObject: () => same(structuredClone({ p: new Point(3, 4) }).p, { x: 3, y: 4 }),
			inArray: () => same(structuredClone([new Point(3, 4)])[0], { x: 3, y: 4 }),
			inMap: () => same(structuredClone(new Map([["p", new Point(3, 4)]])).get("p"), { x: 3, y: 4 }),
			inSet: () => same([...structuredClone(new Set([new Point(3, 4)]))][0], { x: 3, y: 4 }),
			privateAndGetter: () => same(structuredClone(new Secret()), { shown: 2 }),
			inheritedLeftOut: () => {
				const c = structuredClone(inherit({ inherited: 1 }, { own: 2 }));
				return same(c, { own: 2 }) && !("inherited" in c);
			},
			nullProto: () => same(structuredClone(inherit(null, { x: 1, y: 2 })), { x: 1, y: 2 }),
			nonEnumerableAndSymbol: () => {
				const v = new Point(3, 4);
				Object.defineProperty(v, "secret", { value: 1 });
				v[Symbol("s")] = 1;
				return Reflect.ownKeys(structuredClone(v)).join() === "x,y";
			},
			ownGetter: () => {
				const v = new Point(3, 4);
				Object.defineProperty(v, "sum", { get() { return this.x + this.y; }, enumerable: true });
				return Object.getOwnPropertyDescriptor(structuredClone(v), "sum").value === 7;
			},
			deletedByGetter: () => same(structuredClone({ get a() { delete this.b; return 1; }, b: 2 }), { a: 1 }),
			arrayOwnMethod: () => {
				const a = Object.defineProperty([], "map", { value: 42, enumerable: true });
				const c = structuredClone(a);
				return Array.isArray(c) && Object.hasOwn(c, "map") && c.map === 42;
			},
			protoKey: () => {
				const c = structuredClone(JSON.parse('{"__proto__":{"evil":1}}'));
				return plain(c) && c.evil === undefined && Object.hasOwn(c, "__proto__");
			},
			cycle: () => {
				const n = new Node();
				const c = structuredClone(n);
				return plain(c) && c !== n && c.self === c && c.child.parent === c;
			},
			sharedReference: () => {
				const p = new Point(3, 4);
				const c = structuredClone([p, p]);
				return c[0] === c[1] && c[0] !== p;
			},
			errorCauseCycle: () => {
				class AppError extends Error {}
				const e = new AppError("m");
				e.cause = { error: e };
				const c = structuredClone(e);
				return Object.getPrototypeOf(c) === Error.prototype && c.message === "m" && c.cause.error === c;
			},
			builtinSubclass: () => {
				const c = structuredClone(new (class extends Map {})([[1, 2]]));
				return Object.getPrototypeOf(c) === Map.prototype && c.get(1) === 2;
			},
			// No internal state, so these are ordinary objects despite what they inherit.
			mapProto: () => same(structuredClone(inherit(Map.prototype, { a: 1 })), { a: 1 }),
			promiseProto: () => same(structuredClone(inherit(Promise.prototype, { a: 1 })), { a: 1 }),
			errorProto: () => same(structuredClone(inherit(Error.prototype, { a: 1 })), { a: 1 }),
			iteratorSubclass: () => same(structuredClone(new (class extends Iterator { a = 1; })()), { a: 1 }),
		};
		const rejected = {
			function: () => () => {},
			class: () => Point,
			symbol: () => Symbol("s"),
			symbolObject: () => Object(Symbol("s")),
			functionField: () => new (class { f = () => {}; })(),
			nestedPromise: () => new (class { p = Promise.resolve(); })(),
			promise: () => Promise.resolve(),
			promiseSubclass: () => new (class extends Promise {})(() => {}),
			promiseNullProto: () => Object.setPrototypeOf(Promise.resolve(), null),
			promisePlainProto: () => Object.setPrototypeOf(Promise.resolve(), Object.prototype),
			promiseTagged: () => Object.defineProperty(Promise.resolve(), Symbol.toStringTag, { value: "Object" }),
			weakMap: () => new WeakMap(),
			weakSet: () => new WeakSet(),
			weakRef: () => new WeakRef({}),
			finalizationRegistry: () => new FinalizationRegistry(() => {}),
			generator: () => (function* () {})(),
			arrayIterator: () => [][Symbol.iterator](),
			arguments: () => (function () { return arguments; })(1),
			proxy: () => new Proxy({ a: 1 }, {}),
			proxyInstance: () => new Proxy(new Point(3, 4), {}),
			proxyArray: () => new Proxy([1], {}),
			proxyMap: () => new Proxy(new Map(), {}),
			url: () => new URL("http://a.test/"),
			urlSearchParams: () => new URLSearchParams("a=1"),
			textEncoder: () => new TextEncoder(),
			textDecoder: () => new TextDecoder(),
			event: () => new Event("x"),
			customEvent: () => new CustomEvent("x"),
			eventTarget: () => new EventTarget(),
			eventTargetSubclass: () => new (class extends EventTarget { a = 1; })(),
			abortController: () => new AbortController(),
			abortSignal: () => new AbortController().signal,
		};

		const failures = [];
		for (const name of Object.keys(checks)) {
			try { if (!checks[name]()) failures.push(name + ": wrong clone"); }
			catch (e) { failures.push(name + ": " + e); }
		}
		for (const name of Object.keys(rejected)) {
			try { structuredClone(rejected[name]()); failures.push(name + ": cloned"); }
			catch (e) {
				if (!(e instanceof DOMException) || e.name !== "DataCloneError") failures.push(name + ": " + e);
			}
		}
		return failures;
	`)
	if got != "[]" {
		t.Errorf("structuredClone failures: %s", got)
	}
}

func TestBootTimeTimerIsIgnoredWithWarning(t *testing.T) {
	const bundle = `
		setTimeout(() => { throw new Error("should never fire"); }, 0);
		globalThis.__render = () => { __hostWrite("ok"); __hostDone(); };
	`
	var logs bytes.Buffer
	rt, err := New(Config{
		Bundle:   []byte(bundle),
		PoolSize: 1,
		Logger:   slog.New(slog.NewTextHandler(&logs, nil)),
	})
	if err != nil {
		t.Fatalf("New with boot-time setTimeout failed: %v", err)
	}
	defer func() { _ = rt.Close() }()

	var out bytes.Buffer
	req := gosolid.RenderRequest{URL: "/", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}}}
	if err := rt.Render(context.Background(), req, nopLoader, &out); err != nil {
		t.Fatalf("Render: %v", err)
	}
	if out.String() != "ok" {
		t.Errorf("out = %q, want ok", out.String())
	}
	if !strings.Contains(logs.String(), "timer scheduled during bundle load was ignored") {
		t.Errorf("expected boot-time timer warning in logs, got %q", logs.String())
	}
}

func TestIntlDelegationAndLock(t *testing.T) {
	// Without Intl installed: Intl stays undefined and Number.toLocaleString logs one warning.
	const noIntlBundle = `
		globalThis.__render = () => {
			const hasIntl = "Intl" in globalThis;
			const a = (1234).toLocaleString("en-US");
			const b = (5678).toLocaleString("en-US");
			__hostWrite(JSON.stringify({ hasIntl, a, b }));
			__hostDone();
		};
	`
	var logs bytes.Buffer
	rt, err := New(Config{
		Bundle:   []byte(noIntlBundle),
		PoolSize: 1,
		Logger:   slog.New(slog.NewTextHandler(&logs, nil)),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = rt.Close() }()

	var out bytes.Buffer
	req := gosolid.RenderRequest{URL: "/", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}}}
	if err := rt.Render(context.Background(), req, nopLoader, &out); err != nil {
		t.Fatalf("Render: %v", err)
	}
	if !strings.Contains(out.String(), `"hasIntl":false`) {
		t.Errorf("expected Intl absent, got %q", out.String())
	}
	if strings.Count(logs.String(), "Intl is not installed") != 1 {
		t.Errorf("expected exactly 1 missing-Intl warning per engine, logs: %q", logs.String())
	}

	// With Intl installed by bundle: delegates route to Intl and Go locks globalThis.Intl.
	const withIntlBundle = `
		globalThis.Intl = {
			NumberFormat: class {
				constructor(loc) { this.loc = loc; }
				format(n) { return this.loc + ":" + n; }
			},
			DateTimeFormat: class {
				constructor(loc) { this.loc = loc; }
				format(d) { return this.loc + "@" + d.getUTCFullYear(); }
			},
		};
		globalThis.__render = () => {
			let locked = false;
			try { globalThis.Intl = null; } catch { locked = true; }
			const num = (42).toLocaleString("de");
			const dt = new Date(Date.UTC(2026, 0, 1)).toLocaleDateString("de");
			__hostWrite(JSON.stringify({ locked: locked || globalThis.Intl !== null, num, dt }));
			__hostDone();
		};
	`
	rt2, err := New(Config{
		Bundle:   []byte(withIntlBundle),
		PoolSize: 1,
		Logger:   slog.New(slog.DiscardHandler),
	})
	if err != nil {
		t.Fatalf("New(withIntl): %v", err)
	}
	defer func() { _ = rt2.Close() }()

	out.Reset()
	if err := rt2.Render(context.Background(), req, nopLoader, &out); err != nil {
		t.Fatalf("Render(withIntl): %v", err)
	}
	if out.String() != `{"locked":true,"num":"de:42","dt":"de@2026"}` {
		t.Errorf("withIntl out = %q", out.String())
	}
}

// stubIntl formats as "locale|options", so a test sees what the prelude's
// delegates pass on. Like the real DateTimeFormat, it rejects null options
// and invalid dates.
const stubIntl = `
	const fields = ["weekday", "year", "month", "day", "dayPeriod", "hour", "minute", "second",
		"fractionalSecondDigits", "dateStyle", "timeStyle", "timeZone", "hour12", "style"];
	class Format {
		constructor(locale, options = {}) {
			if (options === null) throw new TypeError("null options");
			this.text = locale + "|" + fields.filter((f) => options[f] !== undefined).map((f) => f + "=" + options[f]).join(",");
		}
	}
	globalThis.Intl = {
		NumberFormat: class extends Format { format(n) { return n + "@" + this.text; } },
		DateTimeFormat: class extends Format {
			format(d) {
				if (Number.isNaN(Number(d))) throw new RangeError("Invalid time");
				return this.text;
			}
		},
	};
	const attempt = (fn) => { try { return fn(); } catch (e) { return e.name; } };
`

func TestDateToLocaleDefaults(t *testing.T) {
	const (
		date = "year=numeric,month=numeric,day=numeric"
		clk  = "hour=numeric,minute=numeric,second=numeric"
	)
	tests := []struct {
		options                string // a JS expression, or "" for none
		both, dateOnly, timeIs string // for toLocaleString, toLocaleDateString, toLocaleTimeString
	}{
		{"", date + "," + clk, date, clk},
		{"undefined", date + "," + clk, date, clk},
		{"{}", date + "," + clk, date, clk},
		{"{hour: undefined, dateStyle: undefined}", date + "," + clk, date, clk},
		{"{timeZone: 'UTC'}", date + "," + clk + ",timeZone=UTC", date + ",timeZone=UTC", clk + ",timeZone=UTC"},
		{"{hour12: false}", date + "," + clk + ",hour12=false", date + ",hour12=false", clk + ",hour12=false"},
		{"Object.freeze({year: undefined})", date + "," + clk, date, clk},
		{"{month: 'long'}", "month=long", "month=long", "month=long," + clk},
		{"{weekday: 'long'}", "weekday=long", "weekday=long", "weekday=long," + clk},
		{"{minute: '2-digit'}", "minute=2-digit", date + ",minute=2-digit", "minute=2-digit"},
		{"{dayPeriod: 'short'}", "dayPeriod=short", date + ",dayPeriod=short", "dayPeriod=short"},
		{"{fractionalSecondDigits: 3}", "fractionalSecondDigits=3", date + ",fractionalSecondDigits=3", "fractionalSecondDigits=3"},
		{"{dateStyle: 'short'}", "dateStyle=short", "dateStyle=short", ""},
		{"{timeStyle: 'short'}", "timeStyle=short", "", "timeStyle=short"},
		{"{dateStyle: 'short', timeStyle: 'short'}", "dateStyle=short,timeStyle=short", "", ""},
		{"null", "", "", ""},
	}
	var body strings.Builder
	body.WriteString(stubIntl + "const d = new Date(0); return [")
	for _, tt := range tests {
		args := "'de'"
		if tt.options != "" {
			args += ", " + tt.options
		}
		for _, method := range []string{"toLocaleString", "toLocaleDateString", "toLocaleTimeString"} {
			body.WriteString("attempt(() => d." + method + "(" + args + ")),")
		}
	}
	body.WriteString("];")

	var got []string
	if err := json.Unmarshal([]byte(runWebScript(t, body.String())), &got); err != nil {
		t.Fatal(err)
	}
	for i, tt := range tests {
		for j, want := range []string{tt.both, tt.dateOnly, tt.timeIs} {
			if want == "" {
				want = "TypeError"
			} else {
				want = "de|" + want
			}
			if g := got[3*i+j]; g != want {
				t.Errorf("options %s, method %d: got %q, want %q", tt.options, j, g, want)
			}
		}
	}
}

func TestInvalidDateToLocale(t *testing.T) {
	const calls = `
		const bad = new Date(NaN);
		return [
			attempt(() => bad.toLocaleString()),
			attempt(() => bad.toLocaleString("en", { timeZone: "UTC", dateStyle: "short" })),
			attempt(() => bad.toLocaleDateString("en")),
			attempt(() => bad.toLocaleTimeString("en")),
			attempt(() => [new Date("")].toLocaleString()),
			attempt(() => bad.toLocaleString("en", null)),
			attempt(() => Date.prototype.toLocaleString.call({})),
		];`
	const want = `["Invalid Date","Invalid Date","Invalid Date","Invalid Date","Invalid Date","Invalid Date","TypeError"]`
	if got := runWebScript(t, stubIntl+calls); got != want {
		t.Errorf("with Intl: got %s, want %s", got, want)
	}
	const noIntl = `const attempt = (fn) => { try { return fn(); } catch (e) { return e.name; } };`
	if got := runWebScript(t, noIntl+calls); got != want {
		t.Errorf("without Intl: got %s, want %s", got, want)
	}
	const format = `return attempt(() => new Intl.DateTimeFormat("en").format(new Date(NaN)));`
	if got := runWebScript(t, stubIntl+format); got != `"RangeError"` {
		t.Errorf("DateTimeFormat.format: got %s, want RangeError", got)
	}
}

func TestTypedArrayToLocale(t *testing.T) {
	got := runWebScript(t, stubIntl+`
		const detached = new Uint8Array(2);
		structuredClone(detached.buffer, { transfer: [detached.buffer] });
		return [
			new Float64Array([1234.5, 0.25]).toLocaleString("de"),
			new Int32Array([7]).toLocaleString("en", { style: "currency" }),
			new BigInt64Array([5n]).toLocaleString("pl"),
			new Uint8Array(0).toLocaleString("de"),
			Object.keys(new Uint8Array(1)).join(),
			attempt(() => Uint8Array.prototype.toLocaleString.call([1])),
			attempt(() => detached.toLocaleString("de")),
		];`)
	const want = `["1234.5@de|,0.25@de|","7@en|style=currency","5@pl|","","0","TypeError","TypeError"]`
	if got != want {
		t.Errorf("with Intl: got %s, want %s", got, want)
	}

	got = runWebScript(t, `return [new Int32Array([7, 8]).toLocaleString("de"), new Uint8Array(0).toLocaleString()];`)
	if got != `["7,8",""]` {
		t.Errorf("without Intl: got %s", got)
	}
}

func TestLocaleCompareWithoutCollator(t *testing.T) {
	const partialIntl = `globalThis.Intl = { NumberFormat: class { format(n) { return String(n); } } };`
	const sortWithLocales = `
		const names = ["Zoe", "\u00c4pfel", "apple"];
		const byDe = names.toSorted((a, b) => a.localeCompare(b, "de"));
		const byEn = names.toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }));
		__hostWrite(JSON.stringify([byDe, byEn]));
	`
	const sorted = `[["Zoe","apple","Äpfel"],["Zoe","apple","Äpfel"]]`
	tests := []struct {
		name          string
		setup         string
		render        string
		want          string
		collatorWarns int
		intlWarns     int
	}{
		{"no Intl", "", sortWithLocales, sorted, 1, 0},
		{"Intl without Collator", partialIntl, sortWithLocales, sorted, 1, 0},
		{"no Intl, after a toLocaleString warning", "", `(1).toLocaleString("de");` + sortWithLocales, sorted, 1, 1},
		{"no Intl, no locales", "", `__hostWrite(String("b".localeCompare("a")));`, "1", 0, 0},
		{"Intl without Collator, no locales", partialIntl, `__hostWrite(String("b".localeCompare("a")));`, "1", 0, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var logs bytes.Buffer
			rt, err := New(Config{
				Bundle:   []byte(tt.setup + `globalThis.__render = () => {` + tt.render + `; __hostDone(); };`),
				PoolSize: 1,
				Logger:   slog.New(slog.NewTextHandler(&logs, nil)),
			})
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			defer func() { _ = rt.Close() }()

			// The second render reuses the engine and must not warn again.
			req := gosolid.RenderRequest{URL: "/", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}}}
			for range 2 {
				var out bytes.Buffer
				if err := rt.Render(context.Background(), req, nopLoader, &out); err != nil {
					t.Fatalf("Render: %v", err)
				}
				if out.String() != tt.want {
					t.Errorf("out = %s, want %s", out.String(), tt.want)
				}
			}
			got := logs.String()
			if n := strings.Count(got, "String.prototype.localeCompare called with locales"); n != tt.collatorWarns {
				t.Errorf("got %d localeCompare warnings, want %d, logs: %q", n, tt.collatorWarns, got)
			}
			if n := strings.Count(got, "Intl is not installed"); n != tt.intlWarns {
				t.Errorf("got %d missing-Intl warnings, want %d, logs: %q", n, tt.intlWarns, got)
			}
			if tt.collatorWarns > 0 {
				for _, want := range []string{"no Intl.Collator", "code-unit order", "hydration", "clicks", "quickjs.WithCollator(collator.New())", "gosolid-ssr -collator", "sort in a Go loader"} {
					if !strings.Contains(got, want) {
						t.Errorf("warning lacks %q, logs: %q", want, got)
					}
				}
			}
		})
	}
}

func BenchmarkBoot(b *testing.B) {
	const bundle = `globalThis.__render = () => { __hostWrite("ok"); __hostDone(); };`
	code, err := Compile([]byte(bundle))
	if err != nil {
		b.Fatal(err)
	}
	r := &Runtime{
		code:   code,
		log:    slog.New(slog.DiscardHandler),
		limits: DefaultLimits(),
	}
	// Warm the process-wide prelude bytecode cache.
	w, err := r.boot()
	if err != nil {
		b.Fatal(err)
	}
	w.e.close()

	b.ResetTimer()
	for range b.N {
		w, err := r.boot()
		if err != nil {
			b.Fatal(err)
		}
		w.e.close()
	}
}

// Keep time import used if needed by future tests.
var _ = time.Millisecond
