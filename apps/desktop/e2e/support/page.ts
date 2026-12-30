import { until } from './until.ts';

/** The key that WebDriver gives to elements. */
const reference = 'element-6066-11e4-a52e-4f735466cecf';
export type Element = { [reference]: string };
/** A reference is the element itself in the page, and an element is a reference out of it. */
type Inside<Value> = Value extends Element ? HTMLElement : Value;
type InPage<Values extends unknown[]> = {
  [At in keyof Values]: Inside<Values[At]>;
};
/** WebDriver has no `undefined`: it arrives as null. */
type OutOfPage<Value> = Value extends globalThis.Element
  ? Element
  : Value extends globalThis.Element[]
    ? Element[]
    : Value extends undefined
      ? null
      : Value;

/** What can have each role here. The name that WebKit computes decides among them. */
const candidates = {
  button: 'button, [role=button]',
  link: '[role=link]',
  tab: '[role=tab]',
  option: '[role=option]',
  combobox: '[role=combobox]',
  searchbox: '[role=searchbox]',
  textbox: 'textarea, input[type=text]:not([role])',
  menuitem: '[role=menuitem]',
  menuitemradio: '[role=menuitemradio]',
  slider: 'input[type=range], [role=slider]',
  checkbox: 'input[type=checkbox]',
  radio: 'input[type=radio]',
  switch: '[role=switch]',
  dialog: 'dialog, [role=dialog]',
  group: '[role=group]',
  alert: '[role=alert]',
  listbox: '[role=listbox]',
  progressbar: '[role=progressbar]',
  region: 'section[aria-label], [role=region]',
} as const;
export type Role = keyof typeof candidates;

const keys = {
  Enter: '\uE007',
  Backspace: '\uE003',
  Escape: '\uE00C',
  Tab: '\uE004',
  ArrowLeft: '\uE012',
  ArrowDown: '\uE015',
  ArrowUp: '\uE013',
  ArrowRight: '\uE014',
  PageUp: '\uE00E',
  Home: '\uE011',
  End: '\uE010',
  Delete: '\uE017',
  Control: '\uE009',
  Shift: '\uE008',
  Alt: '\uE00A',
} as const;
/** In pixels of the window. */
type Box = [left: number, top: number, right: number, bottom: number];
type Key = keyof typeof keys | (string & {});

/**
 * What needs Shift. After a click with the right button the driver no longer holds it by itself,
 * and loses every letter that has no key of its own: "Até" came out as "at".
 */
