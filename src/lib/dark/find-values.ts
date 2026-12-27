/**
 * Every place where one of the values occurs; of those that end at the same place, only the longest.
 * Aho-Corasick: one pass, so the time follows the size of the text and the values, not their number.
 */
export function findValues(text: string, values: Iterable<string>): Array<{ start: number; end: number; value: string }> {
  // A node is a beginning of some value. `next` holds its children, `fail` its longest ending that is also a node.
  const next: Array<Map<number, number>> = [new Map()];
  const fail: number[] = [0];
  const longest: string[] = [''];

  for (const value of values) {
    let node = 0;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      let child = next[node].get(code);
      if (child === undefined) {
        child = next.push(new Map()) - 1;
        fail.push(0);
        longest.push('');
        next[node].set(code, child);
      }
      node = child;
    }
    longest[node] = value;
  }

  const step = (from: number, code: number): number => {
    let node = from;
    while (node !== 0 && !next[node].has(code)) node = fail[node];
    return next[node].get(code) ?? 0;
  };

  // Shorter beginnings first, because `fail` always points to a shorter one.
  const queue = [...next[0].values()];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    for (const [code, child] of next[node]) {
      fail[child] = step(fail[node], code);
      longest[child] ||= longest[fail[child]];
      queue.push(child);
    }
  }

  const found: Array<{ start: number; end: number; value: string }> = [];
  let node = 0;
  for (let i = 0; i < text.length; i++) {
    node = step(node, text.charCodeAt(i));
    const value = longest[node];
    if (value) found.push({ start: i + 1 - value.length, end: i + 1, value });
  }
  return found;
}
