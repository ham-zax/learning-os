/**
 * Learning from a public GitHub repository.
 *
 * The server keeps a bare copy at one commit and only ever reads text out of it. Nothing is checked out or run,
 * no login is used, and links, submodules and large files are left out. A lost copy is fetched again at the same commit.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { InputError } from "./input-error.js";

export type RepositoryRef = { repo: string; commit: string };
export type Page = { path: string; title: string; url: string; text?: string; cut?: boolean };
type Entry = { path: string; blob: string };

const MAX_FILE = 256 * 1024;
const MAX_COPIES = 30;
const DOCS = new Set([".md", ".mdx", ".rst", ".txt", ".adoc", ".ipynb"]);
const CODE = new Set((".ts .tsx .js .jsx .mjs .cjs .py .go .rs .java .kt .scala .rb .php .c .h .cc .cpp .hpp .cs .swift .m .sh .sql .r .jl .lua .ex .exs .erl .hs .clj " +
  ".html .css .scss .vue .svelte .proto .graphql .tf .yaml .yml .toml .json").split(" "));
const SKIP = /(^|\/)(node_modules|vendor|dist|build|target|\.git[^/]*|\.github|\.idea|\.vscode|__pycache__|__snapshots__)(\/|$)|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|.*\.min\.(js|css)|\.env[^/]*|_template\.md|CODE_OF_CONDUCT\.md|SECURITY\.md)$/iu;

export function repositoryName(value: string): string {
  const match = /^(?:https:\/\/)?(?:www\.)?github\.com\/([a-z0-9](?:[a-z0-9-]{0,38}))\/([a-z0-9_.-]{1,100}?)(?:\.git)?(?:[/?#].*)?$/iu.exec(value.trim());
  if (!match || /^\.+$/u.test(match[2]!)) throw new InputError("REPOSITORY_ADDRESS", "Give the address of a public GitHub repository, like https://github.com/owner/name.");
  return `${match[1]}/${match[2]}`;
}

function run(args: string[], options: { cwd?: string; input?: string; timeout: number; max: number; protocol?: string }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["--no-replace-objects", "--literal-pathspecs", ...args], {
      cwd: options.cwd, stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "true", GIT_OPTIONAL_LOCKS: "0", GIT_ALLOW_PROTOCOL: options.protocol ?? "", ...(options.protocol ? {} : { GIT_NO_LAZY_FETCH: "1" }) },
    });
    const parts: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeout);
    child.stdout.on("data", (part: Buffer) => { size += part.length; if (size > options.max) child.kill("SIGKILL"); else parts.push(part); });
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => { clearTimeout(timer); if (code === 0) resolve(Buffer.concat(parts)); else reject(new Error(`git ${args[0]} failed`)); });
  });
}

/** Notebook cells as plain text, without outputs. */
function notebook(text: string): string {
  try {
    const { cells } = JSON.parse(text) as { cells: { cell_type: string; source: string | string[] }[] };
    return cells.map(({ cell_type, source }) => {
      const body = Array.isArray(source) ? source.join("") : source;
      return cell_type === "code" ? "```\n" + body + "\n```" : body;
    }).join("\n\n");
  } catch { return ""; }
}

