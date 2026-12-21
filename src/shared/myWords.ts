export const MY_WORD_LENGTH_LIMIT = 80;
export const MY_WORD_ALIAS_LIMIT = 8;
export const MY_WORD_ENTRY_LIMIT = 100;

export type MyWordEntry = {
  id: string;
  spelling: string;
  aliases: string[];
};

export type MyWordsSnapshot = {
  revision: string;
  entries: MyWordEntry[];
};

/** Match word-search tokens without turning similarly spelled names into aliases. */
export function myWordKey(value: string) {
  return (value.normalize('NFKD').toLowerCase()
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC').match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) || []).join(' ');
}
