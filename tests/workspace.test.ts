import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { BoundaryError, ConflictError, FileError, Workspace, listFiles, normalizeRelative, resolveInside } from '../server/workspace.js';
import { tempDir } from './helpers.js';

const ada = { id: 'a', name: 'Ada' };
const bo = { id: 'b', name: 'Bo' };

let root: string;
let outside: string;
let ws: Workspace;

beforeEach(() => {
  root = tempDir('root');
  outside = tempDir('outside');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside the folder');
  ws = new Workspace(new Db(':memory:'), 'run_1', root);
});

/** Directory link that needs no privilege on Windows (a junction) and is a plain symlink elsewhere. */
function linkDir(target: string, link: string): void {
  fs.symlinkSync(target, link, 'junction');
}

describe('folder boundary', () => {
  it('rejects paths that leave the folder by name', () => {
    for (const bad of ['../x.txt', 'a/../../x.txt', '/etc/passwd', 'C:\\Windows\\win.ini', 'c:relative.txt', '\\\\server\\share\\x', '~/x', 'a\\..\\..\\x', 'file.txt:stream', 'CON', 'nul.txt', 'trailing.', 'trailing ', '']) {
      expect(() => normalizeRelative(bad), bad).toThrow(BoundaryError);
    }
    expect(normalizeRelative('./src//app.js')).toEqual(['src', 'app.js']);
    expect(normalizeRelative('src\\app.js')).toEqual(['src', 'app.js']);
  });

  it('rejects a directory link (symlink or junction) that points outside', () => {
    linkDir(outside, path.join(root, 'escape'));
    expect(() => ws.read('escape/secret.txt')).toThrow(BoundaryError);
    expect(() => ws.write(ada, 'escape/new.txt', 'x', undefined)).toThrow(BoundaryError);
    expect(fs.existsSync(path.join(outside, 'new.txt'))).toBe(false);
    expect(listFiles(root).files).toEqual([]);
  });

  it('rejects a directory link even when it points back inside the folder', () => {
    fs.mkdirSync(path.join(root, 'real'));
    fs.writeFileSync(path.join(root, 'real', 'a.txt'), 'a');
    linkDir(path.join(root, 'real'), path.join(root, 'alias'));
    expect(() => ws.read('alias/a.txt')).toThrow(BoundaryError);
    expect(ws.read('real/a.txt').content).toBe('a');
  });

  it('rejects a file symlink that points outside', (ctx) => {
    try {
      fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'), 'file');
    } catch {
      ctx.skip(); // file symlinks need a privilege on some Windows setups
      return;
    }
    expect(() => ws.read('link.txt')).toThrow(BoundaryError);
    expect(() => ws.write(ada, 'link.txt', 'overwrite', undefined)).toThrow(BoundaryError);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('outside the folder');
  });

  it('rejects a hard link to a file outside', () => {
    fs.linkSync(path.join(outside, 'secret.txt'), path.join(root, 'hard.txt'));
    expect(() => ws.read('hard.txt')).toThrow(BoundaryError);
    expect(listFiles(root).files).toEqual([]);
  });

  it('keeps agents away from .git and .env files', () => {
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, '.git', 'config'), 'x');
    fs.writeFileSync(path.join(root, '.env'), 'KEY=1');
    fs.writeFileSync(path.join(root, 'ok.txt'), 'fine');
    expect(() => ws.read('.git/config')).toThrow(BoundaryError);
    expect(() => ws.read('.env')).toThrow(BoundaryError);
    expect(() => ws.write(ada, '.env.local', 'x', undefined)).toThrow(BoundaryError);
    expect(listFiles(root).files.map((file) => file.path)).toEqual(['ok.txt']);
  });

  it('resolves ordinary nested paths and creates folders as needed', () => {
    const result = ws.write(ada, 'src/deep/app.js', 'let a = 1;\n', undefined);
    expect(result.created).toBe(true);
    expect(resolveInside(root, 'src/deep/app.js').exists).toBe(true);
    expect(fs.readFileSync(path.join(root, 'src', 'deep', 'app.js'), 'utf8')).toBe('let a = 1;\n');
  });

  it('refuses binary files', () => {
    fs.writeFileSync(path.join(root, 'image.bin'), Buffer.from([1, 2, 0, 3]));
    expect(() => ws.read('image.bin')).toThrow(FileError);
  });
});

