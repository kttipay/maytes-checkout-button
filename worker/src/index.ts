import { handle, type Env } from './collector.js';

export { ReportStore } from './store.js';

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handle(request, env),
};
