// As text in this chunk: the content policy lets the page fetch nothing.
import dingbats from 'pdfjs-dist/standard_fonts/FoxitDingbats.pfb?url&inline';
import symbol from 'pdfjs-dist/standard_fonts/FoxitSymbol.pfb?url&inline';
import jbig2 from 'pdfjs-dist/wasm/jbig2.wasm?url&inline';
import openjpeg from 'pdfjs-dist/wasm/openjpeg.wasm?url&inline';

const files: Partial<Record<string, string>> = {
  'FoxitDingbats.pfb': dingbats,
  'FoxitSymbol.pfb': symbol,
  'jbig2.wasm': jbig2,
  'openjpeg.wasm': openjpeg,
};

/**
 * What PDF.js asks for to draw a scanned page, or the signs that a PDF takes for granted. The app
 * does not have the tables of old Asian fonts, whose words are then left out, and said to be.
 */
export function fileOf(name: string): Uint8Array<ArrayBuffer> {
  const text = files[name];
  if (!text) throw new Error(`The app does not have ${name}`);
  return Uint8Array.from(atob(text.slice(text.indexOf(',') + 1)), (character) =>
    character.charCodeAt(0),
  );
}
