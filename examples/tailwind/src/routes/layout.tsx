import { call, defineRoute } from "@lunarhue/gosolid";
import { Head, Link, type DocumentProps } from "@lunarhue/gosolid/router";
// The stylesheet is imported for its side effect: Tailwind on every page.
// The production build links the hashed stylesheet, and the dev server
// links /src/app.css?direct.
// oxlint-disable-next-line import/no-unassigned-import
import "../app.css";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  // Loaded with the first page, then kept: moving between pages asks /_data
  // to skip this layout.
  data: {
    workspace: call("workspace.info", {}),
  },
});

const nav = "rounded-md px-3 py-1.5 text-sm font-medium transition-colors";
const idle = "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100";
const active = "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900";

// The <html> around every page, rendered on the server only. The app
// hydrates inside the <div id="app"> that props.children holds, so this
// markup can't drift from what the browser expects.
export function Document(props: DocumentProps) {
  return (
    <html lang="en" class="bg-zinc-50 dark:bg-zinc-950">
      <head>
        <Head />
      </head>
      <body>{props.children}</body>
    </html>
  );
}

export default function RootLayout(props: LayoutProps) {
  const workspace = () => props.data.workspace.data();
  return (
    <div class="min-h-screen bg-zinc-50 font-sans text-zinc-900 antialiased dark:bg-zinc-950 dark:text-zinc-100">
      <header class="border-b border-zinc-200 bg-white/80 backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/80">
        <div class="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
          <Link to="/" class="flex items-center gap-2 font-semibold tracking-tight">
            <span class="grid size-7 place-items-center rounded-md bg-brand-600 text-sm text-white">A</span>
            <span class="workspace-name">{workspace()?.name ?? "Workspace"}</span>
          </Link>
          <nav class="flex gap-1">
            <Link to="/" class={nav} activeClass={active} inactiveClass={idle} activeOptions={{ exact: true }}>
              Overview
            </Link>
            <Link to="/items" class={nav} activeClass={active} inactiveClass={idle}>
              Projects
            </Link>
          </nav>
          <p class="ml-auto text-xs text-zinc-500 dark:text-zinc-400">
            {workspace()?.plan} plan · {workspace()?.region}
          </p>
        </div>
      </header>
      <main class="mx-auto max-w-5xl px-4 py-10 sm:px-6">{props.children}</main>
    </div>
  );
}
