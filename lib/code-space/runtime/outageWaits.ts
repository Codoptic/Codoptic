/** Waits between tries while a provider cannot answer, in minutes, up to half an hour; the last one repeats. Shared by goals and improve goals. */
export const OUTAGE_WAITS_MIN = [1, 2, 5, 10, 15, 30];