const shifted = /[A-Z~!@#$%^&*()_+{}|:"<>?]/;

/** What a click says when the page was drawn again meanwhile. Nothing was clicked. */
const moved =
  /stale element|no such element|not interactable|intercepted|not reached/;
/** The same for a row of a list, which slides over another as things arrive: a press alone does nothing. */
export const movedRow = new RegExp(`${moved.source}|let go over`);

/**
 * Says what keeps the pointer from an element, or null. When its middle is out of what scrolls
 * around it, brings it there, for the next time.
 */
const reaching = `const [element, done] = arguments;
  const place = () => {
    const { left, right, top, bottom } =
      element.getClientRects()[0] ?? element.getBoundingClientRect();
    return [Math.max(left, 0), Math.min(right, innerWidth),
      Math.max(top, 0), Math.min(bottom, innerHeight)];
  };
  const before = place().join();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!element.isConnected) return done(null); // The driver says so.
    const now = place();
    if (now.join() !== before) return done('it moves');
    const [left, right, top, bottom] = now;
    const there = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    if (there && element.contains(there)) return done(null);
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    done('under ' + (there ? there.outerHTML.slice(0, 80) : 'nothing'));
  }));`;

/**
 * Keeps the next click for an element, until `clicked` says what was wrong with it, or null. The page
 * can move between the last look and the press, or between it and the release. A press on something
 * else is kept from the app, but for what already listens on the whole window, such as an open menu.
 */
const guarding = (element: HTMLElement): void => {
  const names = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  let wrong: string | null = null;
  let isKept = false;
  const hear = (event: Event) => {
    const target = event.target as HTMLElement;
    const isThere = element.contains(target);
    const it = target.outerHTML.slice(0, 80);
    if (event.type === 'pointerdown' && !isThere) {
      isKept = true;
      wrong = `not reached: under ${it}`;
    }
    // One that leaves as it is pressed did what it does.
    if (event.type === 'click' && !isThere && element.isConnected)
      wrong ??= `let go over ${it}`;
    if (!isKept) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const name of names) window.addEventListener(name, hear, true);
  Object.assign(window, {
    clicked: () => {
      for (const name of names) window.removeEventListener(name, hear, true);
      return wrong;
    },
  });
};

/** The app's window, through WebKit's own WebDriver, as a person sees and uses it. */
export class Page {
  private readonly url: string;
  /** How far the wheel was turned in all. */
  private turned = 0;
  private rightClicked = false;

  private constructor(url: string) {
    this.url = url;
  }

  static async open(driver: string, binary: string): Promise<Page> {
    const { sessionId } = await request<{ sessionId: string }>(
      'POST',
      `${driver}/session`,
      {
        capabilities: {
          alwaysMatch: { 'webkitgtk:browserOptions': { binary, args: [] } },
        },
      },
    );
    return new Page(`${driver}/session/${sessionId}`);
  }

  /** Closes the window, so the app ends as when the person closes it. */
  async close(): Promise<void> {
    await request('DELETE', this.url);
  }

  /** Runs in the page, so it can use nothing from outside but its arguments. */
  run<Result, Arguments extends unknown[]>(
    script: (...values: InPage<Arguments>) => Result,
    ...args: Arguments
  ): Promise<OutOfPage<Result>> {
    return request('POST', `${this.url}/execute/sync`, {
      script: `return (${script})(...arguments)`,
      args,
    });
  }

  /**
   * Waits for the window to draw what the app did so far. Where the app scrolled to counts only
   * then: until that, a turn of the wheel would be lost.
   */
  async drawn(): Promise<void> {
    await request('POST', `${this.url}/execute/async`, {
      script: `const [done] = arguments;
        requestAnimationFrame(() => requestAnimationFrame(() => done()));`,
      args: [],
    });
  }

  /**
   * Every element drawn with this role and name, and not inert, in the order of the page. Looks
   * again when one leaves meanwhile: the page draws, and each of them is asked for its name.
   */
  all(role: Role, name: string | RegExp, inside?: Element): Promise<Element[]> {
    return until(`every ${role} ${name}`, () =>
      this.allNow(role, name, inside),
    );
  }

  /** Each name is a call to the driver, so whoever wants one element asks for no more than that. */
  private async allNow(
    role: Role,
    name: string | RegExp,
    inside?: Element,
    most = Infinity,
  ): Promise<Element[]> {
    const shown = await this.run(
      (selector, inside, words) => {
        /** All that a name can be made of: each word whole, in one of these. No style adds any. */
        const said = (element: HTMLElement): string =>
          [element, ...element.querySelectorAll<HTMLElement>('*')]
            .flatMap((part) => [
              ...['aria-label', 'alt', 'title', 'placeholder', 'value'].map(
                (from) => part.getAttribute(from),
              ),
              (part as HTMLInputElement).value,
              ...(part.getAttribute('aria-labelledby') ?? '')
                .split(' ')
                .map(
                  (id: string) =>
                    id && document.getElementById(id)?.textContent,
                ),
              ...[...((part as HTMLInputElement).labels ?? [])].map(
                (label) => label.textContent,
              ),
            ])
            .concat(element.textContent)
            .join(' ');
        return [...(inside ?? document).querySelectorAll(selector)].filter(
          (element) => {
            if (
              !element.checkVisibility({ visibilityProperty: true }) ||
              // Such as the picture of a menu that closes, which nobody reaches.
              element.closest('[inert]') ||
              // What is behind an open window can only be seen.
              !(
                inside ||
                !document.querySelector('dialog:modal') ||
                element.closest('dialog:modal')
              )
            )
              return false;
            const text = words.length ? said(element as HTMLElement) : '';
            return words.every((word) => text.includes(word));
          },
        );
      },
      candidates[role] as string,
      inside ?? null,
      typeof name === 'string' ? name.split(/\s+/) : [],
    );
    const found: Element[] = [];
    for (const element of shown) {
      if (found.length >= most) break;
      const url = `${this.url}/element/${element[reference]}`;
      const label = (
        await request<string>('GET', `${url}/computedlabel`)
      ).replace(/\s+/g, ' ');
      if (typeof name === 'string' ? label !== name : !name.test(label))
        continue;
      if ((await request('GET', `${url}/computedrole`)) === role)
        found.push(element);
    }
    return found;
  }

  /** The first one that is there now. */
  async first(
    role: Role,
    name: string | RegExp,
    inside?: Element,
  ): Promise<Element | undefined> {
    return (await this.allNow(role, name, inside, 1))[0];
  }

  /** The first one, as soon as there is one. */
  find(role: Role, name: string | RegExp, inside?: Element): Promise<Element> {
    return until(`${role} ${name}`, () => this.first(role, name, inside));
  }

  /** Waits until there is none. */
  async gone(role: Role, name: string | RegExp): Promise<void> {
    await until(
      `no ${role} ${name}`,
      async () => (await this.all(role, name)).length === 0,
    );
  }

  /** The first one, as soon as it can be clicked. */
  async click(
    role: Role,
    name: string | RegExp,
    inside?: Element,
  ): Promise<void> {
    await until(
      `a click on ${role} ${name}`,
      async () => {
        const element = await this.first(role, name, inside);
        // A click on a disabled one is lost without a word.
        if (!element || (await this.isDisabled(element))) return false;
        await this.reachNow(element);
        await this.clickNow(element);
        return true;
      },
      undefined,
      role === 'option' ? movedRow : moved,
    );
  }

  private isDisabled(element: Element): Promise<boolean> {
    return this.run((element) => element.matches(':disabled'), element);
  }

  async clickOn(element: Element): Promise<void> {
    await until(
      'a click on an element',
      async () => {
        await this.reachNow(element);
        await this.clickNow(element);
        return true;
      },
      undefined,
      /not reached|intercepted/,
    );
  }

  /** The driver's own click. Fails when it does not fall on the element. */
  private async clickNow(element: Element): Promise<void> {
    await this.run(guarding, element);
    const url = `${this.url}/element/${element[reference]}`;
    const refused = await request('POST', `${url}/click`, {}).then(
      () => null,
      (error: unknown) => error,
    );
    const wrong = await this.run(() =>
      (window as unknown as { clicked: () => string | null }).clicked(),
    );
    if (refused) throw refused as Error;
    if (wrong !== null) throw new Error(wrong);
  }

  /** Waits for the pointer to be able to go to an element. */
  private async reach(element: Element): Promise<void> {
    await until(
      'the pointer to reach an element',
      async () => {
        await this.reachNow(element);
        return true;
      },
      undefined,
      /not reached/,
    );
  }

  /**
   * Fails unless the pointer can go to an element, as that of a person does: it is on screen, with
   * nothing over its middle, and in the same place for two frames. The driver scrolls to it and
   * clicks at once, before the page hears of the scroll: the click then lands on what came there.
   *
   * Only the mouse waits. A key goes to what has the keyboard, and the app must be ready for it
   * before the next frame: a wait here would hide it when it is not.
   */
  private async reachNow(element: Element): Promise<void> {
    const why = await request<string | null>(
      'POST',
      `${this.url}/execute/async`,
      { script: reaching, args: [element] },
    );
    if (why !== null) throw new Error(`not reached: ${why}`);
  }

  /** Waits for a text on screen, in the whole window or inside one element. */
  async see(text: string, inside?: Element): Promise<void> {
    await until(`"${text}" on screen`, () => this.sees(text, inside));
  }

  sees(text: string, inside?: Element): Promise<boolean> {
    return this.run(
      (wanted, element) =>
        // A page that is still coming has no body.
        (element ?? document.body)?.innerText
          .replace(/\s+/g, ' ')
          .includes(wanted) ?? false,
      text,
      inside ?? null,
    );
  }

  /** Asks something inside the first frame of the first frame, as deep as `depth` says. */
  async inFrame<T>(depth: number, ask: () => Promise<T>): Promise<T> {
    const go = (id: number | null) =>
      request('POST', `${this.url}/frame`, { id });
    try {
      for (let level = 0; level < depth; level++) await go(0);
      return await ask();
    } finally {
      await go(null);
    }
  }

  /** Presses the keys together, and lets them go. */
  async press(...names: Key[]): Promise<void> {
    const values = names.map((name) => keys[name as keyof typeof keys] ?? name);
    await this.act({
      type: 'key',
      id: 'keyboard',
      actions: [
        ...values.map((value) => ({ type: 'keyDown', value })),
        ...values.toReversed().map((value) => ({ type: 'keyUp', value })),
      ],
    });
  }

  /** Presses a key and keeps it down, until the returned function runs. */
  async hold(name: keyof typeof keys): Promise<() => Promise<void>> {
    const turn = (type: 'keyDown' | 'keyUp') =>
      this.act({
        type: 'key',
        id: 'keyboard',
        actions: [{ type, value: keys[name] }],
      });
    await turn('keyDown');
    return () => turn('keyUp');
  }

  /** Types into what has the keyboard, one key at a time. In CI, `ç` does not come out. */
  async type(text: string): Promise<void> {
    if (this.rightClicked && /[^ -~]/.test(text))
      throw new Error(`The driver cannot type "${text}" after a right click`);
    await this.act({
      type: 'key',
      id: 'keyboard',
      actions: Array.from(text).flatMap((value) => {
        const key = [
          { type: 'keyDown', value },
          { type: 'keyUp', value },
        ];
        return shifted.test(value)
          ? [
              { type: 'keyDown', value: keys.Shift },
              ...key,
              { type: 'keyUp', value: keys.Shift },
            ]
          : key;
      }),
    });
  }

  /**
   * The key that ends an accent, as WebKit on a Mac sends it: only the 229 tells that it was not
   * for the app. The driver composes nothing, so this is made by hand. Says whether the app took it.
   */
  endAccent(key: 'Enter' | 'ArrowDown'): Promise<boolean> {
    return this.run((key) => {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'keyCode', { value: 229 });
      return !document.activeElement!.dispatchEvent(event);
    }, key);
  }

  /** Turns the mouse wheel over an element: down, or up when negative. */
  async wheel(
    over: Element | { x: number; y: number },
    pixels: number,
  ): Promise<void> {
    // The driver turns it by the difference from the last time: the same number again is
    // nothing, and letting the wheel go turns it back.
    this.turned += pixels;
    await this.act({
      type: 'wheel',
      id: 'wheel',
      actions: [
        {
          type: 'scroll',
          deltaX: 0,
          deltaY: this.turned,
          duration: 0,
          ...(reference in over
            ? { x: 0, y: 0, origin: over }
            : { x: Math.round(over.x), y: Math.round(over.y) }),
        },
      ],
    });
    // The page hears that it scrolled only with the next frame.
    await this.drawn();
  }

  /**
   * Clicks the middle of an element with the right button. In CI, the driver then typed a capital
   * as a small letter, which a real keyboard does not: type small ones after it.
   */
  async rightClick(over: Element): Promise<void> {
    this.rightClicked = true;
    await this.reach(over);
    // The driver lets go of the left button in place of this one, which makes a click that no mouse
    // does. It reaches what is under the corner of the menu that opened.
    await this.run(() => {
      const drop = (event: Event) => event.stopImmediatePropagation();
      addEventListener('click', drop, { capture: true });
      addEventListener(
        'right-clicked',
        () => removeEventListener('click', drop, { capture: true }),
        { once: true },
      );
    });
    await this.mouse(
      { type: 'pointerMove', x: 0, y: 0, duration: 0, origin: over },
      { type: 'pointerDown', button: 2 },
      { type: 'pointerUp', button: 2 },
    );
    await this.run(() => dispatchEvent(new Event('right-clicked')));
  }

  /** Puts the pointer over an element. */
  async hover(over: Element): Promise<void> {
    await this.reach(over);
    await this.mouse({
      type: 'pointerMove',
      x: 0,
      y: 0,
      duration: 0,
      origin: over,
    });
  }

  /** Clicks a place of the window, whatever is there, once or more in a row. */
  async clickAt(x: number, y: number, times = 1): Promise<void> {
    await this.mouse(
      { type: 'pointerMove', x, y, duration: 0 },
      ...Array.from({ length: times }, () => [
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
      ]).flat(),
    );
  }

  /** Drags from the middle of an element to past its right edge, and goes on there for a while. */
  async dragOut(from: Element): Promise<void> {
    const width = await this.run((element) => {
      const { scrollIntoView, offsetWidth } = element;
      scrollIntoView.call(element, { block: 'nearest' });
      return offsetWidth;
    }, from);
    const to = (x: number) => ({
      type: 'pointerMove',
      x: Math.round(x),
      y: 0,
      duration: 0,
      origin: from,
    });
    const pause = { type: 'pause', duration: 100 };
    const beyond = Array.from({ length: 10 }, (_, at) => [
      to(width / 2 + 4 + at),
      pause,
    ]);
    await this.mouse(
      to(0),
      { type: 'pointerDown', button: 0 },
      pause,
      ...beyond.flat(),
      { type: 'pointerUp', button: 0 },
    );
  }

  /** Moves the mouse to a place in the window, and then presses or lets go its button. */
  async point(
    { x, y }: { x: number; y: number },
    button?: 'down' | 'up',
  ): Promise<void> {
    await this.mouse(
      {
        type: 'pointerMove',
        x: Math.round(x),
        y: Math.round(y),
        duration: 0,
      },
      ...(button
        ? [
            {
              type: button === 'down' ? 'pointerDown' : 'pointerUp',
              button: 0,
            },
          ]
        : []),
    );
  }

  private mouse(...actions: object[]): Promise<void> {
    return this.act({
      type: 'pointer',
      id: 'mouse',
      parameters: { pointerType: 'mouse' },
      actions,
    });
  }

  private async act(source: object): Promise<void> {
    await request('POST', `${this.url}/actions`, { actions: [source] });
  }

  async resize(width: number, height: number): Promise<void> {
    await request('POST', `${this.url}/window/rect`, { width, height });
    await until(`a window of ${width} by ${height}`, () =>
      this.run(
        (width, height) => innerWidth === width && innerHeight === height,
        width,
        height,
      ),
    );
    // The page hears of it after it has the size, and then closes what floats.
    await this.drawn();
  }

  /** How many pixels of a part of the screen changed between two screenshots. */
  changed(
    before: Buffer,
    after: Buffer,
    [left, top, right, bottom]: Box,
  ): Promise<number> {
    return request('POST', `${this.url}/execute/async`, {
      script: `const [images, x, y, width, height, done] = arguments;
        Promise.all(images.map(async (image) => {
          const bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const drawing = canvas.getContext('2d');
          drawing.drawImage(await createImageBitmap(new Blob([bytes])), -x, -y);
          return new Uint32Array(drawing.getImageData(0, 0, width, height).data.buffer);
        })).then(([one, other]) => done(one.filter((pixel, at) => pixel !== other[at]).length));`,
      args: [
        [before, after].map((image) => image.toString('base64')),
        left,
        top,
        right - left,
        bottom - top,
      ],
    });
  }

  async screenshot(): Promise<Buffer> {
    const image = await request<string>('GET', `${this.url}/screenshot`);
    return Buffer.from(image, 'base64');
  }
}

async function request<T>(
  method: string,
  url: string,
  body?: object,
): Promise<T> {
  const response = await fetch(url, {
    method,
    signal: AbortSignal.timeout(30_000),
    ...(body && { body: JSON.stringify(body) }),
  });
  const { value } = (await response.json()) as {
    value: T & { error?: string; message?: string };
  };
  if (!response.ok) throw new Error(`${value.error}: ${value.message}`);
  return value;
}