export function createRepositories(dataDir: string, addressOf: (repo: string) => string = (repo) => `https://github.com/${repo}.git`) {
  const root = join(dataDir, "sources");
  const folderOf = (repo: string) => join(root, `${repo.toLowerCase().replace("/", "--")}.git`);
  const urlOf = ({ repo, commit }: RepositoryRef, path: string) => `https://github.com/${repo}/blob/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const listings = new Map<string, Promise<Entry[]>>();

  async function has(folder: string, commit: string) {
    if (!existsSync(folder)) return false;
    try { return (await run(["cat-file", "-t", commit], { cwd: folder, timeout: 5000, max: 64 })).toString().trim() === "commit"; } catch { return false; }
  }

  /** Makes sure the copy is here. Without a commit it takes the newest one. */
  async function open(repo: string, commit?: string): Promise<RepositoryRef> {
    const address = addressOf(repo);
    const protocol = address.startsWith("https://") ? "https" : "file";
    const folder = folderOf(repo);
    if (commit && await has(folder, commit)) return { repo, commit };
    try {
      const wanted = commit ?? (await run(["ls-remote", address, "HEAD"], { timeout: 20_000, max: 4096, protocol })).toString().slice(0, 40);
      if (!/^[0-9a-f]{40}$/u.test(wanted)) throw new Error("No commit.");
      if (await has(folder, wanted)) return { repo, commit: wanted };
      mkdirSync(root, { recursive: true, mode: 0o700 });
      if (!existsSync(folder)) {
        if (readdirSync(root).length >= MAX_COPIES) throw new InputError("TOO_MANY_REPOSITORIES", "The server already keeps the most repositories it can.");
        await run(["init", "--quiet", "--bare", folder], { timeout: 5000, max: 4096 });
        await run(["remote", "add", "origin", address], { cwd: folder, timeout: 5000, max: 4096 });
      }
      await run(["fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", `--filter=blob:limit=${MAX_FILE}`, "origin", wanted],
        { cwd: folder, timeout: 50_000, max: 4096, protocol });
      if (!await has(folder, wanted)) throw new Error("No copy.");
      return { repo, commit: wanted };
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError("REPOSITORY_UNAVAILABLE", `Could not copy ${repo}. It may be private, misspelled, too large or offline. Nothing was saved.`);
    }
  }

  /** Text files at the commit, in path order. */
  function list(ref: RepositoryRef): Promise<Entry[]> {
    const key = `${ref.repo}@${ref.commit}`;
    let found = listings.get(key);
    if (!found) {
      found = run(["ls-tree", "-rz", "--full-tree", ref.commit], { cwd: folderOf(ref.repo), timeout: 10_000, max: 32 * 1024 * 1024 }).then((tree) =>
        tree.toString("utf8").split("\0").flatMap((record) => {
          const [, blob, path] = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/su.exec(record) ?? [];
          const kind = path ? extname(path).toLowerCase() : "";
          return blob && path && !SKIP.test(path) && (DOCS.has(kind) || CODE.has(kind)) ? [{ path, blob }] : [];
        }));
      found.catch(() => listings.delete(key));
      listings.set(key, found);
    }
    return found;
  }

  async function texts(ref: RepositoryRef, entries: readonly Entry[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (!entries.length) return result;
    const all = await run(["cat-file", "--batch"], { cwd: folderOf(ref.repo), input: entries.map(({ blob }) => blob).join("\n") + "\n", timeout: 15_000, max: 32 * 1024 * 1024 });
    let at = 0;
    for (const { path } of entries) {
      const end = all.indexOf(10, at);
      const size = / blob (\d+)$/u.exec(all.subarray(at, end).toString())?.[1];
      at = end + 1;
      if (size === undefined) continue; // Larger than the copy keeps.
      const body = all.subarray(at, at + Number(size));
      at += Number(size) + 1;
      if (body.length > MAX_FILE || body.includes(0)) continue;
      result.set(path, path.toLowerCase().endsWith(".ipynb") ? notebook(body.toString("utf8")) : body.toString("utf8"));
    }
    return result;
  }
  const titleOf = (path: string, text = "") => (DOCS.has(extname(path).toLowerCase()) && /^(?:---\n[\s\S]*?\n---\n)?\s*#\s+(.+)$/mu.exec(text)?.[1]?.replace(/[*_`]/gu, "").trim().slice(0, 100)) || path.split("/").at(-1)!;

  return {
    open, urlOf,
    /** Folders and page titles, small enough to plan from. */
    async overview(ref: RepositoryRef) {
      const entries = await list(ref);
      if (!entries.length) throw new InputError("NOTHING_TO_READ", "That repository has no text or code the server can read.");
      const docs = entries.filter(({ path }) => DOCS.has(extname(path).toLowerCase()));
      const text = await texts(ref, docs.slice(0, 500));
      const folders = new Map<string, Entry[]>();
      for (const entry of entries) {
        const folder = entry.path.includes("/") ? entry.path.split("/").slice(0, docs.length > entries.length / 2 ? 1 : 2).join("/").replace(/\/[^/]*\.[^/]*$/u, "") : "(top)";
        folders.set(folder, [...folders.get(folder) ?? [], entry]);
      }
      const each = Math.max(8, Math.floor(260 / folders.size));
      const readme = entries.find(({ path }) => /^readme\.(md|rst|txt|adoc)$/iu.test(path));
      return {
        mostly: docs.length > entries.length / 2 ? "notes" : "code", readableFiles: entries.length,
        readme: readme ? (text.get(readme.path) ?? (await texts(ref, [readme])).get(readme.path) ?? "").slice(0, 3500) : null,
        folders: [...folders].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 60).map(([folder, files]) => ({
          folder, files: files.length, pages: files.slice(0, Math.min(each, 70)).map(({ path }) => {
            const title = titleOf(path, text.get(path));
            return title === path.split("/").at(-1) ? path : `${path}: ${title}`;
          }),
        })),
      };
    },
    /** Paths that do not exist are an error, so a plan never points at an invented page. */
    async check(ref: RepositoryRef, paths: readonly string[]) {
      const known = new Set((await list(ref)).map(({ path }) => path));
      const missing = paths.filter((path) => !known.has(path));
      if (missing.length) {
        const close = [...known].filter((path) => missing.some((name) => path.split("/").at(-1) === name.split("/").at(-1))).slice(0, 5);
        throw new InputError("PAGE_NOT_FOUND", "Some pages are not in that repository. Use exact paths from the overview.", false, { missing, ...(close.length ? { close } : {}) });
      }
    },
    /** The files themselves, or the files of a folder. The space is shared, so a long one is cut and marked. */
    async read(ref: RepositoryRef, paths: readonly string[], space: number): Promise<Page[]> {
      const entries = await list(ref);
      const files = paths.flatMap((path) => entries.find((entry) => entry.path === path) ?? []);
      const text = await texts(ref, files);
      const pages: Page[] = [];
      let left = space;
      files.forEach(({ path }, index) => {
        const body = text.get(path);
        const part = Math.floor(left / (files.length - index));
        const shown = body?.slice(0, part);
        left -= shown?.length ?? 0;
        pages.push({ path, title: titleOf(path, body), url: urlOf(ref, path), ...(shown ? { text: shown } : {}), ...(shown && shown.length < body!.length ? { cut: true } : {}) });
      });
      return pages;
    },
    async inFolder(ref: RepositoryRef, folder: string): Promise<string[]> {
      const start = folder.replace(/\/+$/u, "") + "/";
      return (await list(ref)).map(({ path }) => path).filter((path) => path.startsWith(start)).slice(0, 200);
    },
  };
}
