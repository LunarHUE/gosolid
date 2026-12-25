import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nodeGoDeps, watchedPackages } from "./go-dev.js";
import {
  createGoWatcher,
  embedMatcher,
  expandDirs,
  findGoWork,
  goListArgs,
  goWatchPlan,
  isLocalPackage,
  nodeWatchDir,
  parseGitignore,
  parseGoList,
  type GoListPackage,
  type GoWatcherOptions,
  type WatchDir,
} from "./go-watch.js";

/** Writes `files` (path to content) under `root`. */
function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "gosolid-go-watch-")));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("goListArgs and watchedPackages", () => {
  it("lists the deps of pkg and a distinct gen.pkg with the dev tags", () => {
    expect(goListArgs("-tags=gosolid_dev,sqlite", ["./cmd/api", "./webui", "./cmd/api"])).toEqual([
      "list",
      "-deps",
      "-e",
      "-json=Dir,Standard,Module,EmbedFiles,EmbedPatterns",
      "-tags=gosolid_dev,sqlite",
      "./cmd/api",
      "./webui",
    ]);
    expect(watchedPackages({ pkg: ".", gen: true })).toEqual(["."]);
    expect(watchedPackages({ pkg: "cmd/api", gen: { pkg: "webui" } })).toEqual(["./cmd/api", "./webui"]);
    expect(watchedPackages({ pkg: "./cmd/api", gen: { pkg: "cmd/api" } })).toEqual(["./cmd/api"]);
    expect(watchedPackages({ pkg: "cmd/api", gen: { out: "x.d.ts" } })).toEqual(["./cmd/api"]);
    expect(watchedPackages({ pkg: ".", gen: "make gen" })).toEqual(["."]);
    expect(watchedPackages({ pkg: ".", gen: false })).toEqual(["."]);
  });
});

describe("parseGoList", () => {
  it("reads go list's stream of objects and skips anything else", () => {
    const output = [
      "go: downloading example.com/dep v1.0.0",
      "{",
      '\t"Dir": "/app/a{b}",',
      '\t"Module": {"Path": "example.com/app", "Main": true, "Dir": "/app"},',
      '\t"EmbedPatterns": ["static/\\"q\\"}"]',
      "}",
      "{}",
      "{",
      '\t"Dir": "/usr/lib/go/src/fmt",',
      '\t"Standard": true',
      "}",
      "{ not json }",
      "{",
      '\t"Dir": "/app/cut"',
    ].join("\n");
    expect(parseGoList(output)).toEqual([
      { Dir: "/app/a{b}", Module: { Path: "example.com/app", Main: true, Dir: "/app" }, EmbedPatterns: ['static/"q"}'] },
      {},
      { Dir: "/usr/lib/go/src/fmt", Standard: true },
    ]);
    expect(parseGoList("")).toEqual([]);
    expect(parseGoList("unchanged /app/web/.gosolid/capabilities.gen.d.ts\n")).toEqual([]);
  });
});

describe("isLocalPackage", () => {
  it("keeps the main and go.work modules and local replacements, not the standard library or module cache", () => {
    const cases: [GoListPackage, boolean][] = [
      [{ Dir: "/app", Module: { Path: "example.com/app", Main: true, Dir: "/app" } }, true],
      [{ Dir: "/work/other/x", Module: { Path: "example.com/other", Main: true, Dir: "/work/other" } }, true],
      [{ Dir: "/libs/shared", Module: { Path: "example.com/shared", Version: "v1.0.0", Replace: { Path: "../libs/shared", Dir: "/libs/shared" } } }, true],
      [{ Dir: "/go/pkg/mod/example.com/fork@v1.2.0", Module: { Path: "example.com/dep", Version: "v1.0.0", Replace: { Path: "example.com/fork", Version: "v1.2.0", Dir: "/go/pkg/mod/example.com/fork@v1.2.0" } } }, false],
      [{ Dir: "/go/pkg/mod/example.com/dep@v1.0.0", Module: { Path: "example.com/dep", Version: "v1.0.0", Dir: "/go/pkg/mod/example.com/dep@v1.0.0" } }, false],
      [{ Dir: "/usr/lib/go/src/fmt", Standard: true }, false],
      [{ Dir: "/app/internal/broken" }, true],
      [{ Dir: "/elsewhere/x" }, false],
      [{}, false],
    ];
    for (const [pkg, local] of cases) expect([pkg, isLocalPackage(pkg, "/app")]).toEqual([pkg, local]);
  });
});

