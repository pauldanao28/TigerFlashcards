// Daily count and immutable event history are separate writes. A percentage is
// available only when all confirmed rows match the fresh authoritative count.
const MAX_ACCURACY_REVIEWS = 1000;
export function canReadTodayAccuracy(reviewed: number, dashboardDay: string, serverDay: string, current: boolean): boolean {
  return current && dashboardDay === serverDay && Number.isInteger(reviewed) && reviewed > 0 && reviewed <= MAX_ACCURACY_REVIEWS;
}
export function verifiedTodayAccuracy(reviewed: number, result: {data: unknown; count: number | null; error: unknown}): number | null {
  if (!Number.isInteger(reviewed) || reviewed <= 0 || reviewed > MAX_ACCURACY_REVIEWS || result.error || result.count !== reviewed || !Array.isArray(result.data) || result.data.length !== reviewed) return null;
  let passes = 0;
  for (const row of result.data) {
    if (!row || typeof row.passed !== "boolean") return null;
    if (row.passed) passes++;
  }
  return Math.round(100 * passes / reviewed);
}
