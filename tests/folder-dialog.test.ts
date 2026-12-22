import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp, type RunningApp } from '../server/app.js';
import { dialogCommand, FolderDialog, type DialogCommand } from '../server/folder-dialog.js';
import { skipDiskFlushes, tempDir } from './helpers.js';

let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A stand-in for the window: a small program that answers, or waits until it is closed. */
const stand = (code: string, extra: Partial<DialogCommand> = {}) => (start: string | null): DialogCommand => ({ program: process.execPath, args: ['-e', code, start ?? ''], cancelCode: 3, ...extra });

describe('the system folder window', () => {
  it('returns the chosen folder, whatever its name', async () => {
    const dir = path.join(tempDir('pick'), 'Größe 猫 $(x)');
    fs.mkdirSync(dir);
    const base64 = new FolderDialog(stand('process.stdout.write(Buffer.from(process.argv[1]).toString("base64"))', { base64: true }));
    expect(await base64.pick(dir)).toEqual({ path: dir });
    expect(await new FolderDialog(stand('console.log(process.argv[1])')).pick(dir)).toEqual({ path: dir });
  });

  it('starts nowhere in particular when the current folder does not exist', async () => {
    const dialog = new FolderDialog(stand('console.log("[" + process.argv[1] + "]")'));
    expect(await dialog.pick(path.join(tempDir('pick'), 'gone'))).toEqual({ path: '[]' });
    expect(await dialog.pick('relative')).toEqual({ path: '[]' });
  });

  it('tells closing the window from not being able to open one', async () => {
    expect(await new FolderDialog(stand('process.exit(3)')).pick('')).toEqual({ cancelled: true });
    expect(await new FolderDialog(stand('process.exit(1)')).pick('')).toEqual({ unavailable: true });
    expect(await new FolderDialog(() => ({ program: path.join(tempDir('none'), 'missing'), args: [], cancelCode: 1 })).pick('')).toEqual({ unavailable: true });
    expect(await new FolderDialog(() => null).pick('')).toEqual({ unavailable: true });
  });

  it('replaces a window that is still open', async () => {
    let first = true;
    const dialog = new FolderDialog((start) => { const wait = first; first = false; return stand(wait ? 'setInterval(() => {}, 1000)' : 'console.log("second")')(start); });
    const lost = dialog.pick('');
    expect(await dialog.pick('')).toEqual({ path: 'second' });
    expect(await lost).toEqual({ cancelled: true });
  });

  it('closes the window when the page that asked goes away', async () => {
    let answer: Promise<unknown> | undefined;
    class Watched extends FolderDialog { override pick(start: unknown) { const picked = super.pick(start); answer = picked; return picked; } }
    const dialog = new Watched(stand('setInterval(() => {}, 1000)'));
    app = skipDiskFlushes(await startApp({ dataDir: tempDir('data'), port: 0, webDir: null, browser: null, folderDialog: dialog }));
    const leave = new AbortController();
    const asking = fetch(`${app.url}/api/fs/pick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: leave.signal }).catch(() => 'left');
    await new Promise((resolve) => setTimeout(resolve, 300));
    leave.abort();
    expect(await asking).toBe('left');
    expect(await answer).toEqual({ cancelled: true });
  });

  it('has a way to open one on each system', () => {
    expect(dialogCommand('/tmp', 'linux', { PATH: '/nowhere', DISPLAY: ':0' })).toBeNull();
    const bin = tempDir('bin');
    fs.writeFileSync(path.join(bin, 'zenity'), '');
    expect(dialogCommand('/tmp', 'linux', { PATH: bin })).toBeNull();
    if (process.platform !== 'win32') expect(dialogCommand('/tmp', 'linux', { PATH: bin, DISPLAY: ':0' })!.args).toContain('--filename=/tmp/');
    expect(dialogCommand('/Users/a', 'darwin', {})!.args.at(-1)).toBe('/Users/a');
    const windows = dialogCommand('C:\\Dev', 'win32', { SystemRoot: 'C:\\Windows' })!;
    expect(windows.program).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(windows.env!.TOGETHERNESS_PICK_START).toBe('C:\\Dev');
    // Windows refuses a longer command line.
    expect([windows.program, ...windows.args].join(' ').length).toBeLessThan(32_000);
  });

  // Everything but showing the window, which would wait for a person.
  it.runIf(process.platform === 'win32')('prepares the Windows folder window', () => {
    const dir = path.join(tempDir('pick'), 'Größe 猫');
    fs.mkdirSync(dir);
    const command = dialogCommand(dir)!;
    const result = spawnSync(command.program, command.args, { env: { ...process.env, ...command.env, TOGETHERNESS_PICK_CHECK: '1' }, encoding: 'utf8', windowsHide: true });
    expect(result.status, result.stderr).toBe(0);
    expect(Buffer.from(result.stdout, 'base64').toString('utf8').toLowerCase()).toBe(dir.toLowerCase());
  }, 60_000);
});
