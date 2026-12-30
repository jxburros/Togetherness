/** Preserve the exact bytes of each line, including CRLF and a final newline. */
export function readRange(text: string, args: Record<string, unknown>, limit: number) {
  const first = Number(args.from_line ?? 1);
  const last = Number(args.to_line ?? Infinity);
  if (!Number.isSafeInteger(first) || first < 1 || (args.to_line !== undefined && (!Number.isSafeInteger(last) || last < first))) {
    return { error: 'Line numbers start at 1. The last line cannot come before the first.' };
  }
  if (!text || (first === 1 && last === Infinity && (!limit || text.length <= limit))) return { content: text, first, end: Infinity };
  let start = 0, stop = 0, count = 0, end = 0;
  for (let at = 0; at < text.length;) {
    const newline = text.indexOf('\n', at);
    const next = newline < 0 ? text.length : newline + 1;
    count++;
    if (count === first) start = at;
    if (count === first || (end === count - 1 && count > first && count <= last && (!limit || next - start <= limit))) {
      end = count;
      stop = next;
    }
    at = next;
  }
  if (first > count || (last !== Infinity && last > count)) return { error: 'This file has '+count+' lines.' };
  return {
    content: text.slice(start, stop), first, end,
    lines: first === 1 && end === count ? undefined : first+'-'+end+' of '+count,
    note: end < Math.min(last, count) ? 'Pass from_line '+(end + 1)+' for more.' : undefined,
  };
}
