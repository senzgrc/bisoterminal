import fs from 'node:fs';
import { parseSync } from 'vite';

/** TypeScript source without comments, including JSX comments. */
export function codeOnly(file: string): string {
  const source = fs.readFileSync(file, 'utf-8');
  const { comments, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  let code = '';
  let from = 0;
  for (const { start, end } of comments) {
    code += source.slice(from, start);
    from = end;
  }
  return code + source.slice(from);
}
