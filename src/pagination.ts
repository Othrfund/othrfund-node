import type { Page } from "./types.ts";

/**
 * What a `list` method returns. Await it for one page, or walk every item of
 * every page with `for await`, which follows `next_cursor`:
 *
 *   const page = await othrfund.referrals.list({ limit: 20 });
 *   for await (const referral of othrfund.referrals.list({ status: "screening" })) …
 *
 * Nothing is fetched until it is awaited or iterated.
 */
export class PagePromise<T> implements PromiseLike<Page<T>>, AsyncIterable<T> {
  #fetchPage: (after: string | undefined) => Promise<Page<T>>;
  #after: string | undefined;
  #first: Promise<Page<T>> | undefined;

  constructor(fetchPage: (after: string | undefined) => Promise<Page<T>>, after?: string) {
    this.#fetchPage = fetchPage;
    this.#after = after;
  }

  #firstPage(): Promise<Page<T>> {
    this.#first ??= this.#fetchPage(this.#after);
    return this.#first;
  }

  // biome-ignore lint/suspicious/noThenProperty: a PagePromise is awaited like a Promise on purpose.
  then<A = Page<T>, B = never>(
    onFulfilled?: ((page: Page<T>) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.#firstPage().then(onFulfilled, onRejected);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    let page = await this.#firstPage();
    for (;;) {
      yield* page.data;
      if (!page.has_more || !page.next_cursor) return;
      page = await this.#fetchPage(page.next_cursor);
    }
  }
}
