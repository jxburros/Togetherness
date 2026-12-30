/**
 * The name somebody meant. The whole name, in any case and with or without an
 * @, or whole words of it that fit only one of the names: "May Lynn" is
 * "Intern May Lynn" as long as no other name has those words. Undefined when
 * nobody fits, or more than one does.
 */
export function findName(names: Iterable<string>, input: unknown): string | undefined {
  const plain = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const wanted = plain(String(input ?? '').trim().replace(/^@/, ''));
  if (!wanted) return undefined;
  const all = [...new Set(names)];
  const whole = all.find((name) => plain(name) === wanted);
  if (whole !== undefined) return whole;
  const part = all.filter((name) => ` ${plain(name)} `.includes(` ${wanted} `));
  return part.length === 1 ? part[0] : undefined;
}
