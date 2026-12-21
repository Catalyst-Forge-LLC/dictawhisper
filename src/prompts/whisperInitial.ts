import { myWordKey, type MyWordEntry } from '../shared/myWords.ts';

// Whisper treats this as preceding transcript context, not chat instructions.
// Instruction prose can be echoed as speech, especially with weak/noisy audio.
// Leave it empty unless the operator has supplied vocabulary hints.
export function buildWhisperInitialPrompt(promptTerms: string[] = [], myWords: MyWordEntry[] = []): string {
  const terms = promptTerms.map((term) => String(term || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Keep personal hints short, and add whole preferred spellings only.
  const preferred: string[] = [];
  const managed = new Set<string>();
  let characters = 0;
  for (const { spelling, aliases } of myWords) {
    const key = myWordKey(spelling);
    if (!key || managed.has(key) || characters + spelling.length + 2 > 360) continue;
    preferred.push(spelling);
    for (const word of [spelling, ...aliases]) managed.add(myWordKey(word));
    characters += spelling.length + 2;
  }
  const configured = [...new Set(terms)].filter(term => !managed.has(myWordKey(term)));
  return [...configured, ...preferred].join(', ');
}
