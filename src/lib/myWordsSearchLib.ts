import { myWordKey, type MyWordEntry } from '../shared/myWords.ts';

type QueryPart = { token: string } | { spellings: string[][] };

export function spelledTokens(text: string): string[] {
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) || [];
}

/** Preserve a managed name as one exact phrase, including inside a longer query. */
export function glossaryQueryParts(query: string, entries: MyWordEntry[]): QueryPart[] | null {
  if (!entries.length) return null;
  const vocabulary = new Map<string, string[][]>();
  let longest = 0;
  for (const { spelling, aliases } of entries) {
    const originals = [spelling, ...aliases].map(spelledTokens).filter(tokens => tokens.length);
    for (const name of originals) {
      const key = myWordKey(name.join(' '));
      vocabulary.set(key, originals);
      longest = Math.max(longest, name.length, key.split(' ').length);
    }
  }
  const tokens = spelledTokens(query);
  const folded = tokens.map(myWordKey);
  const parts: QueryPart[] = [];
  let recognized = false;
  for (let offset = 0; offset < tokens.length;) {
    let width = Math.min(longest, tokens.length - offset);
    let spellings: string[][] | undefined;
    while (width > 0) {
      spellings = vocabulary.get(folded.slice(offset, offset + width).join(' '));
      if (spellings) break;
      width -= 1;
    }
    if (spellings) {
      recognized = true;
      parts.push({ spellings });
      offset += width;
    } else {
      const token = tokens[offset++];
      if (token.length > 1 || /\p{L}/u.test(token)) parts.push({ token });
    }
  }
  return recognized ? parts : null;
}
