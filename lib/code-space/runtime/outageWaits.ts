/** Waits between tries while a provider cannot answer, in minutes, up to half an hour; the last one repeats. Shared by goals and improve goals. */
export const OUTAGE_WAITS_MIN = [1, 2, 5, 10, 15, 30];
/** From this many minutes of one outage on, the wait is LONG_OUTAGE_WAIT_MIN, and the person is told once. Shared by goals and improve goals. */
export const LONG_OUTAGE_MIN = 360;
export const LONG_OUTAGE_WAIT_MIN = 60;
