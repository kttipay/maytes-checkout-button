import { renderButton } from './button.js';
import { assertLaunchMode, assertRedirectOverlay, launchCheckout, release } from './launch.js';
import { isValidEnvironment } from './env.js';
import { MaytesError, MaytesErrorCode } from './errors.js';
import { makeRedirect, normalizeBaseUrl } from './redirect.js';
import { reportingMode } from './report.js';
import { createInstanceState } from './state.js';
import type {
  MaytesFactory,
  MaytesInternalOptions,
  MaytesOptions,
  MaytesSDK,
} from './types.js';

function validateOptions(options: MaytesOptions): void {
  if (typeof options !== 'object' || options === null) {
    throw new MaytesError(MaytesErrorCode.Config, 'Maytes() requires an options object');
  }
  if (typeof options.createCheckout !== 'function') {
    throw new MaytesError(
      MaytesErrorCode.Config,
      'Maytes({ createCheckout }) must be an async function returning { checkoutId }',
    );
  }
  if (!isValidEnvironment(options.environment)) {
    throw new MaytesError(
      MaytesErrorCode.Config,
      "Maytes({ environment }) must be 'sandbox' or 'production'",
    );
  }
}

function validateInternalOptions(internal: MaytesInternalOptions | undefined): void {
  if (internal === undefined) return;
  if (internal.baseUrl !== undefined) normalizeBaseUrl(internal.baseUrl);
}

export const Maytes: MaytesFactory = (options, internal) => {
  validateOptions(options);
  validateInternalOptions(internal);

  const state = createInstanceState(options, internal);
  const { checkoutUrl, redirectToCheckout } = makeRedirect(
    state.config.environment,
    state.config.baseUrl,
  );

  const sdk: MaytesSDK = {
    instanceId: state.instanceId,
    renderButton(container, opts) {
      return renderButton(state, container, opts);
    },
    openCheckout(opts) {
      if (state.destroyed) {
        throw new MaytesError(MaytesErrorCode.Config, 'openCheckout() called on a destroyed Maytes instance');
      }
      const mode = assertLaunchMode(opts?.mode ?? 'popup', 'openCheckout');
      const redirectOverlay = assertRedirectOverlay(opts?.redirectOverlay, 'openCheckout');
      return launchCheckout(state, mode, 'api', redirectOverlay);
    },
    onBusyChange(listener) {
      if (state.destroyed) {
        throw new MaytesError(MaytesErrorCode.Config, 'onBusyChange() called on a destroyed Maytes instance');
      }
      state.busyViews.add(listener);
      return () => {
        state.busyViews.delete(listener);
      };
    },
    redirectToCheckout(opts) {
      redirectToCheckout(opts);
    },
    checkoutUrl(opts) {
      return checkoutUrl(opts);
    },
    setReporting(mode) {
      // Unlike the constructor option, clearing the value here means `off`, never the `shown` default.
      const next = reportingMode(mode ?? null);
      if (state.destroyed || next === state.reporting) return;
      state.reporting = next;
      state.generation++;
      for (const watch of state.watchers) watch();
    },
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      state.generation++;
      state.end?.();
      release(state);
      for (const teardown of [...state.teardowns]) teardown();
      state.teardowns.clear();
    },
  };

  return sdk;
};
