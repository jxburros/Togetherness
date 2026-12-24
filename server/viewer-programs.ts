/**
 * What runs around agents' programs, inside the locked-down browser. Kept as
 * text because build tools may rewrite a function in ways that only work here.
 * Each gives back { error, written? }, and prints with console.log, which the
 * app listens to.
 */

/** A program may print without end; past this the app would only throw it away. */
const MAX_PRINTED = 2_000_000;

const PRINT = `
  const raw = console.log.bind(console);
  let printed = 0;
  const print = (text) => {
    if (printed > ${MAX_PRINTED}) return;
    printed += text.length;
    raw(printed > ${MAX_PRINTED} ? '(it printed more than is kept)' : text);
  };`;

export const RUN_JAVASCRIPT = `(async () => {
  ${PRINT}
  const job = await (await fetch('/.app/job')).json();

  const show = (value, depth = 0, seen = []) => {
    if (typeof value === 'string') return depth ? JSON.stringify(value) : value;
    if (typeof value === 'bigint') return value + 'n';
    if (typeof value === 'function') return '[' + (/^class\\b/.test(Function.prototype.toString.call(value)) ? 'class' : 'function') + (value.name ? ' ' + value.name : '') + ']';
    if (value === null || typeof value !== 'object') return Object.is(value, -0) ? '-0' : String(value);
    if (seen.includes(value)) return '[circular]';
    try {
      if (value instanceof Error) return value.stack && value.stack.includes(value.message) ? value.stack : String(value);
      if (value instanceof Date) return isNaN(value) ? 'Invalid Date' : value.toISOString();
      if (value instanceof RegExp) return String(value);
      if (value instanceof Node) return value.outerHTML ? value.outerHTML.slice(0, 1000) : String(value.nodeValue || value.nodeName);
      const inner = [...seen, value];
      const more = (all, most) => (all > most ? ['... ' + (all - most) + ' more'] : []);
      const name = value.constructor && value.constructor.name;
      if (depth > 4) return Array.isArray(value) ? '[array]' : '[' + (name || 'object') + ']';
      const wrap = (open, parts, close) => {
        const line = parts.join(', ');
        if (!parts.length) return open + close;
        return line.length < 100 && !line.includes('\\n') ? open + ' ' + line + ' ' + close : open + '\\n' + parts.map((part) => '  ' + part.replaceAll('\\n', '\\n  ')).join(',\\n') + '\\n' + close;
      };
      if (Array.isArray(value) || ArrayBuffer.isView(value) && 'length' in value) return wrap((Array.isArray(value) ? '' : name + ' ') + '[', [...Array.prototype.slice.call(value, 0, 100)].map((entry) => show(entry, depth + 1, inner)).concat(more(value.length, 100)), ']');
      if (value instanceof Map) return wrap('Map(' + value.size + ') {', [...value].slice(0, 100).map(([key, entry]) => show(key, depth + 1, inner) + ' => ' + show(entry, depth + 1, inner)).concat(more(value.size, 100)), '}');
      if (value instanceof Set) return wrap('Set(' + value.size + ') {', [...value].slice(0, 100).map((entry) => show(entry, depth + 1, inner)).concat(more(value.size, 100)), '}');
      if (value instanceof Promise) return '[promise]';
      const keys = Object.keys(value);
      return wrap((name && name !== 'Object' ? name + ' ' : '') + '{', keys.slice(0, 100).map((key) => (/^[\\w$]+$/.test(key) ? key : JSON.stringify(key)) + ': ' + show(value[key], depth + 1, inner)).concat(more(keys.length, 100)), '}');
    } catch { return '[object that cannot be shown]'; }
  };
  const format = (values) => {
    const rest = [...values];
    let first = '';
    if (typeof rest[0] === 'string' && /%[sdifoOcj%]/.test(rest[0]) && rest.length > 1) {
      first = rest.shift().replace(/%([sdifoOcj%])/g, (all, kind) => {
        if (kind === '%') return '%';
        if (!rest.length) return all;
        const value = rest.shift();
        return kind === 'c' ? '' : kind === 'd' ? String(Number(value)) : kind === 'i' ? String(parseInt(value)) : kind === 'f' ? String(parseFloat(value)) : show(value, kind === 's' ? 0 : 1);
      });
      return [first, ...rest.map((value) => show(value))].join(' ');
    }
    return rest.map((value) => show(value)).join(' ');
  };
  let indent = '';
  const line = (...values) => print(indent + format(values).replaceAll('\\n', '\\n' + indent));
  const counts = {};
  const times = {};
  Object.assign(console, {
    log: line, info: line, debug: line, warn: line, error: line, dir: (value) => line(value), table: (value) => line(value),
    trace: (...values) => line('Trace:', ...values),
    assert: (fine, ...values) => { if (!fine) line('Assertion failed' + (values.length ? ':' : ''), ...values); },
    group: (...values) => { if (values.length) line(...values); indent += '  '; }, groupCollapsed: (...values) => console.group(...values), groupEnd: () => { indent = indent.slice(2); },
    count: (label = 'default') => line(label + ': ' + (counts[label] = (counts[label] || 0) + 1)), countReset: (label = 'default') => { counts[label] = 0; },
    time: (label = 'default') => { times[label] = performance.now(); }, timeLog: (label = 'default', ...values) => line(label + ': ' + (performance.now() - times[label]).toFixed(1) + ' ms', ...values), timeEnd: (label = 'default') => { console.timeLog(label); delete times[label]; },
  });

  // A program is over when its code has run and it is not waiting for a timer.
  const waiting = new Set();
  const { setTimeout: later, clearTimeout: cancel, setInterval: often, clearInterval: cease } = window;
  const run = (action, values) => (typeof action === 'function' ? action(...values) : (0, eval)(String(action)));
  window.setTimeout = (action, ms, ...values) => { const id = later(() => { waiting.delete(id); run(action, values); }, ms); waiting.add(id); return id; };
  window.setInterval = (action, ms, ...values) => { const id = often(() => run(action, values), ms); waiting.add(id); return id; };
  window.clearTimeout = window.clearInterval = (id) => { waiting.delete(id); cancel(id); cease(id); };

  // Files a program makes exist only here. Those the agent asked to keep go back with the result.
  const made = new Map();
  let saving = Promise.resolve();
  window.saveFile = (name, data) => {
    const path = String(name).replaceAll('\\\\', '/').replace(/^(\\.?\\/)+/, '');
    const save = async () => {
      const from = typeof AudioBuffer !== 'undefined' && data instanceof AudioBuffer ? null : typeof data === 'string' || data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : undefined;
      if (from === null) throw new TypeError('saveFile takes the bytes of a finished file. Turn an AudioBuffer into a WAV first.');
      if (from === undefined) throw new TypeError('saveFile takes text, a typed array, an ArrayBuffer or a Blob.');
      made.set(path, new Uint8Array(await new Blob([from]).arrayBuffer()));
    };
    const done = save();
    saving = saving.then(() => done).catch(() => undefined);
    return done;
  };

  let failure = null;
  let left = null;
  class Exit extends Error {}
  const fail = (error) => {
    if (error instanceof Exit) return;
    failure = failure || (error instanceof Error ? show(error) : 'Thrown: ' + show(error));
  };
  addEventListener('error', (event) => { event.preventDefault(); fail(event.error || event.message); });
  addEventListener('unhandledrejection', (event) => { event.preventDefault(); fail(event.reason); });
  const write = { write: (text) => { print(String(text).replace(/\\n$/, '')); return true; }, isTTY: false };
  const process = {
    env: { NODE_ENV: 'development' }, argv: ['node', job.entry, ...job.args], platform: 'browser', version: '', versions: {}, stdout: write, stderr: write,
    cwd: () => '/', nextTick: (action, ...values) => queueMicrotask(() => action(...values)), on: () => process, once: () => process, off: () => process, emitWarning: () => {},
    hrtime: Object.assign(() => { const now = performance.now(); return [Math.floor(now / 1000), Math.round(now % 1000 * 1e6)]; }, { bigint: () => BigInt(Math.round(performance.now() * 1e6)) }),
    exit: (code = 0) => { left = Number(code); throw new Exit(); }, exitCode: undefined,
  };

  const loaded = {};
  const Async = (async () => {}).constructor;
  const names = ['module', 'exports', 'require', 'process', 'global', '__filename', '__dirname', '__meta'];
  const load = (id) => {
    if (loaded[id]) return loaded[id].exports;
    const { code, deps, json } = job.modules[id];
    const module = loaded[id] = { exports: {}, id };
    if (json) { module.exports = JSON.parse(code); return module.exports; }
    const require = (wanted) => {
      if (Object.hasOwn(deps, wanted)) return load(deps[wanted]);
      const known = /^\\.|^\\//.test(wanted) ? 'There is no such file.' : /^node:/.test(wanted) || ${JSON.stringify(['fs', 'path', 'os', 'http', 'https', 'net', 'crypto', 'child_process', 'util', 'events', 'stream', 'url', 'assert', 'buffer', 'readline', 'worker_threads', 'fs/promises'])}.includes(wanted) ? 'It is part of Node.js, and code runs in a browser here.' : 'It is not one of the libraries available here.';
      throw Object.assign(new Error('Cannot import "' + wanted + '" in ' + id.replace(/^lib:/, '') + '. ' + known), { code: 'MODULE_NOT_FOUND' });
    };
    const entry = id === job.entry;
    // Only the program itself may wait at its top level. The function inside lets code have names of its own for what is passed in.
    const start = new (entry ? Async : Function)(...names, 'return (' + (entry ? 'async ' : '') + 'function () {\\n' + code + '\\n}).call(this)\\n//# sourceURL=app://' + id.split('/').map(encodeURIComponent).join('/'));
    try {
      const done = start.call(module.exports, module, module.exports, require, process, window, '/' + id, '/' + id.split('/').slice(0, -1).join('/'), { url: 'https://workspace.invalid/' + id, env: process.env });
      return entry ? done : module.exports;
    } catch (error) {
      delete loaded[id];
      throw error;
    }
  };
  try { await load(job.entry); } catch (error) { fail(error); }
  // Promises that are nobody's timer, such as reading a file, get a moment each time.
  do await new Promise((resolve) => later(resolve, 60)); while (waiting.size && left === null && !failure);
  const code = left === null ? Number(process.exitCode || 0) : left;
  await saving;
  const error = failure || (code ? 'It ended with exit code ' + code + '.' : null);
  const kept = {};
  const notes = [];
  let room = job.limit;
  if (!error) for (const name of job.keep) {
    const data = made.get(name);
    if (!data) continue;
    if (data.length > room) { notes.push(name + ' was not kept: together the files are larger than ' + job.limit / 1048576 + ' MB.'); continue; }
    room -= data.length;
    let text = '';
    for (let i = 0; i < data.length; i += 32768) text += String.fromCharCode(...data.subarray(i, i + 32768));
    kept[name] = btoa(text);
  }
  return { error, written: [...made.keys()].sort().slice(0, 100), kept, notes };
})()`;

