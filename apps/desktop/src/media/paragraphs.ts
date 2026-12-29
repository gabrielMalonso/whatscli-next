/** Long enough for a paragraph of its own: about four lines in a bubble. */
const enough = 180;
/** Shorter than this, the end of a text stays with what comes before it. */
const little = 60;

/** After the end of a sentence. A short word with a dot can be "Sr." or "R.", so it ends none. */
const sentence =
  /(?<=[!?…]["”’)]?|[\p{L}\d]{4}\.["”’)]?)\s+(?=["“‘(¿¡]?[\p{Lu}\d])/u;

/**
 * The words of an audio in paragraphs. They come in one piece, so it breaks between sentences.
 * The words stay the same and in the same order, so a place in the text can be found in it.
 */
export const paragraphsOf = (words: string): string[] =>
  words.split(/\s*\n\s*/).flatMap((block) => {
    const found: string[] = [];
    for (const one of block.split(sentence)) {
      const last = found.at(-1);
      if (last === undefined || last.length >= enough) found.push(one);
      else found[found.length - 1] = `${last} ${one}`;
    }
    const end = found.at(-1)!;
    if (found.length > 1 && end.length < little)
      found.splice(-2, 2, `${found.at(-2)!} ${end}`);
    return found.filter(Boolean);
  });
