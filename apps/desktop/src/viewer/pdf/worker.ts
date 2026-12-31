import 'pdfjs-dist/legacy/build/pdf.worker.mjs';

/** What PDF.js leaves out of a page with only these words to the console, where nobody sees them. */
const lost =
  /Unable to decode|Image exceeded|loadFont - .* failed|ignoring (errors|XObject|pattern|[Ss]hading)/;

/** So it is told to the page. PDF.js there does not listen to this message. */
console.warn = (said: unknown) => {
  if (lost.test(String(said))) postMessage('lost');
};