const START_PYTHON = `
  const { loadPyodide } = await import('/.app/python/pyodide.mjs');
  const job = await (await fetch('/.app/job')).json();
  const python = await loadPyodide({
    indexURL: location.origin + '/.app/python/', packageBaseUrl: location.origin + '/.app/python/', lockFileContents: job.lock,
    stdout: (line) => print(line), stderr: (line) => print(line), stdin: () => null,
  });`;

export const RUN_PYTHON = `(async () => {
  ${PRINT}
  ${START_PYTHON}
  const quiet = { messageCallback: () => {}, errorCallback: (text) => print(text) };
  python.FS.mkdirTree('/work');
  const texts = [job.code];
  for (const file of job.files) {
    const response = await fetch('/' + file.split('/').map(encodeURIComponent).join('/'));
    if (!response.ok) continue;
    const data = new Uint8Array(await response.arrayBuffer());
    const at = '/work/' + file;
    python.FS.mkdirTree(at.slice(0, at.lastIndexOf('/')));
    python.FS.writeFile(at, data);
    python.FS.utime(at, 0, 0);
    if (/\\.py$/.test(file)) texts.push(new TextDecoder().decode(data));
  }
  const find = python.runPython(\`
def _find(text):
    from pyodide.code import find_imports
    try:
        return find_imports(text)
    except SyntaxError:
        return []
_find\`);
  const imports = new Set(texts.flatMap((text) => { const found = find(text); return found.toJs ? found.toJs() : found; }));
  const needed = Object.values(job.lock.packages).filter((entry) => entry.imports.some((name) => imports.has(name))).map((entry) => entry.name);
  if (needed.length) await python.loadPackage(needed, quiet);
  python.globals.set('_job', python.toPy({ entry: job.entry, code: job.code, args: job.args, keep: job.keep, limit: job.limit }));
  const result = await python.runPythonAsync(\`
async def _run(job):
    import json, os, sys, traceback
    os.chdir('/work')
    entry = job['entry']
    sys.argv = [entry or '-c', *job['args']]
    sys.path.insert(0, os.path.dirname('/work/' + (entry or '')))
    error = None
    try:
        if entry:
            import runpy
            runpy.run_path(entry, run_name='__main__')
        else:
            from pyodide.code import eval_code_async
            space = {'__name__': '__main__'}
            sys.modules['__main__'].__dict__.update(space)
            await eval_code_async(job['code'], sys.modules['__main__'].__dict__, filename='<code>')
    except SystemExit as leaving:
        if leaving.code not in (None, 0):
            error = f'It ended with exit code {leaving.code}.' if isinstance(leaving.code, int) else str(leaving.code)
    except BaseException as problem:
        # Leave out what is around the program.
        at = problem.__traceback__
        mine = lambda name: name == '<code>' or name == entry or name.startswith('/work/')
        first = at
        while first and not mine(first.tb_frame.f_code.co_filename):
            first = first.tb_next
        shown = first or (None if isinstance(problem, SyntaxError) else at)
        error = ''.join(traceback.format_exception(type(problem), problem, shown)).replace('/work/', '').strip()
    sys.stdout.flush()
    sys.stderr.flush()
    written = []
    for folder, folders, files in os.walk('/work'):
        folders[:] = [name for name in folders if name != '__pycache__']
        for name in files:
            full = os.path.join(folder, name)
            if os.stat(full).st_mtime != 0:
                written.append(full[len('/work/'):])
    kept = {}
    notes = []
    room = job['limit']
    if error is None:
        import base64
        for name in job['keep']:
            full = '/work/' + name
            if name not in written or not os.path.isfile(full):
                continue
            size = os.path.getsize(full)
            if size > room:
                notes.append(f"{name} was not kept: together the files are larger than {job['limit'] // 1048576} MB.")
                continue
            room -= size
            with open(full, 'rb') as file:
                kept[name] = base64.b64encode(file.read()).decode()
    return json.dumps({'error': error, 'written': sorted(written)[:100], 'kept': kept, 'notes': notes})
await _run(_job)\`);
  return JSON.parse(result);
})()`;

export const CHECK_PYTHON = `(async () => {
  ${PRINT}
  ${START_PYTHON}
  python.globals.set('_files', JSON.stringify(job.files));
  return JSON.parse(python.runPython(\`
def _check(files):
    import json, warnings
    problems = []
    for file in json.loads(files):
        def add(error, prefix=''):
            problems.append({'path': file['path'], 'line': error.lineno or 1, 'column': getattr(error, 'offset', None) or 1, 'message': prefix + str(getattr(error, 'msg', None) or error)})
        with warnings.catch_warnings(record=True) as seen:
            warnings.simplefilter('always')
            try:
                compile(file['content'], file['path'], 'exec', dont_inherit=True)
            except SyntaxError as error:
                add(error)
            except ValueError as error:
                problems.append({'path': file['path'], 'line': 1, 'column': 1, 'message': str(error)})
        for warning in seen:
            problems.append({'path': file['path'], 'line': warning.lineno, 'column': 1, 'message': 'Warning: ' + str(warning.message)})
    return json.dumps(problems[:60])
_check(_files)\`));
})()`;
