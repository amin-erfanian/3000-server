/**
 * Minimal in-process semaphore: at most `max` callers run `use(fn)` at the same time,
 * the rest wait in FIFO order.
 */
const createSemaphore = (max) => {
  let active = 0;
  const queue = [];

  const release = () => {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  };

  const acquire = () =>
    new Promise((resolve) => {
      const start = () => {
        active += 1;
        resolve();
      };
      active < max ? start() : queue.push(start);
    });

  const use = async (fn) => {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  };

  return { use, get active() { return active; }, get waiting() { return queue.length; } };
};

module.exports = createSemaphore;
