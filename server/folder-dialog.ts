import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The system's own folder window. A web page may not learn a folder's path, but
 * this server runs on the same computer as the browser, so it opens the window
 * itself.
 */

const TITLE = 'Choose the folder the agents will work in';

/** `cancelled`: closed without choosing. `unavailable`: this computer cannot show one, so the page needs its own list. */
export type Picked = { path: string } | { cancelled: true } | { unavailable: true };

export interface DialogCommand {
  program: string;
  args: string[];
  env?: Record<string, string>;
  /** Exit code that means the user closed the window. */
  cancelCode: number;
  /** The path is printed as Base64, because Windows consoles garble other alphabets. */
  base64?: boolean;
}

/*
 * Windows' current folder window has no ready-made command, and the one Windows
 * PowerShell offers is the old tree view, so this asks for the current one
 * directly. The owner is a see-through window that stays on top: without it the
 * folder window can open behind the browser. With TOGETHERNESS_PICK_CHECK set,
 * it does everything except show the window.
 */
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -IgnoreWarnings -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Togetherness {
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr context, ref Guid handler, ref Guid wanted, out IntPtr result);
    void GetParent(out IShellItem parent);
    void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem other, uint hint, out int order);
  }
  [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(uint count, IntPtr types);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem folder);
    void SetFolder(IShellItem folder);
    void GetFolder(out IShellItem folder);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void GetResult(out IShellItem item);
  }
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
  class FileOpenDialog { }
  public static class FolderWindow {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid wanted, out IShellItem item);
    const uint PickFolders = 0x20, FileSystemOnly = 0x40, KeepDirectory = 0x8, PathMustExist = 0x800;
    const uint FileSystemPath = 0x80058000;
    const int Cancelled = unchecked((int)0x800704C7);
    public static string Pick(IntPtr owner, string title, string start, bool show) {
      IFileDialog dialog = (IFileDialog)new FileOpenDialog();
      uint options;
      dialog.GetOptions(out options);
      dialog.SetOptions(options | PickFolders | FileSystemOnly | KeepDirectory | PathMustExist);
      dialog.SetTitle(title);
      IShellItem item = null;
      if (!String.IsNullOrEmpty(start)) {
        Guid wanted = typeof(IShellItem).GUID;
        SHCreateItemFromParsingName(start, IntPtr.Zero, ref wanted, out item);
        dialog.SetFolder(item);
      }
      if (show) {
        int result = dialog.Show(owner);
        if (result == Cancelled) return null;
        if (result != 0) Marshal.ThrowExceptionForHR(result);
        dialog.GetResult(out item);
      }
      if (item == null) return null;
      string path;
      item.GetDisplayName(FileSystemPath, out path);
      return path;
    }
  }
}
'@
$check = [bool]$env:TOGETHERNESS_PICK_CHECK
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; FormBorderStyle = 'None'; StartPosition = 'CenterScreen'; Width = 1; Height = 1 }
if (-not $check) { $owner.Show(); $owner.Activate() }
$chosen = [Togetherness.FolderWindow]::Pick($owner.Handle, $env:TOGETHERNESS_PICK_TITLE, $env:TOGETHERNESS_PICK_START, -not $check)
$owner.Dispose()
if ($null -eq $chosen) { exit 3 }
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($chosen)))
exit 0
`;

const MAC_SCRIPT = `on run argv
  try
    if (count of argv) > 1 then return POSIX path of (choose folder with prompt (item 1 of argv) default location (POSIX file (item 2 of argv)))
    return POSIX path of (choose folder with prompt (item 1 of argv))
  on error number -128
    return ""
  end try
end run`;

function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? '').split(':')) if (path.isAbsolute(dir) && fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  return null;
}

/** How to open the window here, or null when there is no way. `start` must be an existing folder or null. */
export function dialogCommand(start: string | null, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): DialogCommand | null {
  if (platform === 'win32') {
    return {
      program: path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')],
      // Passed beside the script and not inside it, so a folder's name is never read as code.
      env: { TOGETHERNESS_PICK_TITLE: TITLE, TOGETHERNESS_PICK_START: start ?? '' },
      cancelCode: 3,
      base64: true,
    };
  }
  if (platform === 'darwin') return { program: '/usr/bin/osascript', args: ['-e', MAC_SCRIPT, TITLE, ...(start ? [start] : [])], cancelCode: 1 };
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
  const zenity = onPath('zenity', env);
  if (zenity) return { program: zenity, args: ['--file-selection', '--directory', `--title=${TITLE}`, ...(start ? [`--filename=${start.replace(/\/*$/, '/')}`] : [])], cancelCode: 1 };
  const kdialog = onPath('kdialog', env);
  if (kdialog) return { program: kdialog, args: ['--title', TITLE, '--getexistingdirectory', start ?? env.HOME ?? '/'], cancelCode: 1 };
  return null;
}

export class FolderDialog {
  private open: ChildProcess | null = null;

  constructor(private command: (start: string | null) => DialogCommand | null = dialogCommand) {}

  /** Show the window and wait for the user. Asking again replaces a window that is still open, in case it got lost behind others. */
  pick(start: unknown): Promise<Picked> {
    this.close();
    const wanted = typeof start === 'string' ? start.trim() : '';
    const command = this.command(path.isAbsolute(wanted) && isFolder(wanted) ? path.normalize(wanted) : null);
    if (!command) return Promise.resolve({ unavailable: true });
    return new Promise((resolve) => {
      const child = spawn(command.program, command.args, { env: { ...process.env, ...command.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      this.open = child;
      const out: Buffer[] = [];
      let errors = '';
      child.stdout.on('data', (piece: Buffer) => out.push(piece));
      child.stderr.on('data', (piece: Buffer) => { errors = (errors + piece.toString()).slice(-2000); });
      const finish = (result: Picked) => {
        if (this.open === child) this.open = null;
        resolve(result);
      };
      child.on('error', (error) => {
        console.error('[folder] the folder window could not be opened', error.message);
        finish({ unavailable: true });
      });
      child.on('close', (code, signal) => {
        if (signal || child.killed) return finish({ cancelled: true });
        const text = Buffer.concat(out).toString('utf8');
        // A folder's name may end in a space, so only the line end goes.
        const chosen = command.base64 ? Buffer.from(text.trim(), 'base64').toString('utf8') : text.replace(/\r?\n$/, '');
        if (code === 0) return finish(chosen ? { path: chosen } : { cancelled: true });
        if (code === command.cancelCode) return finish({ cancelled: true });
        console.error(`[folder] the folder window failed (${code})`, errors.trim());
        finish({ unavailable: true });
      });
    });
  }

  close(): void {
    this.open?.kill();
    this.open = null;
  }
}

function isFolder(target: string): boolean {
  try { return fs.statSync(target).isDirectory(); } catch { return false; }
}
