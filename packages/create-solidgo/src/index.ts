// `create-solidgo <dir>`: writes a new SolidGo app into <dir>. The `bun
// create @lunarhue/solidgo` and `npm create @lunarhue/solidgo` commands run
// it. It has no dependencies: argument parsing and file writing use Node's
// standard library only.
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { goModule, templateFiles, type TemplateOptions } from "./templates.js";

export { templateFiles, versions, type TemplateOptions } from "./templates.js";

/** What the command line asked for. */
export interface CreateOptions {
  /** The folder to create, relative to the working directory or absolute. */
  readonly dir: string;
  /** The Go module path. Defaults to the folder's name. */
  readonly module?: string | undefined;
  readonly tailwind?: boolean | undefined;
  /** Write into a folder that already has files in it. */
  readonly force?: boolean | undefined;
}

/** An error whose message is meant for the person at the terminal. */
export class CreateError extends Error {
  override readonly name = "CreateError";
}

export const usage = `Usage: create-solidgo <dir> [--module <go-module>] [--tailwind] [--force]

Creates a SolidGo app in <dir>.

  --module <path>  Go module path for go.mod (default: the folder's name)
  --tailwind       add Tailwind CSS and style the starter pages with it
  --force          write into <dir> even if it has files in it
  -h, --help       show this help
`;

/** Parses the arguments after the command name. Returns undefined for --help. */
export function parseArgs(argv: readonly string[]): CreateOptions | undefined {
  let dir: string | undefined;
  let module: string | undefined;
  let tailwind = false;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "-h" || arg === "--help") return undefined;
    if (arg === "--tailwind") tailwind = true;
    else if (arg === "--force") force = true;
    else if (arg === "--module" || arg.startsWith("--module=")) {
      const value = arg === "--module" ? argv[++i] : arg.slice("--module=".length);
      if (value === undefined || value === "") throw new CreateError("--module needs a Go module path");
      module = value;
    } else if (arg.startsWith("-")) throw new CreateError(`unknown option ${arg}`);
    else if (dir === undefined) dir = arg;
    else throw new CreateError(`unexpected argument ${arg}: give one folder`);
  }
  if (dir === undefined) throw new CreateError("give the folder to create the app in");
  return { dir, module, tailwind, force };
}

// A name npm accepts for an unscoped package, which also works as a Go
// module path and a binary name.
const appName = /^[a-z0-9][a-z0-9._-]*$/;
// What go.mod accepts, roughly: path elements of letters, digits and ._~-,
// joined by slashes.
const modulePath = /^[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/;

/** The app's name: the folder's, if it is a safe package name. */
export function appNameOf(dir: string): string {
  const name = basename(resolve(dir));
  if (!appName.test(name) || name.length > 214 || name === "node_modules") {
    throw new CreateError(`"${name}" can't name an app: use lowercase letters, digits, ".", "_" and "-", starting with a letter or digit`);
  }
  return name;
}

function checkModule(path: string): string {
  if (!modulePath.test(path) || path.split("/").some((part) => part === "." || part === "..")) {
    throw new CreateError(`"${path}" isn't a Go module path`);
  }
  return path;
}

/** Writes the app and returns the files it wrote, relative to its folder. */
export function createApp(options: CreateOptions, cwd: string = process.cwd()): string[] {
  const dir = resolve(cwd, options.dir);
  const name = appNameOf(dir);
  const settings: TemplateOptions = { name, module: checkModule(options.module ?? name), tailwind: options.tailwind ?? false };
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new CreateError(`${options.dir} exists and isn't a folder`);
    if (options.force !== true && readdirSync(dir).length > 0) {
      throw new CreateError(`${options.dir} isn't empty: pick a new folder, or pass --force to write into it`);
    }
  }
  const files = templateFiles(settings);
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return Object.keys(files);
}

/** Where `main` writes. */
export interface Output {
  log(message: string): void;
  error(message: string): void;
}

/** Runs the command and returns its exit code. */
export function main(argv: readonly string[], out: Output = console, cwd: string = process.cwd()): number {
  try {
    const options = parseArgs(argv);
    if (options === undefined) {
      out.log(usage);
      return 0;
    }
    createApp(options, cwd);
    const runner = process.env["npm_config_user_agent"]?.startsWith("npm") === true ? "npm" : "bun";
    out.log(`Created ${options.dir}${options.tailwind === true ? " with Tailwind CSS" : ""}. Next:

  cd ${options.dir}
  go get ${goModule}@latest
  ${runner} install
  ${runner} run dev
`);
    return 0;
  } catch (error) {
    if (!(error instanceof CreateError)) throw error;
    out.error(`create-solidgo: ${error.message}\n\n${usage}`);
    return 1;
  }
}
