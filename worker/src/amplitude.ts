import type { StoredReport } from './store.js';

/** The Amplitude HTTP V2 endpoint for the US region. EU projects set `AMPLITUDE_URL` to `https://api.eu.amplitude.com/2/httpapi`. */
export const AMPLITUDE_URL = 'https://api2.amplitude.com/2/httpapi';

const EVENT_TYPES = {
  launch_started: 'button_launch_started',
  navigation_requested: 'button_navigation_requested',
  launch_failed: 'button_launch_failed',
  launch_cancelled: 'button_launch_cancelled',
} as const satisfies Record<StoredReport['event'], string>;

export interface AmplitudeEvent {
  event_type: string;
  device_id: string;
  insert_id: string;
  time: number;
  event_properties: Record<string, string>;
}

/**
 * One report as an Amplitude event. The device is the attempt's digest, so an attempt is one device and a repeated report is
 * dropped by `insert_id`. No user ID, address, location or raw attempt ID is set.
 */
export function toAmplitudeEvent(site: string, environment: string, report: StoredReport, now: number): AmplitudeEvent {
  const properties: Record<string, string> = {
    site,
    env: environment,
    sdk: report.sdk,
    source: report.source,
    mode: report.mode,
  };
  if (report.event === 'navigation_requested') properties.target = report.target;
  if (report.event === 'launch_failed' || report.event === 'launch_cancelled') properties.reason = report.reason;
  return {
    event_type: EVENT_TYPES[report.event],
    device_id: report.digest,
    insert_id: `${report.digest}:${report.event}`,
    time: now,
    event_properties: properties,
  };
}

/** Sends one event. Resolves to null when Amplitude accepted it, otherwise to a short reason (its status code or `unreachable`); never throws, so a failure cannot reach the shopper's request. */
export async function sendToAmplitude(event: AmplitudeEvent, apiKey: string, url: string = AMPLITUDE_URL): Promise<string | null> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: '*/*' },
      body: JSON.stringify({ api_key: apiKey, events: [event] }),
      redirect: 'manual',
    });
    return response.ok ? null : String(response.status);
  } catch {
    return 'unreachable';
  }
}
