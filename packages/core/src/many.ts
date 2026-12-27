/** What came of doing the same thing to many. */
export interface ManyChanged {
  changed: number[];
  /** The ones that stayed as they were, and why. */
  failed: { id: number; error: unknown }[];
}

/** Does something to each one, once. One that fails doesn't stop the rest. */
export async function changeEach(
  ids: number[],
  change: (id: number) => Promise<unknown>,
): Promise<ManyChanged> {
  const result: ManyChanged = { changed: [], failed: [] };
  for (const id of new Set(ids)) {
    try {
      await change(id);
      result.changed.push(id);
    } catch (error) {
      result.failed.push({ id, error });
    }
  }
  return result;
}
