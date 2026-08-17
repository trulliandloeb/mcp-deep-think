import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "path";
import { randomUUID } from "crypto";

export const SAFE_LOGICAL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function assertSafeLogicalName(name: string, label: string): void {
  if (!SAFE_LOGICAL_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid ${label} name '${name}'. Use 1-64 ASCII letters, numbers, '_' or '-', starting with a letter or number.`);
  }
}

export function assertPathContained(baseDirectory: string, targetPath: string): void {
  const base = resolve(baseDirectory);
  const target = resolve(targetPath);
  const rel = relative(base, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Path escapes storage directory: ${target}`);
  }
}

function existingComponents(targetPath: string): string[] {
  const absolute = resolve(targetPath);
  const root = parse(absolute).root;
  const components: string[] = [];
  let current = root;
  for (const part of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (!existsSync(current)) break;
    components.push(current);
  }
  return components;
}

export function assertNoSymbolicLinks(targetPath: string): void {
  for (const component of existingComponents(targetPath)) {
    if (lstatSync(component).isSymbolicLink()) {
      throw new Error(`Refusing symbolic link in storage path: ${component}`);
    }
  }
}

export function ensurePrivateDirectory(directory: string): void {
  const absolute = resolve(directory);
  assertNoSymbolicLinks(dirname(absolute));
  if (!existsSync(absolute)) {
    mkdirSync(absolute, { recursive: true, mode: 0o700 });
  }
  assertNoSymbolicLinks(absolute);
  if (!lstatSync(absolute).isDirectory()) {
    throw new Error(`Storage path is not a directory: ${absolute}`);
  }
  if (process.platform !== "win32") {
    chmodSync(absolute, 0o700);
  }
}

export function readUtf8FileNoFollow(baseDirectory: string, targetPath: string): string | null {
  const base = resolve(baseDirectory);
  const target = resolve(targetPath);
  assertPathContained(base, target);
  if (!existsSync(target)) return null;
  assertNoSymbolicLinks(target);
  if (!lstatSync(target).isFile()) {
    throw new Error(`Storage target is not a regular file: ${target}`);
  }
  return readFileSync(target, "utf-8");
}

export function atomicWriteJson(baseDirectory: string, targetPath: string, value: unknown): void {
  const base = resolve(baseDirectory);
  const target = resolve(targetPath);
  assertPathContained(base, target);
  ensurePrivateDirectory(base);
  assertNoSymbolicLinks(target);

  const temporary = join(base, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  try {
    assertNoSymbolicLinks(target);
    renameSync(temporary, target);
    if (process.platform !== "win32") {
      chmodSync(target, 0o600);
    }
    try {
      const dirFd = openSync(base, "r");
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      // Directory fsync is not available on every supported platform/filesystem.
    }
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
