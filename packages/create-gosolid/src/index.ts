// `create-gosolid [dir]`: writes a new GoSolid app into <dir>. The `bun
// create @lunarhue/gosolid` and `npm create @lunarhue/gosolid` commands run
// it. Given a folder, it uses the flags and defaults and never prompts. Run
// on a terminal without one, it asks for each setting the flags left out.
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  addonNames,
  addons,
  goModule,
  layoutFor,
  packageManagers,
  runCommand,
  templateFiles,
  templateShapes,
  topologies,
  type AddonName,
  type PackageManager,
  type TemplateOptions,
  type TemplateShape,
  type Topology,
} from "./templates.js";

export {
  addonFiles,
  addonNames,
  addons,
  air,
  layoutFor,
  monorepoScripts,
  packageManagers,
  tailwind,
  templateFiles,
  templateShapes,
  topologies,
  versions,
  type Addon,
  type AddonContext,
  type AddonName,
  type PackageManager,
  type TargetLayout,
  type TemplateOptions,
  type TemplateShape,
  type Topology,
} from "./templates.js";

/** The settings for a new app. Each one left out gets its default. */
export interface CreateOptions {
  /** The folder to create, relative to the working directory or absolute. */
  readonly dir: string;
  /** The Go module path. Defaults to the folder's name. */
  readonly module?: string | undefined;
  /** Defaults to `base`. */
  readonly template?: TemplateShape | undefined;
  /** Defaults to `all-in-one`. */
  readonly topology?: Topology | undefined;
  /** Defaults to the one running the command. */
  readonly pm?: PackageManager | undefined;
  /** Keep routes/ in src/. Defaults to true. */
  readonly srcDir?: boolean | undefined;
  readonly addons?: readonly AddonName[] | undefined;
  /** Write into a folder that already has files in it. */
  readonly force?: boolean | undefined;
}

/** What the command line asked for. Anything left out is undefined. */
export interface ParsedArgs extends Omit<CreateOptions, "dir"> {
  readonly dir?: string | undefined;
  /** Take the defaults for whatever the flags leave out, without prompting. */
  readonly yes?: boolean | undefined;
}

/** An error whose message is meant for the person at the terminal. */
export class CreateError extends Error {
  override readonly name = "CreateError";
}

export const usage = `Usage: create-gosolid [dir] [options]

Creates a GoSolid app in <dir>. Without <dir>, on a terminal, it asks for
each setting.

  --template <name>  base (one app) or monorepo (apps/web, apps/api and
                     packages/ui); default base
  --topology <name>  all-in-one (pages and API from one Go server) or
                     split-api (the web server calls an API at API_URL;
                     in a monorepo, apps/api on :8081); default all-in-one
  --pm <name>        bun, pnpm or npm; default: the one running this
  --no-src           put routes/ in the app folder, not src/
  --module <path>    Go module path for go.mod (default: the folder's name)
  --tailwind         add Tailwind CSS
  --air              run the API under air for live reload (monorepo split-api)
  -y, --yes          take the defaults for anything not given, without asking
  --force            write into <dir> even if it has files in it
  -h, --help         show this help
`;

function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  const found = allowed.find((name) => name === value);
  if (found === undefined) throw new CreateError(`${flag} must be ${allowed.join(", ")}, not "${value}"`);
  return found;
}

/** Parses the arguments after the command name. Returns undefined for --help. */
export function parseArgs(argv: readonly string[]): ParsedArgs | undefined {
  let dir: string | undefined;
  let module: string | undefined;
  let template: TemplateShape | undefined;
  let topology: Topology | undefined;
  let pm: PackageManager | undefined;
  let srcDir: boolean | undefined;
  let chosen: AddonName[] | undefined;
  let force = false;
  let yes = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const eq = arg.indexOf("=");
    const flag = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    const value = (): string => {
      const v = flag === arg ? argv[++i] : arg.slice(eq + 1);
      if (v === undefined || v === "" || (flag === arg && v.startsWith("-"))) throw new CreateError(`${flag} needs a value`);
      return v;
    };
    if (flag === "-h" || flag === "--help") return undefined;
    const addon = addonNames.find((name) => flag === `--${name}`);
    if (addon !== undefined) chosen = [...(chosen ?? []), addon];
    else if (flag === "--no-src") srcDir = false;
    else if (flag === "--src") srcDir = true;
    else if (flag === "--force") force = true;
    else if (flag === "-y" || flag === "--yes") yes = true;
    else if (flag === "--module") module = value();
    else if (flag === "--template") template = oneOf(flag, value(), templateShapes);
    else if (flag === "--topology") topology = oneOf(flag, value(), topologies);
    else if (flag === "--pm") pm = oneOf(flag, value(), packageManagers);
    else if (arg.startsWith("-")) throw new CreateError(`unknown option ${arg}`);
    else if (dir === undefined) dir = arg;
    else throw new CreateError(`unexpected argument ${arg}: give one folder`);
  }
  return { dir, module, template, topology, pm, srcDir, addons: chosen, force, yes };
}

