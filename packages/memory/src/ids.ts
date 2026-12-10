/** Ids and timestamps in one place, so every row in the database looks alike. */
export const now = (): string => new Date().toISOString();

export const id = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`;
