// agent_runs holds the marketing team's runs today. Phase 1 adds seat runs
// (run_type 'seat' or 'seat:<key>') to the same table. Every query that lists
// runs by product or status must say which kind it means, or a seat's run
// would show in the marketing panel, block a launch, or be cancelled by
// "Stop agents". tests/company/phase0-static.test.ts fails on an unmarked query.

/** Keep only marketing runs (everything that isn't a seat run). */
export function marketingRuns<Q extends { not: (column: string, op: string, value: string) => Q }>(q: Q): Q {
  return q.not('run_type', 'like', 'seat%')
}

/** Keep only seat runs (run_type 'seat:<key>'): one per task, or per ask for the Chief of Staff. */
export function seatRuns<Q extends { like: (column: string, pattern: string) => Q }>(q: Q): Q {
  return q.like('run_type', 'seat:%')
}
