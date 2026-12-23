/**
 * The parts of Python's packaging rules needed to choose a package: versions
 * and version ranges (PEP 440), and requirements with their conditions (PEP
 * 508), as they apply to Python running in a browser.
 */

export interface PyVersion { epoch: number; release: number[]; pre: [string, number] | null; post: number | null; dev: number | null; local: string }

const VERSION = /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|beta|preview|pre|a|b|c|rc)[-_.]?(\d*))?(?:-(\d+)|[-_.]?(?:post|rev|r)[-_.]?(\d*))?(?:[-_.]?(dev)[-_.]?(\d*))?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$/i;

export function parseVersion(text: string): PyVersion | null {
  const match = VERSION.exec(text.trim());
  if (!match) return null;
  const letter = match[3]?.toLowerCase();
  const post = match[5] ?? match[6];
  return {
    epoch: Number(match[1] ?? 0),
    release: match[2]!.split('.').map(Number),
    pre: letter ? [letter === 'alpha' ? 'a' : letter === 'beta' ? 'b' : ['c', 'pre', 'preview'].includes(letter) ? 'rc' : letter, Number(match[4] || 0)] : null,
    post: post === undefined ? null : Number(post || 0),
    dev: match[7] ? Number(match[8] || 0) : null,
    local: (match[9] ?? '').toLowerCase(),
  };
}

export const isPrerelease = (version: PyVersion) => version.pre !== null || version.dev !== null;

const compareRelease = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};

/** Ignores local versions (+something). */
export function compareVersions(a: PyVersion, b: PyVersion): number {
  // 1.0.dev1 < 1.0a1 < 1.0rc1 < 1.0 < 1.0.post1
  const stage = (version: PyVersion) => (version.pre ? { a: 1, b: 2, rc: 3 }[version.pre[0]]! : version.dev !== null && version.post === null ? 0 : 4);
  const last = (version: PyVersion) => version.dev ?? Infinity;
  return a.epoch - b.epoch || compareRelease(a.release, b.release) || stage(a) - stage(b) || (a.pre?.[1] ?? 0) - (b.pre?.[1] ?? 0)
    || (a.post ?? -1) - (b.post ?? -1) || (last(a) === last(b) ? 0 : last(a) - last(b));
}

/** Whether a version is in a range such as ">=2,<3". A range that cannot be read holds nothing. */
export function satisfies(version: PyVersion, range: string): boolean {
  return range.split(',').map((part) => part.trim()).filter(Boolean).every((part) => {
    const match = /^(===|==|~=|!=|>=|<=|>|<)\s*(.+)$/.exec(part);
    if (!match) return false;
    const [, operator, wanted] = match as unknown as [string, string, string];
    const wild = /^(.*)\.\*$/.exec(wanted);
    const target = parseVersion(wild ? wild[1]! : wanted);
    if (!target) return false;
    const starts = (length: number) => version.epoch === target.epoch && compareRelease(version.release.concat(Array(length).fill(0)).slice(0, length), target.release.slice(0, length)) === 0;
    const order = compareVersions(version, target);
    if (wild) return operator === '==' ? starts(target.release.length) : operator === '!=' ? !starts(target.release.length) : false;
    const sameRelease = version.epoch === target.epoch && compareRelease(version.release, target.release) === 0;
    switch (operator) {
      case '==': case '===': return order === 0;
      case '!=': return order !== 0;
      case '>=': return order >= 0;
      case '<=': return order <= 0;
      case '~=': return target.release.length > 1 && order >= 0 && starts(target.release.length - 1);
      // "Newer than 1.0" does not mean its post-releases, nor "older than 1.0" its pre-releases.
      case '>': return order > 0 && !(sameRelease && version.post !== null && target.post === null);
      default: return order < 0 && !(sameRelease && isPrerelease(version) && !isPrerelease(target));
    }
  });
}

export const normalizeName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');

export interface Requirement { name: string; extras: string[]; range: string; marker: string }

/** Null for one that names a web address instead of a version, or cannot be read. */
export function parseRequirement(text: string): Requirement | null {
  const semicolon = text.indexOf(';');
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[([^\]]*)\])?\s*\(?([^()@]*)\)?\s*$/.exec(semicolon < 0 ? text : text.slice(0, semicolon));
  if (!match) return null;
  return { name: normalizeName(match[1]!), extras: (match[2] ?? '').split(',').map((extra) => normalizeName(extra.trim())).filter(Boolean), range: match[3]!.trim(), marker: semicolon < 0 ? '' : text.slice(semicolon + 1).trim() };
}

/** Whether a requirement's condition holds. One that cannot be read is an error, so that nothing is left out unnoticed. */
export function markerHolds(marker: string, python: string, extras: string[]): boolean {
  if (!marker) return true;
  const facts: Record<string, string> = {
    python_version: python.split('.').slice(0, 2).join('.'), python_full_version: python, implementation_version: python,
    os_name: 'posix', sys_platform: 'emscripten', platform_system: 'Emscripten', platform_machine: 'wasm32', platform_release: '', platform_version: '',
    implementation_name: 'cpython', platform_python_implementation: 'CPython',
  };
  const tokens = marker.match(/\(|\)|'[^']*'|"[^"]*"|===|==|~=|!=|>=|<=|>|<|[A-Za-z_.]+/g) ?? [];
  let at = 0;
  const fail = (): never => { throw new Error(`a condition could not be read: ${marker.slice(0, 100)}`); };
  const operand = (): { fact: string | null; value: string } => {
    const token = tokens[at++] ?? fail();
    if (/^['"]/.test(token)) return { fact: null, value: token.slice(1, -1) };
    return token === 'extra' || token in facts ? { fact: token, value: facts[token] ?? '' } : fail();
  };
  const comparison = (): boolean => {
    if (tokens[at] === '(') {
      at += 1;
      const inner = either();
      return tokens[at++] === ')' ? inner : fail();
    }
    const left = operand();
    let operator = tokens[at++] ?? fail();
    if (operator === 'not') operator = tokens[at++] === 'in' ? 'not in' : fail();
    const right = operand();
    if (left.fact === 'extra' || right.fact === 'extra') {
      const has = extras.includes(normalizeName(left.fact ? right.value : left.value));
      return operator === '==' ? has : operator === '!=' ? !has : fail();
    }
    if (operator === 'in') return right.value.includes(left.value);
    if (operator === 'not in') return !right.value.includes(left.value);
    const version = /version/.test(left.fact ?? '') ? parseVersion(left.value) : null;
    if (version && parseVersion(right.value.replace(/\.\*$/, ''))) return satisfies(version, `${operator}${right.value}`);
    return operator === '==' ? left.value === right.value : operator === '!=' ? left.value !== right.value : fail();
  };
  const both = (): boolean => {
    let result = comparison();
    while (tokens[at] === 'and') { at += 1; const next = comparison(); result = result && next; }
    return result;
  };
  const either = (): boolean => {
    let result = both();
    while (tokens[at] === 'or') { at += 1; const next = both(); result = result || next; }
    return result;
  };
  const result = either();
  return at === tokens.length ? result : fail();
}
