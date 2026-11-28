// story: P22-03-T2 · The consumer registry: every queue consumer the worker runs. Each consumer is
// added with the story that needs it, together with its jobs.event_route rows (migration). Empty
// until the first one (notifications, transfer steps).
import type { Consumer } from './drain';

export const consumers: readonly Consumer[] = [];
