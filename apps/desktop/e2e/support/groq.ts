import type { Page } from './page.ts';
import { until } from './until.ts';

type Answer =
  | { text: string; parts: { text: string; start: number }[] }
  | { code: string; message: string };

/**
 * A fictional Groq, in place of the command that sends the audio: with an invented key in the
 * settings, a click in a test must never reach the real one. Call `pretend` before keeping a key.
 */
export class Groq {
  private readonly page: Page;

  private constructor(page: Page) {
    this.page = page;
  }

  static async pretend(page: Page): Promise<Groq> {
    await page.run(() => {
      const real = window.fetch;
      const groq = { asked: 0, answer: null as unknown };
      Object.assign(window, { groq });
      window.fetch = async (input, init) => {
        const address = input instanceof Request ? input.url : String(input);
        if (!address.endsWith('/transcribe')) return real(input, init);
        groq.asked++;
        groq.answer = null;
        while (groq.answer === null)
          await new Promise((done) => setTimeout(done, 20));
        const answer = groq.answer as Record<string, string>;
        return new Response(JSON.stringify(answer), {
          headers: {
            'Tauri-Response': answer.text === undefined ? 'error' : 'ok',
            'content-type': 'application/json',
          },
        });
      };
    });
    return new Groq(page);
  }

  asked(): Promise<number> {
    return this.page.run(
      () => (window as unknown as { groq: { asked: number } }).groq.asked,
    );
  }

  /** Answers the request that waits, once it is there. */
  async answer(times: number, answer: Answer): Promise<void> {
    await until('Groq to be asked', async () => (await this.asked()) === times);
    await this.page.run((answer) => {
      (window as unknown as { groq: { answer: unknown } }).groq.answer = answer;
    }, answer);
  }
}
