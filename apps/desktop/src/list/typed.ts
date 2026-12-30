/** A telephone number as a person writes or pastes it. Nothing here asks WhatsApp. */
export type Typed = {
  /** `+` and the digits, as the runtime takes it. */
  phone: string;
  /** The area code that the text did not have, and the account gave. */
  added?: string;
};

/** More than these in one text is a list, and not somebody to talk to. */
const most = 3;

/** The area codes of Brazil. Many a document or an order does not begin with one. */
const area =
  '(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])';
const national = new RegExp(`^(${area})(9\\d{8}|[2-9]\\d{7})$`);
/** Not over the end of a line: the next one can begin with another number, as in a list. */
const gap = '(?:[^\\S\\n]|[().\\-]){0,3}';
/** In the middle of other words only what has an area code or a country is a number. */
const amongWords = new RegExp(
  [
    '(?<![\\p{L}\\d+/@#=_.,-])(?:',
    `(?:(?:\\+|00)?55${gap})?\\(?0?${area}${gap}(?:9${gap}\\d{4}|[2-9]\\d{3})${gap}\\d{4}`,
    `|\\+(?!55)[1-9](?:${gap}\\d){7,14}`,
    ')(?![\\p{L}\\d/@_]|[-.,]\\d)',
  ].join(''),
  'gu',
);
/** WhatsApp's own links, with the country in the number. */
const link =
  /(?:\bwa\.me\/|\bwhatsapp(?:\.com|:\/)\/send\/?\?(?:[^\s#]{0,500}?&)?phone=)(?:\+|%2B)?([\d()+.-]*\d)\S*/giu;
/** A document, a postal code and a date, which can have as many digits. */
const others =
  /^(?:\d{3}\.\d{3}\.\d{3}-\d{2}|\d{5}-\d{3}|\d{1,2}[.-]\d{1,2}[.-]\d{2,4}|\d{4}-\d{2}-\d{2})$/;

/** With an area code. A mobile without its ninth digit gets it: every one has it since 2016. */
function brazilian(digits: string): string | null {
  const [, code, rest] = national.exec(digits) ?? [];
  if (!code || !rest) return null;
  return `+55${code}${rest.length === 8 && rest[0]! > '5' ? '9' : ''}${rest}`;
}

function abroad(digits: string): string | null {
  if (digits.startsWith('55')) return brazilian(digits.slice(2));
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

/** What is only a number, without words around it. Without `+` or `00` it is of Brazil. */
function whole(text: string, code: string | null): Typed | null {
  const digits = text.replace(/\D/g, '');
  if (/^\(?\s*\+/.test(text) || digits.startsWith('00')) {
    const phone = abroad(digits.replace(/^00/, ''));
    return phone ? { phone } : null;
  }
  // As it is dialed: the zero, and also the company that carries the call.
  const local = digits.replace(/^0(?:\d\d(?=\d{10,11}$))?/, '');
  const phone =
    brazilian(local) ??
    (/^55\d{10,11}$/.test(local) ? brazilian(local.slice(2)) : null);
  if (phone) return { phone };
  return code && /^9\d{8}$/.test(digits)
    ? { phone: `+55${code}${digits}`, added: code }
    : null;
}

/** The numbers among the words of a text, each where it is written. */
export function phonesAmong(
  text: string,
): { at: number; text: string; phone: string }[] {
  // Each dash as long as it was, so that the places are those of the text.
  const plain = text.replace(/\p{Pd}/gu, (dash) => '-'.repeat(dash.length));
  return [...plain.matchAll(amongWords)].flatMap(({ 0: found, index }) => {
    const phone = whole(found, null)?.phone;
    if (!phone) return [];
    // One that opens before it and closes after other words is not of the number.
    const from = found.startsWith('(') && !found.includes(')') ? 1 : 0;
    const at = index + from;
    return { at, text: text.slice(at, index + found.length), phone };
  });
}

/**
 * Whom one of WhatsApp's own links is to, and the text it brings, which is anybody's. Null for any
 * other address, and for a link without a number, as those of a business can be.
 */
export function invitedBy(
  address: string,
): { phone: string; text: string } | null {
  if (!URL.canParse(address)) return null;
  const { hostname, pathname, searchParams, protocol } = new URL(address);
  if (!/^https?:$/.test(protocol)) return null;
  const site = hostname.replace(/^www\./, '');
  const number =
    site === 'wa.me'
      ? /^\/(?:\+|%2B)?(\d[\d().-]*)\/?$/i.exec(pathname)?.[1]
      : /^(?:(?:api|web)\.)?whatsapp\.com$/.test(site) &&
          /^\/send\/?$/.test(pathname)
        ? searchParams.get('phone')
        : null;
  const phone = number && abroad(number.replace(/\D/g, ''));
  return phone ? { phone, text: searchParams.get('text') ?? '' } : null;
}

/**
 * The numbers in a text, in its order. `account` is the number of the account that would speak:
 * a mobile without an area code gets that of the account, and says so.
 */
export function typedIn(text: string, account: string): Typed[] {
  const plain = text
    .normalize('NFKC')
    // WhatsApp and address books put invisible characters around a number.
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Pd}/gu, '-')
    .trim();
  if (others.test(plain)) return [];
  if (/^[+\d\s().-]+$/.test(plain)) {
    const one = whole(plain, /^55(\d\d)\d{8,9}$/.exec(account)?.[1] ?? null);
    if (one) return [one];
  }
  const found: { at: number; phone: string | null }[] = [];
  const rest = plain.replace(
    link,
    (all: string, number: string, at: number) => {
      found.push({ at, phone: abroad(number.replace(/\D/g, '')) });
      return ' '.repeat(all.length);
    },
  );
  found.push(...phonesAmong(rest));
  const phones = found
    .sort((one, other) => one.at - other.at)
    .flatMap(({ phone }) => phone ?? []);
  return [...new Set(phones)].slice(0, most).map((phone) => ({ phone }));
}

/** The same mobile of Brazil has two spellings: WhatsApp keeps old accounts without the ninth digit. */
const spelled = (phone: string): string =>
  phone.replace(/\D/g, '').replace(/^(55\d\d)9([6-9]\d{7})$/, '$1$2');
export const samePhone = (one: string, other: string): boolean =>
  spelled(one) === spelled(other);
