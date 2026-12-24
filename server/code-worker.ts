import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type TypeScript from 'typescript-js';

/**
 * Reads code without running any: finds mistakes in it, or puts a program and
 * everything it imports together for the browser. It has a thread of its own
 * so that code that takes forever to read can be stopped.
 *
 * The working folder's files come with the request; this thread reads nothing
 * from it. From the disk it reads only the libraries and the compiler's own
 * files. It imports none of the app's modules, so that Node.js can start it
 * from source as well.
 */

const ts = createRequire(import.meta.url)('typescript-js') as typeof TypeScript;

export interface LibraryMap { dir: string; listed: Record<string, string>; types: Record<string, string>; packages: Record<string, { deps: Record<string, string> }> }
export interface CodeFile { path: string; content: string }
export interface Problem { path: string; line: number; column: number; message: string }

export type CodeTask =
  | { kind: 'check'; files: CodeFile[]; only: string[]; libraries: LibraryMap }
  | { kind: 'bundle'; files: CodeFile[]; entry: string; libraries: LibraryMap };

export interface Module { code: string; deps: Record<string, string>; map?: string; json?: boolean }
export interface Bundle { entry: string; modules: Record<string, Module> }

const lineOf = (text: string, at: number) => {
  const before = text.slice(0, at).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1 };
};

// ---- checking ----

const WORK = '/work/';
const STORE = '/store/';

/**
 * Libraries appear to the compiler as an ordinary node_modules folder: those on
 * the list next to the project, and inside each one what that one needs.
 */
function libraryFile(file: string, libraries: LibraryMap): { real: string; canonical: string } | null {
  let folder: string | undefined;
  let rest: string;
  if (file.startsWith(STORE)) {
    [folder, rest] = split(file.slice(STORE.length));
  } else if (file.startsWith(`${WORK}node_modules/`)) {
    const [name, after] = packageOf(file.slice(WORK.length + 'node_modules/'.length));
    folder = libraries.listed[name];
    if (name.startsWith('@types/')) {
      const plain = name.slice(7);
      folder ??= libraries.types[plain.includes('__') ? `@${plain.replace('__', '/')}` : plain];
    }
    rest = after;
  } else return null;
  while (folder && rest.startsWith('node_modules/')) {
    const [name, after] = packageOf(rest.slice('node_modules/'.length));
    folder = libraries.packages[folder]?.deps[name];
    rest = after;
  }
  if (!folder || !libraries.packages[folder]) return null;
  const real = inside(path.join(libraries.dir, folder), rest);
  return real === null ? null : { real, canonical: `${STORE}${folder}${rest ? `/${rest}` : ''}` };
}

const split = (text: string): [string, string] => { const at = text.indexOf('/'); return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)]; };
/** "@scope/name/file" to "@scope/name" and "file". */
function packageOf(text: string): [string, string] {
  const [first, rest] = split(text);
  if (!first.startsWith('@')) return [first, rest];
  const [second, after] = split(rest);
  return [`${first}/${second}`, after];
}
/** A package's own files say where its others are, and must not lead out of its folder. */
function inside(root: string, file: string): string | null {
  const full = path.resolve(root, file);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}
const isFile = (file: string | null | undefined): file is string => { try { return !!file && fs.statSync(file).isFile(); } catch { return false; } };

/** In plain JavaScript only what is wrong in every reading of the code: names, imports and constants. */
const JS_CODES = new Set([2304, 2307, 2552, 2588, 2613, 2614]);
/** Missing type descriptions are nobody's mistake here. */
const NEVER = new Set([2580, 2591, 7016, 7026, 2875, 2503]);
const MAX_PROBLEMS = 60;

