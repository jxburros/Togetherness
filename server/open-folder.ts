import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { onPath } from './folder-dialog.js';
import { InputError } from './providers.js';

/** Shows a folder in the system's file manager. */
export interface OpenCommand {
  program: string;
  args: string[];
  /** Hand the arguments over as they are, without Node's own quoting. */
  verbatim?: boolean;
}

/** How to show a folder here, or null when there is no way. */
export function openCommand(folder: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): OpenCommand | null {
  if (platform === 'win32') {
    // Explorer splits what it gets at commas unless it is quoted. A Windows path cannot contain a quote.
    return { program: path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'explorer.exe'), args: [`"${folder}"`], verbatim: true };
  }
  // Named, because a folder whose name ends in .app would otherwise be started as a program.
  if (platform === 'darwin') return { program: '/usr/bin/open', args: ['-a', 'Finder', folder] };
  const program = env.DISPLAY || env.WAYLAND_DISPLAY ? onPath('xdg-open', env) : null;
  return program ? { program, args: [folder] } : null;
}

export async function openFolder(folder: string, command: (folder: string) => OpenCommand | null = openCommand): Promise<void> {
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new InputError('That folder is not there any more.');
  const how = command(folder);
  if (!how) throw new InputError('This computer has no file manager the app can open.');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(how.program, how.args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: how.verbatim ?? false });
    child.once('error', (error) => reject(new InputError(`The folder could not be opened: ${error.message}`)));
    // Its exit code says nothing: Explorer ends with 1 when all went well.
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