describe("findGoWork", () => {
  it("finds the nearest go.work and honors GOWORK", () => {
    write(dir, { "go.work": "go 1.26\n", "apps/server/go.mod": "module x\n" });
    expect(findGoWork(join(dir, "apps/server"), {})).toBe(join(dir, "go.work"));
    expect(findGoWork(join(dir, "apps/server"), { GOWORK: "off" })).toBeUndefined();
    expect(findGoWork(join(dir, "apps/server"), { GOWORK: "../../custom.work" })).toBe(join(dir, "custom.work"));
  });
});

describe("parseGitignore", () => {
  const ignore = parseGitignore(
    [
      "# tooling",
      ".worktrees/",
      "/build",
      "*.log",
      "!keep.log",
      "docs/**/draft",
      "tmp/*",
      "!tmp/keep",
      "cache/",
      "!cache/keep.txt",
      "\\#literal",
      "",
    ].join("\n"),
  );

  it("ignores what git would", () => {
    const cases: [string, boolean, boolean][] = [
      [".worktrees", true, true],
      [".worktrees", false, false],
      [".worktrees/feature/main.go", false, true],
      ["nested/.worktrees", true, true],
      ["build", true, true],
      ["sub/build", true, false],
      ["server.log", false, true],
      ["logs/keep.log", false, false],
      ["docs/a/b/draft", true, true],
      ["docs/draft", true, true],
      ["tmp/x", false, true],
      ["tmp/keep", false, false],
      ["cache/keep.txt", false, true],
      ["#literal", false, true],
      ["templates/page.tmpl", false, false],
    ];
    for (const [path, isDir, ignored] of cases) expect([path, isDir, ignore(path, isDir)]).toEqual([path, isDir, ignored]);
    expect(parseGitignore("")("anything", true)).toBe(false);
  });
});

describe("embedMatcher", () => {
  it("covers named files, folders without their hidden files, and all: folders", () => {
    const folder = embedMatcher("/app/web", "static");
    expect(folder.base).toBe("/app/web/static");
    expect(folder.matches("/app/web/static/a/b.css")).toBe(true);
    expect(folder.matches("/app/web/static/.DS_Store")).toBe(false);
    expect(folder.matches("/app/web/static/_draft/x.css")).toBe(false);
    expect(folder.matches("/app/web/other.css")).toBe(false);
    expect(folder.wants("/app/web/static/a")).toBe(true);
    expect(folder.wants("/app/web/static/.cache")).toBe(false);

    const all = embedMatcher("/app/web", "all:static");
    expect(all.matches("/app/web/static/.well-known/x")).toBe(true);

    const glob = embedMatcher("/app/web", "templates/*.tmpl");
    expect(glob.base).toBe("/app/web/templates");
    expect(glob.matches("/app/web/templates/page.tmpl")).toBe(true);
    expect(glob.matches("/app/web/templates/page.html")).toBe(false);
    expect(glob.matches("/app/web/templates/sub/page.tmpl")).toBe(false);
    expect(glob.wants("/app/web/templates")).toBe(true);
    expect(glob.wants("/app/web/templates/sub")).toBe(false);

    const dirs = embedMatcher("/app/web", "[ab]*");
    expect(dirs.matches("/app/web/assets/logo.svg")).toBe(true);
    expect(dirs.matches("/app/web/cmd/x.go")).toBe(false);
  });
});

describe("expandDirs", () => {
  it.skipIf(process.platform === "win32")("never follows symlinks, so loops and broken links are harmless", () => {
    write(dir, { "templates/a/b/page.tmpl": "", "templates/skip/x.tmpl": "", "elsewhere/deep/x.tmpl": "" });
    symlinkSync(dir, join(dir, "templates/loop"));
    symlinkSync(join(dir, "elsewhere"), join(dir, "templates/a/link"));
    symlinkSync(join(dir, "missing"), join(dir, "templates/broken"));
    const found = expandDirs(join(dir, "templates"), Infinity, (path) => !path.endsWith("skip")).map((path) => path.slice(dir.length + 1));
    expect(new Set(found)).toEqual(new Set(["templates", "templates/a", "templates/a/b"]));
    expect(new Set(expandDirs(join(dir, "templates"), 1).map((path) => path.slice(dir.length + 1)))).toEqual(new Set(["templates", "templates/a", "templates/skip"]));
    expect(expandDirs(join(dir, "nope"), Infinity)).toEqual([]);
  });
});