function check(task: Extract<CodeTask, { kind: 'check' }>): { problems: Problem[]; more: number } {
  const files = new Map(task.files.map((file) => [WORK + file.path, file.content]));
  // What run_code gives programs besides what browsers have. Outside the working folder, so that it is no file of theirs.
  const GIVEN = '/given.d.ts';
  files.set(GIVEN, 'declare function saveFile(name: string, data: string | Blob | BufferSource): Promise<void>;');
  const problems: Problem[] = [];
  const only = new Set(task.only);
  for (const file of task.files) {
    if (!only.has(file.path) || !/\.json$/i.test(file.path)) continue;
    const parsed = ts.parseConfigFileTextToJson(file.path, file.content);
    // Comments are allowed where the tools that read the file allow them.
    const lenient = /(^|\/)(tsconfig|jsconfig)[^/]*\.json$/i.test(file.path);
    if (lenient && !parsed.error) continue;
    try { JSON.parse(file.content); } catch (error) {
      const text = (error as Error).message;
      const at = /position (\d+)/.exec(text);
      const spot = at ? lineOf(file.content, Number(at[1])) : lineOf(file.content, parsed.error?.start ?? file.content.length);
      problems.push({ path: file.path, ...spot, message: text.replace(/ in JSON at position.*$/s, '') });
    }
  }

  const code = task.files.filter((file) => /\.[cm]?[jt]sx?$/i.test(file.path));
  if (!code.some((file) => only.has(file.path))) return { problems, more: 0 };
  const config = task.files.find((file) => file.path === 'tsconfig.json');
  const theirs = config ? ts.convertCompilerOptionsFromJson((ts.parseConfigFileTextToJson('tsconfig.json', config.content).config as { compilerOptions?: object } | undefined)?.compilerOptions ?? {}, WORK).options : {};
  // Options about output, or that need other files, have no meaning here.
  for (const name of ['outDir', 'outFile', 'rootDir', 'rootDirs', 'types', 'typeRoots', 'plugins', 'incremental', 'composite', 'tsBuildInfoFile', 'declaration', 'declarationMap', 'emitDeclarationOnly', 'noLib', 'libReplacement']) delete theirs[name];
  const options: TypeScript.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX, strict: true, esModuleInterop: true, resolveJsonModule: true, allowImportingTsExtensions: true,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    ...theirs, noEmit: true, allowJs: true, checkJs: true, skipLibCheck: true, types: [],
  };
  // The compiler writes every path with forward slashes, on Windows as well.
  const own = path.dirname(createRequire(import.meta.url).resolve('typescript-js')).split(path.sep).join('/');
  const real = (file: string): string | null => (file.startsWith(own) ? file : libraryFile(file, task.libraries)?.real ?? null);
  const read = (file: string) => {
    const text = files.get(file);
    if (text !== undefined) return text;
    const at = real(file);
    return isFile(at) ? fs.readFileSync(at, 'utf8') : undefined;
  };
  const host: TypeScript.CompilerHost = {
    fileExists: (file) => files.has(file) || isFile(real(file)),
    readFile: read,
    directoryExists: (dir) => {
      const at = dir.replace(/\/?$/, '/');
      if (dir === '/work' || dir === '/work/node_modules' || dir === '/work/node_modules/@types' || [...files.keys()].some((file) => file.startsWith(at))) return true;
      if (/\/node_modules(\/@[^/]+)?$/.test(dir)) return dir.startsWith(STORE) || dir.startsWith(WORK);
      const found = real(dir);
      try { return !!found && fs.statSync(found).isDirectory(); } catch { return false; }
    },
    realpath: (file) => libraryFile(file, task.libraries)?.canonical ?? file,
    getSourceFile: (file, version) => { const text = read(file); return text === undefined ? undefined : ts.createSourceFile(file, text, version, true); },
    getDefaultLibFileName: (given) => `${own}/${ts.getDefaultLibFileName(given)}`,
    getDefaultLibLocation: () => own,
    getCurrentDirectory: () => '/work',
    getCanonicalFileName: (file) => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    writeFile: () => undefined,
  };
  const program = ts.createProgram({ rootNames: [GIVEN, ...code.map((file) => WORK + file.path)], options, host });
  let more = 0;
  for (const file of code) {
    if (!only.has(file.path)) continue;
    const source = program.getSourceFile(WORK + file.path);
    if (!source) continue;
    const syntax = program.getSyntacticDiagnostics(source);
    const plain = /\.[cm]?jsx?$/i.test(file.path);
    const meaning = syntax.length ? [] : program.getSemanticDiagnostics(source).filter((found) => !NEVER.has(found.code) && (!plain || JS_CODES.has(found.code))
      && !(found.code === 2307 && /'node:/.test(ts.flattenDiagnosticMessageText(found.messageText, ' '))));
    for (const found of [...syntax, ...meaning]) {
      if (problems.length >= MAX_PROBLEMS) { more += 1; continue; }
      problems.push({ path: file.path, ...lineOf(file.content, found.start ?? 0), message: ts.flattenDiagnosticMessageText(found.messageText, ' ').replaceAll(WORK, '').slice(0, 600) });
    }
  }
  return { problems, more };
}

// ---- putting a program together ----

const ENDINGS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.json', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs', '/index.cjs', '/index.json'];

