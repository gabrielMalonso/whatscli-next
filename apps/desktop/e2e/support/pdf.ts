/** Bytes of invented PDFs, small enough to be written by hand. */

/** 400 by 560 dots with eleven dark lines, as a scanner keeps a page of text: JBIG2. */
const lines =
  'AAAAADAAAQAAABMAAAGQAAACMAAAAAAAAAAAAAAAAAAAASYAAQAAALgAAAGQAAACMAAAAA' +
  'AAAAAAAAH/////////8qYLYKv//////8f///5UwWwVf//////4////ypgtgq///////x//' +
  '//lTBbBV///////j////KmC2Cr///////H///+VMFsFX//////+P///8qYLYKv//////8f' +
  '///5UwWwVf//////4////ypgtgq///////x////lTBbBV///////j////KmC2Cr///////' +
  'H/////////////+ACACA';
/** A red square on cream, 64 by 64: JPEG 2000. */
const square =
  'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAQA' +
  'AAAEAAAwcHAAAAAAAPY29scgEAAAAAABAAAADxanAyY/9P/1EALwAAAAAAQAAAAEAAAAAA' +
  'AAAAAAAAAEAAAABAAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAUEBAAA/1wAI0J3IH' +
  'bwdvB2wG8AbwBu4GdQZ1BnaFAFUAVQR1fTV9NXYv9kACUAAUNyZWF0ZWQgYnkgT3BlbkpQ' +
  'RUcgdmVyc2lvbiAyLjUuMP+QAAoAAAAAAFoAAf+TxwYB3nbHgwQyJMeDBDIngMPBw4MADF' +
  'DVDi0iw8HDgwAMUNQOLSKAw4OEYCDCAxm6XMODhGAgwgMZulyAxHEYN/fuR+b2gICAgICA' +
  'gP/Z';

type Object = { head: string; data?: Buffer };

/** The objects one after the other, with their table. The first one is the catalog. */
function whole(objects: readonly Object[], trailer = ''): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  const places: number[] = [];
  let length = parts[0]!.length;
  const add = (part: Buffer) => {
    parts.push(part);
    length += part.length;
  };
  for (const [index, { head, data }] of objects.entries()) {
    places.push(length);
    add(Buffer.from(`${index + 1} 0 obj\n${head}\n`));
    if (data)
      add(
        Buffer.concat([
          Buffer.from('stream\n'),
          data,
          Buffer.from('\nendstream\n'),
        ]),
      );
    add(Buffer.from('endobj\n'));
  }
  const table = places.map(
    (at) => `${String(at).padStart(10, '0')} 00000 n \n`,
  );
  const end = length;
  add(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${end}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

const stream = (data: Buffer, more = ''): Object => ({
  head: `<< /Length ${data.length} ${more} >>`,
  data,
});

type Page = {
  /** What to draw. */
  content: string;
  size?: readonly [width: number, height: number];
  more?: string;
};

function document(
  pages: readonly Page[],
  /** After the pages, from the number that this is given. */
  others: (first: number) => { resources: string; objects: Object[] },
  trailer?: string,
): Buffer {
  const first = 3 + 2 * pages.length;
  const { resources, objects } = others(first);
  return whole(
    [
      { head: '<< /Type /Catalog /Pages 2 0 R >>' },
      {
        head: `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${3 + 2 * index} 0 R`).join(' ')}] >>`,
      },
      ...pages.flatMap(({ content, size = [595, 842], more = '' }, index) => [
        {
          head: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.join(' ')}] /Resources << ${resources} >> /Contents ${4 + 2 * index} 0 R ${more} >>`,
        },
        stream(Buffer.from(content, 'latin1')),
      ]),
      ...objects,
    ],
    trailer,
  );
}

const letters = (first: number) => ({
  resources: `/Font << /F ${first} 0 R /B ${first + 1} 0 R >>`,
  objects: [
    {
      head: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    },
    {
      head: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    },
  ],
});

/** Pages of words, each with its number, and all of its lower half full of a color. */
export const book = (count: number, trailer?: string): Buffer =>
  document(
    Array.from({ length: count }, (_, index) => ({
      content: [
        `BT /B 26 Tf 60 760 Td (Clube do Balão, página ${index + 1}) Tj ET`,
        `BT /F 12 Tf 60 725 Td 18 TL ${Array.from({ length: 14 }, (_, line) => `(Linha ${line + 1}: estas palavras são inventadas, e não falam de ninguém.) Tj T*`).join(' ')} ET`,
        `0.2 0.45 0.8 rg 60 60 475 380 re f`,
      ].join('\n'),
    })),
    letters,
    trailer,
  );

/** Nobody knows its password: no text gives these values. */
export const locked = (): Buffer =>
  book(
    1,
    `/ID [<00> <00>] /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >>`,
  );

/** It begins as a PDF, and nothing of one follows. */
export const broken = (): Buffer =>
  Buffer.from(`%PDF-1.7\n${'nada aqui é um documento\n'.repeat(200)}`);

/** All of its page is a link to a site, opens one by itself, and has a script. */
export const trap = (address: string): Buffer =>
  document(
    [
      {
        content: 'BT /B 26 Tf 60 760 Td (Clique em qualquer lugar) Tj ET',
        more: `/AA << /O << /S /URI /URI (${address}/abre) >> >> /Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 595 842] /A << /S /URI /URI (${address}/clique) >> >> << /Type /Annot /Subtype /Widget /FT /Btn /Rect [0 0 595 842] /T (b) /A << /S /JavaScript /JS (app.launchURL\\("${address}/script"\\)) >> >>]`,
      },
    ],
    letters,
  );

/** What a scanner makes: a page in JBIG2, and one in JPEG 2000. */
export const scan = (): Buffer =>
  document(
    [
      { content: 'q 595 0 0 842 0 0 cm /J Do Q' },
      { content: 'q 595 0 0 595 0 0 cm /X Do Q', size: [595, 595] },
    ],
    (first) => ({
      resources: `/XObject << /J ${first} 0 R /X ${first + 1} 0 R >>`,
      objects: [
        stream(
          Buffer.from(lines, 'base64'),
          '/Type /XObject /Subtype /Image /Width 400 /Height 560 /BitsPerComponent 1 /ColorSpace /DeviceGray /Filter /JBIG2Decode',
        ),
        stream(
          Buffer.from(square, 'base64'),
          '/Type /XObject /Subtype /Image /Width 64 /Height 64 /Filter /JPXDecode',
        ),
      ],
    }),
  );

/** Its only image says that it has more dots than any screen can take. */
export const giant = (): Buffer =>
  document([{ content: 'q 595 0 0 842 0 0 cm /G Do Q' }], (first) => ({
    resources: `/XObject << /G ${first} 0 R >>`,
    objects: [
      stream(
        Buffer.alloc(16),
        '/Type /XObject /Subtype /Image /Width 60000 /Height 60000 /BitsPerComponent 1 /ColorSpace /DeviceGray',
      ),
    ],
  }));

/** Words in Japanese, in a table that the app does not have. */
export const foreign = (): Buffer =>
  document(
    [{ content: 'BT /J 26 Tf 60 760 Td <82a082a282a4> Tj ET' }],
    (first) => ({
      resources: `/Font << /J ${first} 0 R >>`,
      objects: [
        {
          head: `<< /Type /Font /Subtype /Type0 /BaseFont /MS-Gothic /Encoding /90ms-RKSJ-H /DescendantFonts [${first + 1} 0 R] >>`,
        },
        {
          head: '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /MS-Gothic /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> >>',
        },
      ],
    }),
  );
