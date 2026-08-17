const DEFAULT_STOP_WORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "will", "would", "could",
  "should", "may", "might", "shall", "can", "need", "dare", "ought",
  "used", "to", "of", "in", "for", "on", "with", "at", "by", "from",
  "as", "into", "through", "during", "before", "after", "above", "below",
  "between", "out", "off", "over", "under", "again", "further", "then",
  "once", "here", "there", "when", "where", "why", "how", "all", "each",
  "every", "both", "few", "more", "most", "other", "some", "such", "no",
  "nor", "not", "only", "own", "same", "so", "than", "too", "very",
  "just", "because", "but", "and", "or", "if", "while", "this", "that",
  "these", "those", "it", "its", "i", "we", "you", "they", "he", "she",
  "what", "which", "who", "whom", "think", "thought", "about",
]);

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function tokenizeTerms(text: string, stopWords: ReadonlySet<string> = DEFAULT_STOP_WORDS): string[] {
  const chunks = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const terms: string[] = [];

  for (const chunk of chunks) {
    if (CJK_CHARACTER.test(chunk)) {
      const characters = [...chunk];
      if (characters.length === 1) {
        terms.push(chunk);
        continue;
      }
      for (let size = 2; size <= Math.min(4, characters.length); size++) {
        for (let index = 0; index <= characters.length - size; index++) {
          terms.push(characters.slice(index, index + size).join(""));
        }
      }
      continue;
    }

    if (chunk.length > 2 && !stopWords.has(chunk)) {
      terms.push(chunk);
    }
  }

  return terms;
}

export function tokenizeSet(text: string, stopWords?: ReadonlySet<string>): Set<string> {
  return new Set(tokenizeTerms(text, stopWords));
}
