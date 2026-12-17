import { handle, type Context, type Env } from './collector.js';

export { ReportStore } from './store.js';

export default {
  fetch: (request: Request, env: Env, context: Context): Promise<Response> => handle(request, env, context),
};