// A name npm accepts for an unscoped package, which also works as a Go
// module path, a binary name and an npm scope.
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

/**
 * The package manager running the command, from the user agent it sets:
 * `bun/1.3.0 ...`, `pnpm/10.0.0 ...` or `npm/11.0.0 ...`. Bun otherwise.
 */
export function detectPackageManager(userAgent: string | undefined = process.env["npm_config_user_agent"]): PackageManager {
  const name = userAgent?.split("/", 1)[0];
  return name === "pnpm" || name === "npm" ? name : "bun";
}

/** Whether `dir` has files in it. Throws if it is a file. */
function hasFiles(dir: string, shown: string): boolean {
  if (!existsSync(dir)) return false;
  if (!statSync(dir).isDirectory()) throw new CreateError(`${shown} exists and isn't a folder`);
  return readdirSync(dir).length > 0;
}

/** The full settings for `options`, with every default filled in. */
export function resolveOptions(options: CreateOptions, cwd: string = process.cwd(), userAgent?: string): TemplateOptions {
  const name = appNameOf(resolve(cwd, options.dir));
  const settings: TemplateOptions = {
    name,
    module: checkModule(options.module ?? name),
    template: options.template ?? "base",
    topology: options.topology ?? "all-in-one",
    pm: options.pm ?? detectPackageManager(userAgent),
    srcDir: options.srcDir ?? true,
    addons: [...new Set(options.addons ?? [])],
  };
  const layout = layoutFor(settings.template, settings.srcDir, settings.topology);
  for (const addon of settings.addons) {
    const why = addons[addon].unsupported?.(layout);
    if (why !== undefined) throw new CreateError(`--${addon}: ${why}`);
  }
  return settings;
}

/** Writes the app and returns the files it wrote, relative to its folder. */
export function createApp(options: CreateOptions, cwd: string = process.cwd(), userAgent?: string): string[] {
  const dir = resolve(cwd, options.dir);
  const settings = resolveOptions(options, cwd, userAgent);
  if (hasFiles(dir, options.dir) && options.force !== true) {
    throw new CreateError(`${options.dir} isn't empty: pick a new folder, or pass --force to write into it`);
  }
  const files = templateFiles(settings);
  for (const [path, content] of files) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return [...files.keys()];
}

/** The message of the CreateError `check` throws, for a prompt's validate. */
function errorOf(check: () => unknown): string | undefined {
  try {
    check();
    return undefined;
  } catch (error) {
    if (error instanceof CreateError) return error.message;
    throw error;
  }
}