/** TypeScript projects import "./x.js" and mean "./x.ts". */
const spellings = (file: string) => [...ENDINGS.map((ending) => file + ending), ...(/\.[cm]?jsx?$/.test(file) ? [file.replace(/js(x?)$/, 'ts$1'), file.replace(/js$/, 'tsx')] : [])];

/** The file an "exports" entry gives for what is imported, as a path inside the package. */
function exported(target: unknown, star: string, conditions: string[]): string | null {
  if (typeof target === 'string') return target.replaceAll('*', star);
  if (Array.isArray(target)) return target.map((entry) => exported(entry, star, conditions)).find((entry) => entry !== null) ?? null;
  if (!target || typeof target !== 'object') return null;
  for (const [condition, value] of Object.entries(target)) {
    if (condition !== 'default' && !conditions.includes(condition)) continue;
    const found = exported(value, star, conditions);
    if (found !== null) return found;
  }
  return null;
}

function lookUp(map: Record<string, unknown>, wanted: string, conditions: string[]): string | null {
  if (wanted in map && !wanted.includes('*')) return exported(map[wanted], '', conditions);
  const patterns = Object.keys(map).filter((key) => {
    const [before, after] = key.split('*') as [string, string | undefined];
    return after !== undefined && wanted.startsWith(before) && wanted.endsWith(after) && wanted.length >= before.length + after.length;
  }).sort((a, b) => b.indexOf('*') - a.indexOf('*'));
  const key = patterns[0];
  if (key === undefined) return null;
  const [before, after] = key.split('*') as [string, string];
  return exported(map[key], wanted.slice(before.length, wanted.length - after.length), conditions);
}

