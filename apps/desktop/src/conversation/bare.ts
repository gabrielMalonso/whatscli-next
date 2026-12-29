/** Where the names of sites and of mail servers end: the countries, then the common others. */
const endings = new Set(
  (
    'ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ' +
    'ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm ' +
    'fo fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it ' +
    'je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn ' +
    'mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps ' +
    'pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj ' +
    'tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw ' +
    'com net org edu gov mil int info biz name pro mobi app dev online site website web page blog store shop club ' +
    'cloud digital tech art music email news live link social media agency studio design world space top vip xyz'
  ).split(' '),
);

/** What can be an address without `http`: from the start of a word, up to a dot and on. Emoji end in the two marks that are let through. */
export const bareStart =
  '(?<![\\p{L}\\p{N}\\u200d_.@%+/-]|(?![\\ufe0f\\u20e3])\\p{M})[a-z0-9][a-z0-9_%+@-]*\\.[a-z0-9._%+@-]*';

const host = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,})$/i;
const isHost = (name: string): boolean =>
  endings.has(host.exec(name)?.[1]?.toLowerCase() ?? '');

/**
 * What opens for an address written without `http`, as in WhatsApp Web: a site
 * with its path, or somebody's mail. A file name or a word after a dot is
 * neither. `word` matched `bareStart` between `before` and `after`.
 */
export function bareLink(
  before: string,
  word: string,
  after: string,
): { text: string; before: 'https://' | 'mailto:' } | null {
  // The rest of a longer name, which would be somebody else's.
  if (/^[\p{L}\p{N}\p{M}\u200d]/u.test(after)) return null;
  const name = word.replace(/(?<![._%+@-])[._%+@-]+$/, '');
  const [mailbox, server, ...more] = name.split('@');
  if (server !== undefined)
    return !more.length &&
      !/[\p{L}\p{N}\p{M}]['’&!#$*=?^{|}~]$/u.test(before) &&
      !/[.%]$|\.\.|%/.test(mailbox!) &&
      isHost(server)
      ? { text: name, before: 'mailto:' }
      : null;
  if (!isHost(name)) return null;
  const path =
    name === word ? /^(?::\d{1,5}(?!\d))?(?:[/?#]\S*)?/.exec(after)![0] : '';
  return { text: name + path, before: 'https://' };
}
