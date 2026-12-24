/** Waits inside an action. Its own module so a test can move the clock instead of waiting. */
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