function bundle(task: Extract<CodeTask, { kind: 'bundle' }>): Bundle {
  const files = new Map(task.files.map((file) => [file.path, file.content]));
  const { libraries } = task;
  const modules: Record<string, Module> = {};
  const manifests = new Map<string, any>();
  const manifest = (folder: string) => {
    if (!manifests.has(folder)) manifests.set(folder, JSON.parse(fs.readFileSync(path.join(libraries.dir, folder, 'package.json'), 'utf8')));
    return manifests.get(folder);
  };
  const LIB = 'lib:';
  /** Stands in for what a package says browsers should do without. */
  const NOTHING = `${LIB}nothing`;
  /** What a package gives browsers in place of one of its files or of another package; undefined if it says nothing about it. */
  const instead = (folder: string, wanted: string): string | false | undefined => {
    const map = manifest(folder).browser;
    if (!map || typeof map !== 'object') return undefined;
    const given = [wanted, `${wanted}.js`, `${wanted}/index.js`].map((name) => map[name]).find((entry) => entry !== undefined);
    return typeof given === 'string' || given === false ? given : undefined;
  };
  /** A file of a package, as a module id. */
  const at = (folder: string, file: string, replaced = false): string | null => {
    const root = path.join(libraries.dir, folder);
    for (const candidate of spellings(file.replace(/\/$/, ''))) {
      const full = inside(root, candidate);
      if (!isFile(full)) continue;
      const found = path.relative(root, full).split(path.sep).join('/');
      const other = replaced ? undefined : instead(folder, `./${found}`) ?? instead(folder, found);
      return other === false ? NOTHING : other !== undefined ? at(folder, other, true) : `${LIB}${folder}/${found}`;
    }
    return null;
  };
  const fromPackage = (folder: string, sub: string, conditions: string[]): string | null => {
    const about = manifest(folder);
    const map = about.exports;
    if (map !== undefined && map !== null) {
      const whole = typeof map === 'string' || Array.isArray(map) || !Object.keys(map).some((key) => key.startsWith('.')) ? { '.': map } : map;
      const target = lookUp(whole, sub ? `./${sub}` : '.', conditions);
      return target === null ? null : at(folder, target);
    }
    if (sub) return at(folder, sub);
    const main = (typeof about.browser === 'string' && about.browser) || (conditions.includes('import') && about.module) || about.main || 'index.js';
    return at(folder, String(main)) ?? at(folder, `${String(main)}/index`) ?? at(folder, 'index');
  };
  const resolve = (from: string, wanted: string, conditions: string[]): string | null => {
    const name = wanted.replace(/^node:/, '');
    const relative = /^\.\.?(\/|$)/.test(wanted);
    if (from.startsWith(LIB)) {
      const [folder, file] = split(from.slice(LIB.length));
      if (relative) return at(folder, path.posix.join(path.posix.dirname(file), wanted));
      const about = manifest(folder);
      if (wanted.startsWith('#')) {
        const target = lookUp(about.imports ?? {}, wanted, conditions);
        return target === null ? null : target.startsWith('.') ? at(folder, target) : resolve(from, target, conditions);
      }
      const other = instead(folder, wanted);
      if (other === false) return NOTHING;
      if (other?.startsWith('.')) return at(folder, other, true);
      const [name, sub] = packageOf(other ?? wanted);
      const needed = name === about.name ? folder : libraries.packages[folder]?.deps[name] ?? libraries.listed[name];
      return needed ? fromPackage(needed, sub, conditions) : null;
    }
    if (relative || wanted.startsWith('/')) {
      const file = relative ? path.posix.join(path.posix.dirname(from), wanted) : wanted.slice(1);
      return spellings(path.posix.normalize(file).replace(/\/$/, '')).find((candidate) => files.has(candidate)) ?? null;
    }
    const [plain, sub] = packageOf(name);
    const listed = wanted.startsWith('node:') ? undefined : libraries.listed[plain];
    return listed ? fromPackage(listed, sub, conditions) : null;
  };

  const importMeta: TypeScript.TransformerFactory<TypeScript.SourceFile> = (context) => (source) => {
    const visit = (node: TypeScript.Node): TypeScript.Node => (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword ? ts.factory.createIdentifier('__meta') : ts.visitEachChild(node, visit, context));
    return ts.visitNode(source, visit) as TypeScript.SourceFile;
  };

  const queue = [task.entry];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (modules[id]) continue;
    if (id === NOTHING) {
      modules[id] = { code: '{}', deps: {}, json: true };
      continue;
    }
    const library = id.startsWith(LIB);
    const text = library ? fs.readFileSync(path.join(libraries.dir, id.slice(LIB.length)), 'utf8') : files.get(id)!;
    if (/\.json$/i.test(id)) {
      modules[id] = { code: text, deps: {}, json: true };
      continue;
    }
    const isModule = /\.[cm]?tsx?$|\.jsx$|\.mjs$/i.test(id) || /^\s*(import|export)\b|\bimport\s*[({.]|[;}]\s*(import|export)\b/m.test(text);
    const module: Module = { code: text, deps: {} };
    if (isModule) {
      const made = ts.transpileModule(text, {
        // The name tells the compiler what language it is; the folder is only for source maps.
        fileName: path.posix.basename(id).replace(/\.[cm]([jt])s$/, '.$1s'),
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX, allowJs: true, sourceMap: !library, ignoreDeprecations: '6.0' },
        transformers: { before: [importMeta] },
      });
      module.code = made.outputText.replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n');
      if (made.sourceMapText) module.map = made.sourceMapText;
    }
    const conditions = ['browser', isModule ? 'import' : 'require', 'module', 'development'];
    if (!isModule) conditions.splice(2, 1);
    for (const { fileName: wanted } of ts.preProcessFile(module.code, true, true).importedFiles) {
      const found = resolve(id, wanted, conditions);
      // What is not found is reported when, and only if, the program gets there.
      if (found) { module.deps[wanted] = found; queue.push(found); }
    }
    modules[id] = module;
  }
  return { entry: task.entry, modules };
}

const task = workerData as CodeTask;
parentPort!.postMessage(task.kind === 'check' ? check(task) : bundle(task));