/** A go list result for a module at `root`: the main package, a library with embeds, the standard library and a cached module. */
const graph = (root: string): GoListPackage[] => [
  { Dir: "/usr/lib/go/src/fmt", Standard: true },
  { Dir: "/go/pkg/mod/example.com/dep@v1.0.0", Module: { Path: "example.com/dep", Version: "v1.0.0", Dir: "/go/pkg/mod/example.com/dep@v1.0.0" } },
  {
    Dir: join(root, "internal/web"),
    Module: { Path: "example.com/app", Main: true, Dir: root, GoMod: join(root, "go.mod") },
    EmbedPatterns: ["static", "templates/*.tmpl"],
    EmbedFiles: ["static/app.css", "static/img/logo.svg", "templates/page.tmpl"],
  },
  { Dir: join(root, "cmd/api"), Module: { Path: "example.com/app", Main: true, Dir: root, GoMod: join(root, "go.mod") } },
];

describe("goWatchPlan", () => {
  beforeEach(() => {
    write(dir, {
      "go.mod": "module example.com/app\n",
      "cmd/api/main.go": "",
      "internal/web/web.go": "",
      "internal/web/static/app.css": "",
      "internal/web/static/img/logo.svg": "",
      "internal/web/templates/page.tmpl": "",
      "internal/unused/unused.go": "",
      "docs/site/x.go": "",
    });
  });

  it("watches only the local package folders, one by one, with go.mod, go.sum and embeds", () => {
    const plan = goWatchPlan({ goDir: dir, watch: [], packages: graph(dir), genOut: join(dir, "web/.gosolid/capabilities.gen.d.ts") });
    const rel = (paths: readonly string[]) => new Set(paths.map((path) => (path === dir ? "." : path.slice(dir.length + 1))));
    expect(rel(plan.dirs)).toEqual(new Set([".", "cmd/api", "internal/web", "internal/web/static", "internal/web/static/img", "internal/web/templates"]));
    expect(plan.dirs.some((path) => path.includes("pkg/mod") || path.includes("go/src"))).toBe(false);

    const files = [
      "cmd/api/main.go",
      "internal/web/web.go",
      "internal/web/static/app.css",
      "internal/web/static/img/new.png",
      "internal/web/static/.hidden",
      "internal/web/templates/page.tmpl",
      "internal/web/templates/new.tmpl",
      "internal/web/templates/notes.md",
      "go.mod",
      "go.sum",
      "go.work",
      "go.work.sum",
      "main.go",
      "cmd/api/main_test.go",
      "cmd/api/.#main.go",
      "cmd/api/sub/x.go",
      "internal/unused/unused.go",
      "docs/site/x.go",
      "cmd/api/go.mod",
      "web/.gosolid/capabilities.gen.d.ts",
    ];
    expect(files.filter((file) => plan.matches(join(dir, file)))).toEqual([
      "cmd/api/main.go",
      "internal/web/web.go",
      "internal/web/static/app.css",
      "internal/web/static/img/new.png",
      "internal/web/templates/page.tmpl",
      "internal/web/templates/new.tmpl",
      "go.mod",
      "go.sum",
      "go.work",
      "go.work.sum",
    ]);
  });

  it("watches go.work beside the workspace and the go.mod of every workspace or replaced module", () => {
    const plan = goWatchPlan({
      goDir: join(dir, "apps/server"),
      watch: [],
      goWork: join(dir, "go.work"),
      packages: [
        { Dir: join(dir, "apps/server"), Module: { Main: true, Dir: join(dir, "apps/server") } },
        { Dir: join(dir, "libs/shared/x"), Module: { Main: true, Dir: join(dir, "libs/shared") } },
        { Dir: join(dir, "vendor/fork"), Module: { Path: "example.com/fork", Version: "v1.0.0", Replace: { Path: "../../vendor/fork", Dir: join(dir, "vendor/fork") } } },
      ],
    });
    expect(plan.dirs).toEqual(expect.arrayContaining([dir, join(dir, "libs/shared"), join(dir, "libs/shared/x"), join(dir, "vendor/fork")]));
    expect(plan.matches(join(dir, "go.work"))).toBe(true);
    expect(plan.matches(join(dir, "go.work.sum"))).toBe(true);
    expect(plan.matches(join(dir, "libs/shared/go.mod"))).toBe(true);
    expect(plan.matches(join(dir, "vendor/fork/go.sum"))).toBe(true);
    expect(plan.matches(join(dir, "vendor/fork/fork.go"))).toBe(true);
    expect(plan.matches(join(dir, "go.mod"))).toBe(false);
  });

  it("watches a package or module in a folder named dist, but no build output there", () => {
    write(dir, { "internal/dist/sub/deep.go": "", "dist/client/app.js": "", "dist/fork/fork.go": "", "internal/dist/page.tmpl": "" });
    const Module = { Path: "example.com/app", Main: true, Dir: dir };
    const plan = goWatchPlan({
      goDir: dir,
      watch: ["internal/dist/**/*", "**/*.go"],
      packages: [
        { Dir: dir, Module, EmbedPatterns: ["all:dist"], EmbedFiles: ["dist/client/app.js"] },
        { Dir: join(dir, "internal/dist"), Module },
        { Dir: join(dir, "internal/dist/sub"), Module },
        { Dir: join(dir, "dist/fork"), Module: { Path: "example.com/fork", Version: "v1.0.0", Replace: { Path: "./dist/fork", Dir: join(dir, "dist/fork") } } },
      ],
    });
    expect(plan.dirs).toEqual(expect.arrayContaining([join(dir, "internal/dist"), join(dir, "internal/dist/sub"), join(dir, "dist/fork")]));
    const files = [
      "internal/dist/dist.go",
      "internal/dist/sub/deep.go",
      "dist/fork/fork.go",
      "dist/fork/go.mod",
      "internal/dist/dist_test.go",
      "internal/dist/page.tmpl",
      "internal/dist/other/x.go",
      "dist/x.go",
      "dist/client/app.js",
      "dist/ssr.js",
    ];
    expect(files.filter((file) => plan.matches(join(dir, file)))).toEqual(["internal/dist/dist.go", "internal/dist/sub/deep.go", "dist/fork/fork.go", "dist/fork/go.mod"]);
  });

  it("watches only goDir itself before go list has answered", () => {
    const plan = goWatchPlan({ goDir: dir, watch: [] });
    expect(plan.dirs).toEqual([dir]);
    expect(plan.matches(join(dir, "main.go"))).toBe(true);
    expect(plan.matches(join(dir, "go.mod"))).toBe(true);
    expect(plan.matches(join(dir, "cmd/api/main.go"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("expands go.watch without .gitignore'd folders or symlinks", () => {
    write(dir, {
      ".gitignore": ".worktrees/\ntemplates/drafts/\n*.bak\n",
      "templates/a/page.tmpl": "",
      "templates/drafts/x.tmpl": "",
      "templates/node_modules/y.tmpl": "",
      ".worktrees/feature/templates/z.tmpl": "",
      "config/app.yaml": "",
      "sql/q.sql": "",
      "sql/sub/r.sql": "",
    });
    symlinkSync(dir, join(dir, "templates/loop"));
    symlinkSync(join(dir, "missing"), join(dir, "templates/broken"));
    const plan = goWatchPlan({
      goDir: dir,
      watch: ["templates/**/*.tmpl", "templates/**/*.bak", "config/app.yaml", "sql/*.sql"],
      packages: graph(dir),
      ignore: parseGitignore(".worktrees/\ntemplates/drafts/\n*.bak\n"),
    });
    const rel = plan.dirs.map((path) => (path === dir ? "." : path.slice(dir.length + 1)));
    expect(rel).toEqual(expect.arrayContaining(["templates", "templates/a", "config", "sql"]));
    for (const unwanted of ["templates/drafts", "templates/node_modules", "templates/loop", "templates/broken", "sql/sub", ".worktrees"]) {
      expect(rel.some((path) => path === unwanted || path.startsWith(`${unwanted}/`))).toBe(false);
    }
    expect(plan.scopes).toEqual(expect.arrayContaining([join(dir, "templates")]));
    const files = ["templates/a/page.tmpl", "templates/drafts/x.tmpl", "templates/node_modules/y.tmpl", ".worktrees/feature/templates/z.tmpl", "config/app.yaml", "config/other.yaml", "sql/q.sql", "templates/a/notes.bak"];
    expect(files.filter((file) => plan.matches(join(dir, file)))).toEqual(["templates/a/page.tmpl", "config/app.yaml", "sql/q.sql"]);
  });
});

/** A WatchDir that records the watched folders and lets a test fire changes in them. */
function fakeWatch() {
  const open = new Map<string, { onChange: (file: string) => void; onError: () => void }>();
  const closed: string[] = [];
  const watchDir: WatchDir = (path, onChange, onError) => {
    open.set(path, { onChange, onError });
    return {
      close: () => {
        open.delete(path);
        closed.push(path);
      },
    };
  };
  const fire = (file: string) => open.get(dirname(file))?.onChange(file);
  return { open, closed, watchDir, fire };
}

/** go list -json output for `packages`. */
const json = (packages: GoListPackage[]): string => packages.map((pkg) => JSON.stringify(pkg, undefined, "\t")).join("\n");

/** A WatchDir that can't watch anything. */
const failingWatch: WatchDir = () => {
  throw new Error("ENOSPC");
};

describe("createGoWatcher", () => {
  beforeEach(() => {
    write(dir, { "go.mod": "", "cmd/api/main.go": "", "internal/web/web.go": "", "internal/web/static/app.css": "", "internal/web/templates/page.tmpl": "" });
  });


  it("watches goDir, then the package graph after go list, and refreshes it", async () => {
    const { open, closed, watchDir, fire } = fakeWatch();
    const changes: string[] = [];
    let output = json(graph(dir));
    const run = vi.fn<GoWatcherOptions["run"]>(() => Promise.resolve({ code: 0, output }));
    const watcher = createGoWatcher({ goDir: dir, pkgs: ["./cmd/api"], tagsFlag: "-tags=gosolid_dev", watch: [], run, onChange: (file) => changes.push(file), watchDir, env: {} });
    expect([...open.keys()]).toEqual([dir]);

    await watcher.refresh();
    expect(run).toHaveBeenCalledWith({ command: "go", args: goListArgs("-tags=gosolid_dev", ["./cmd/api"]), cwd: dir });
    expect(new Set(open.keys())).toEqual(new Set([dir, join(dir, "cmd/api"), join(dir, "internal/web"), join(dir, "internal/web/static"), join(dir, "internal/web/static/img"), join(dir, "internal/web/templates")]));

    fire(join(dir, "cmd/api/main.go"));
    fire(join(dir, "cmd/api/main_test.go"));
    fire(join(dir, "internal/web/static/app.css"));
    fire(join(dir, "README.md"));
    expect(changes).toEqual([join(dir, "cmd/api/main.go"), join(dir, "internal/web/static/app.css")]);
    expect(watcher.matches(join(dir, "internal/web/web.go"))).toBe(true);

    // An import dropped: its folder stops being watched.
    output = json(graph(dir).filter((pkg) => pkg.Dir !== join(dir, "internal/web")));
    await watcher.refresh();
    expect(closed).toEqual(expect.arrayContaining([join(dir, "internal/web"), join(dir, "internal/web/static")]));
    expect(new Set(open.keys())).toEqual(new Set([dir, join(dir, "cmd/api")]));
    expect(watcher.matches(join(dir, "internal/web/web.go"))).toBe(false);

    watcher.close();
    expect(open.size).toBe(0);
    fire(join(dir, "cmd/api/main.go"));
    expect(changes).toHaveLength(2);
  });

  it("keeps the last plan when go list fails or prints nothing useful", async () => {
    const { open, watchDir } = fakeWatch();
    let result: () => Promise<{ code: number; output: string }> = () => Promise.resolve({ code: 0, output: json(graph(dir)) });
    const watcher = createGoWatcher({ goDir: dir, pkgs: ["."], tagsFlag: "-tags=gosolid_dev", watch: [], run: () => result(), onChange: () => undefined, watchDir, env: {} });
    await watcher.refresh();
    const before = new Set(open.keys());

    result = () => Promise.reject(new Error("spawn go ENOENT"));
    await watcher.refresh();
    expect(new Set(open.keys())).toEqual(before);

    result = () => Promise.resolve({ code: 1, output: "go: errors parsing go.mod\n" });
    await watcher.refresh();
    expect(new Set(open.keys())).toEqual(before);
    watcher.close();
  });

  it("collapses refreshes asked for during one into a single one after it", async () => {
    const { watchDir } = fakeWatch();
    let release: (() => void) | undefined;
    const run = vi.fn<GoWatcherOptions["run"]>(
      () =>
        new Promise<{ code: number; output: string }>((done) => {
          release = () => done({ code: 0, output: "" });
        }),
    );
    const watcher = createGoWatcher({ goDir: dir, pkgs: ["."], tagsFlag: "-tags=gosolid_dev", watch: [], run, onChange: () => undefined, watchDir, env: {} });
    const first = watcher.refresh();
    const second = watcher.refresh();
    const third = watcher.refresh();
    expect(second).toBe(third);
    release?.();
    await first;
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    release?.();
    await Promise.all([second, third]);
    expect(run).toHaveBeenCalledTimes(2);
    watcher.close();
  });

  it("drops a folder whose watcher fails and watches a new folder under a go.watch glob", () => {
    const { open, watchDir, fire } = fakeWatch();
    write(dir, { "templates/a/page.tmpl": "" });
    const changes: string[] = [];
    const watcher = createGoWatcher({ goDir: dir, pkgs: ["."], tagsFlag: "-tags=gosolid_dev", watch: ["templates/**/*.tmpl"], run: () => Promise.resolve({ code: 0, output: "" }), onChange: (file) => changes.push(file), watchDir, env: {} });
    expect(open.has(join(dir, "templates/a"))).toBe(true);

    write(dir, { "templates/b/new.tmpl": "" });
    fire(join(dir, "templates/b"));
    expect(open.has(join(dir, "templates/b"))).toBe(true);
    fire(join(dir, "templates/b/new.tmpl"));
    expect(changes).toEqual([join(dir, "templates/b/new.tmpl")]);

    // goDir's .gitignore is read afresh, and what it ignores isn't watched.
    write(dir, { ".gitignore": "templates/c/\n", "templates/c/x.tmpl": "" });
    fire(join(dir, "templates/c"));
    expect(open.has(join(dir, "templates/c"))).toBe(false);
    fire(join(dir, "templates/c/x.tmpl"));
    expect(changes).toHaveLength(1);

    open.get(join(dir, "templates/a"))?.onError();
    expect(open.has(join(dir, "templates/a"))).toBe(false);
    watcher.close();
  });

  it("skips a folder that can't be watched", () => {
    const watcher = createGoWatcher({ goDir: dir, pkgs: ["."], tagsFlag: "-tags=gosolid_dev", watch: [], run: () => Promise.resolve({ code: 0, output: "" }), onChange: () => undefined, watchDir: failingWatch, env: {} });
    expect(watcher.dirs()).toEqual([]);
    watcher.close();
  });
});

const hasGo = spawnSync("go", ["version"]).status === 0;

describe.skipIf(!hasGo || process.platform === "win32")("createGoWatcher with go and fs.watch", () => {
  it("watches the real package graph, embeds included, and hears a change", async () => {
    write(dir, {
      "go.mod": "module example.com/app\n\ngo 1.21\n",
      "main.go": 'package main\n\nimport _ "example.com/app/internal/web"\n\nfunc main() {}\n',
      "internal/web/web.go": 'package web\n\nimport "embed"\n\n//go:embed static\nvar Static embed.FS\n',
      "internal/web/static/app.css": "body{}\n",
      "internal/web/static/img/logo.svg": "<svg/>\n",
      "internal/web/dev.go": "//go:build gosolid_dev\n\npackage web\n\nimport _ \"example.com/app/internal/devonly\"\n",
      "internal/devonly/devonly.go": "package devonly\n",
      "unrelated/x/x.go": "package x\n",
      ".worktrees/feature/main.go": "package main\n",
    });
    symlinkSync(dir, join(dir, "unrelated/loop"));
    const changes: string[] = [];
    const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const run = nodeGoDeps(quiet).run;
    const watcher = createGoWatcher({
      goDir: dir,
      pkgs: ["."],
      tagsFlag: "-tags=gosolid_dev",
      watch: [],
      run: (cmd) => run({ ...cmd, env: { GOWORK: "off", GOTOOLCHAIN: "local" } }),
      onChange: (file) => changes.push(file),
      watchDir: nodeWatchDir,
      env: { GOWORK: "off" },
    });
    try {
      await watcher.refresh();
      const rel = new Set(watcher.dirs().map((path) => (path === dir ? "." : path.slice(dir.length + 1))));
      expect(rel).toEqual(new Set([".", "internal/devonly", "internal/web", "internal/web/static", "internal/web/static/img"]));

      writeFileSync(join(dir, "internal/web/static/img/logo.svg"), "<svg></svg>\n");
      await vi.waitFor(() => expect(changes).toContain(join(dir, "internal/web/static/img/logo.svg")), { timeout: 5_000 });
      writeFileSync(join(dir, "unrelated/x/x.go"), "package x\n\n// changed\n");
      writeFileSync(join(dir, "internal/devonly/devonly.go"), "package devonly\n\n// changed\n");
      await vi.waitFor(() => expect(changes).toContain(join(dir, "internal/devonly/devonly.go")), { timeout: 5_000 });
      expect(changes.some((file) => file.includes("unrelated"))).toBe(false);
    } finally {
      watcher.close();
    }
  }, 20_000);
});
