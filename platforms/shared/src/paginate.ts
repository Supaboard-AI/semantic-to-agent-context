/** Walking paged APIs (docs/plans/platforms.md §4). */
import { stableStringify } from "@s2ac/core";

export interface Page<T, C> {
  items: T[];
  /** The cursor for the next page; absent on the last page. */
  next?: C | undefined;
}

export interface PageLimits {
  maxPages?: number;
  maxItems?: number;
}

export interface Paged<T> {
  items: T[];
  pages: number;
  /** False when a limit stopped the walk early; record a `partial` coverage entry. */
  complete: boolean;
}

export class PaginationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaginationError";
  }
}

/**
 * Calls `fetchPage` until there is no next cursor, a page is empty, or a limit is reached. A
 * cursor seen twice throws, so an API that ignores the cursor can't loop forever.
 */
export async function collectPages<T, C>(
  fetchPage: (cursor: C | undefined, pageIndex: number) => Promise<Page<T, C>>,
  limits: PageLimits = {},
): Promise<Paged<T>> {
  const maxPages = limits.maxPages ?? Number.POSITIVE_INFINITY;
  const maxItems = limits.maxItems ?? Number.POSITIVE_INFINITY;
  const seen = new Set<string>();
  const items: T[] = [];
  let cursor: C | undefined;
  let pages = 0;
  while (true) {
    const page = await fetchPage(cursor, pages);
    pages++;
    items.push(...page.items);
    if (page.next === undefined || page.items.length === 0) return { items, pages, complete: true };
    if (items.length >= maxItems) {
      return { items: items.slice(0, maxItems), pages, complete: false };
    }
    if (pages >= maxPages) return { items, pages, complete: false };
    const key = stableStringify(page.next);
    if (seen.has(key)) throw new PaginationError(`cursor repeated after ${pages} page(s)`);
    seen.add(key);
    cursor = page.next;
  }
}

/** `limit`/`offset` paging: the next offset, unless the page was short or `total` is reached. */
export function offsetPage<T>(
  offset: number,
  limit: number,
  items: T[],
  total?: number,
): Page<T, number> {
  const end = offset + items.length;
  const done = items.length < limit || (total !== undefined && end >= total);
  return done ? { items } : { items, next: end };
}

export interface RelayConnection<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor?: string | null };
}

/** GraphQL cursor paging (`first`/`after`), e.g. the Tableau Metadata API. */
export function relayPage<T>(connection: RelayConnection<T>): Page<T, string> {
  const { hasNextPage, endCursor } = connection.pageInfo;
  return hasNextPage && endCursor
    ? { items: connection.nodes, next: endCursor }
    : {
        items: connection.nodes,
      };
}

export interface ContinuationBody<T> {
  value: T[];
  continuationToken?: string | null;
  continuationUri?: string | null;
}

/** Fabric REST paging: follow `continuationUri` (or pass `continuationToken`) until it's absent. */
export function continuationPage<T>(body: ContinuationBody<T>): Page<T, string> {
  const next = body.continuationUri || body.continuationToken;
  return next ? { items: body.value, next } : { items: body.value };
}