describe('concurrent edits', () => {
  it('lets independent writes through', () => {
    expect(ws.write(ada, 'a.txt', 'from ada', undefined).created).toBe(true);
    expect(ws.write(bo, 'b.txt', 'from bo', undefined).created).toBe(true);
    expect(ws.read('a.txt').content).toBe('from ada');
    expect(ws.read('b.txt').content).toBe('from bo');
  });

  it('turns a competing update of one revision into a conflict without losing the first edit', () => {
    ws.write(ada, 'shared.txt', 'v1', undefined);
    const seenByAda = ws.read('shared.txt').revision;
    const seenByBo = ws.read('shared.txt').revision;
    const first = ws.write(ada, 'shared.txt', 'ada was here', seenByAda);
    let conflict: ConflictError | undefined;
    try {
      ws.write(bo, 'shared.txt', 'bo was here', seenByBo);
    } catch (error) {
      conflict = error as ConflictError;
    }
    expect(conflict).toBeInstanceOf(ConflictError);
    expect(conflict?.currentRevision).toBe(first.revision);
    expect(ws.read('shared.txt').content).toBe('ada was here');
    // Bo rereads and can then proceed.
    expect(ws.write(bo, 'shared.txt', 'ada was here\nbo too', ws.read('shared.txt').revision).unchanged).toBe(false);
  });

  it('requires a revision to replace an existing file', () => {
    ws.write(ada, 'x.txt', 'one', undefined);
    expect(() => ws.write(bo, 'x.txt', 'two', undefined)).toThrow(ConflictError);
    expect(ws.read('x.txt').content).toBe('one');
  });

  it('applies edit_file replacements atomically', () => {
    ws.write(ada, 'e.txt', 'alpha beta alpha', undefined);
    const revision = ws.read('e.txt').revision;
    expect(() => ws.edit(bo, 'e.txt', revision, [{ old_text: 'beta', new_text: 'gamma' }, { old_text: 'alpha', new_text: 'x' }])).toThrow(FileError);
    expect(ws.read('e.txt').content).toBe('alpha beta alpha');
    ws.edit(bo, 'e.txt', revision, [{ old_text: 'beta', new_text: 'gamma' }, { old_text: 'alpha', new_text: 'x', replace_all: true }]);
    expect(ws.read('e.txt').content).toBe('x gamma x');
    expect(() => ws.edit(ada, 'e.txt', revision, [{ old_text: 'x', new_text: 'y', replace_all: true }])).toThrow(ConflictError);
  });
});

describe('restore', () => {
  it('puts edited files back and removes created ones', () => {
    fs.writeFileSync(path.join(root, 'old.txt'), 'before the run');
    ws.write(ada, 'old.txt', 'changed', ws.read('old.txt').revision);
    ws.write(ada, 'new.txt', 'made by the run', undefined);
    const files = ws.changedFiles();
    expect(files.map((file) => [file.path, file.created, file.disk])).toEqual([['new.txt', true, 'as_written'], ['old.txt', false, 'as_written']]);
    const results = ws.restore(null, false);
    expect(results.map((result) => result.status).sort()).toEqual(['removed', 'restored']);
    expect(fs.readFileSync(path.join(root, 'old.txt'), 'utf8')).toBe('before the run');
    expect(fs.existsSync(path.join(root, 'new.txt'))).toBe(false);
  });

  it('surfaces a conflict when a file changed outside the run after its last write', () => {
    fs.writeFileSync(path.join(root, 'doc.txt'), 'original');
    ws.write(ada, 'doc.txt', 'by the run', ws.read('doc.txt').revision);
    fs.writeFileSync(path.join(root, 'doc.txt'), 'edited by hand afterwards');
    expect(ws.changedFiles()[0]?.disk).toBe('changed_outside');
    expect(ws.restore(null, false)[0]?.status).toBe('conflict');
    expect(fs.readFileSync(path.join(root, 'doc.txt'), 'utf8')).toBe('edited by hand afterwards');
    expect(ws.restore(['doc.txt'], true)[0]?.status).toBe('restored');
    expect(fs.readFileSync(path.join(root, 'doc.txt'), 'utf8')).toBe('original');
  });
});