/** Asks for each setting the flags left out. Returns undefined if the person cancels. */
export async function promptOptions(args: ParsedArgs, cwd: string, userAgent?: string): Promise<CreateOptions | undefined> {
  const p = await import("@clack/prompts");
  const answer = <T>(value: T): Exclude<T, symbol> => {
    if (p.isCancel(value)) throw cancelled;
    // isCancel narrows away clack's cancel symbol, the only symbol a prompt returns.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return value as Exclude<T, symbol>;
  };
  p.intro("create-gosolid");
  try {
    const dir =
      args.dir ??
      answer(
        await p.text({
          message: "Where should the app go?",
          placeholder: "my-app",
          defaultValue: "my-app",
          validate: (value) => errorOf(() => appNameOf(resolve(cwd, value === undefined || value === "" ? "my-app" : value))),
        }),
      );
    let force = args.force;
    if (force !== true && hasFiles(resolve(cwd, dir), dir)) {
      force = answer(await p.confirm({ message: `${dir} isn't empty. Write into it anyway?`, initialValue: false }));
      if (!force) throw cancelled;
    }
    const pm =
      args.pm ??
      answer(
        await p.select<PackageManager>({
          message: "Package manager",
          initialValue: detectPackageManager(userAgent),
          options: packageManagers.map((value) => ({ value, label: value })),
        }),
      );
    const template =
      args.template ??
      answer(
        await p.select<TemplateShape>({
          message: "Template",
          initialValue: "base",
          options: [
            { value: "base", label: "base", hint: "one Go + Solid app" },
            { value: "monorepo", label: "monorepo", hint: "apps/web, apps/api and a shared packages/ui" },
          ],
        }),
      );
    const topology =
      args.topology ??
      answer(
        await p.select<Topology>({
          message: "Server topology",
          initialValue: "all-in-one",
          options: [
            { value: "all-in-one", label: "all-in-one", hint: template === "monorepo" ? "apps/api serves the API and the pages on one port" : "one Go server" },
            {
              value: "split-api",
              label: "split-api",
              hint: template === "monorepo" ? "apps/api on :8081, apps/web calls it at API_URL" : "the web server calls your API at API_URL",
            },
          ],
        }),
      );
    const srcDir = args.srcDir ?? answer(await p.confirm({ message: "Keep routes/ in a src/ folder?", initialValue: true }));
    const name = basename(resolve(cwd, dir));
    const module =
      args.module ??
      answer(
        await p.text({
          message: "Go module path",
          placeholder: name,
          defaultValue: name,
          validate: (value) => (value === undefined || value === "" ? undefined : errorOf(() => checkModule(value))),
        }),
      );
    // Only the add-ons that fit the app's layout.
    const layout = layoutFor(template, srcDir, topology);
    const offered = addonNames.filter((value) => addons[value].unsupported?.(layout) === undefined);
    const chosen =
      args.addons ??
      answer(
        await p.multiselect<AddonName>({
          message: "Add-ons",
          required: false,
          options: offered.map((value) => ({ value, label: addons[value].label, ...(addons[value].hint === undefined ? {} : { hint: addons[value].hint }) })),
        }),
      );
    return { dir, module, template, topology, pm, srcDir, addons: chosen, force };
  } catch (error) {
    if (error !== cancelled) throw error;
    p.cancel("Cancelled.");
    return undefined;
  }
}

const cancelled = Symbol("cancelled");

/** Where `main` writes. */
export interface Output {
  log(message: string): void;
  error(message: string): void;
}

/** How `main` runs. Each field defaults to the real process's. */
export interface MainOptions {
  readonly out?: Output;
  readonly cwd?: string;
  /** Whether it may prompt: stdin and stdout are a terminal. */
  readonly interactive?: boolean;
  /** `npm_config_user_agent`, which names the package manager. */
  readonly userAgent?: string | undefined;
}

/** What to run after creating the app. */
export function nextSteps(options: CreateOptions, settings: TemplateOptions): string {
  const run = runCommand(settings.pm);
  return [
    `cd ${options.dir}`,
    // The /... adds the go.sum entries of the SDK's own dependencies too.
    `go get ${goModule}/...@latest`,
    ...(settings.addons.includes("air") ? ["go install github.com/air-verse/air@latest"] : []),
    `${settings.pm} install`,
    `${run} dev`,
  ]
    .map((line) => `  ${line}`)
    .join("\n");
}

/** Runs the command and returns its exit code. */
export async function main(argv: readonly string[], options: MainOptions = {}): Promise<number> {
  const out = options.out ?? console;
  const cwd = options.cwd ?? process.cwd();
  const interactive = options.interactive ?? (process.stdin.isTTY && process.stdout.isTTY);
  const userAgent = "userAgent" in options ? options.userAgent : process.env["npm_config_user_agent"];
  try {
    const args = parseArgs(argv);
    if (args === undefined) {
      out.log(usage);
      return 0;
    }
    let create: CreateOptions;
    if (args.dir === undefined) {
      if (!interactive || args.yes === true) throw new CreateError("give the folder to create the app in");
      const answered = await promptOptions(args, cwd, userAgent);
      if (answered === undefined) return 1;
      create = answered;
    } else {
      create = { ...args, dir: args.dir };
    }
    const settings = resolveOptions(create, cwd, userAgent);
    createApp(create, cwd, userAgent);
    const extras = settings.addons.map((name) => addons[name].label);
    out.log(`Created ${create.dir} (${settings.template}, ${settings.topology}${extras.length > 0 ? ` with ${extras.join(", ")}` : ""}). Next:

${nextSteps(create, settings)}
`);
    return 0;
  } catch (error) {
    if (!(error instanceof CreateError)) throw error;
    out.error(`create-gosolid: ${error.message}\n\n${usage}`);
    return 1;
  }
}
