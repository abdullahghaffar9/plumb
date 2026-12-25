/** First byte of every message between a browser and its board. */
export const MESSAGE = { sync: 0, presence: 1, left: 2, whoIsHere: 3 } as const;
