/**
 * Pool sizing for a generation run.
 *
 * Split out of `namegen.ts` so client code can name the numbers without
 * importing a `server-only` module.
 */

/** Names asked for in each naming style. */
export const DIRECTION_SIZE = 26

/**
 * Names written per round, across four styles.
 *
 * Large because most are thrown away: roughly half have a registered .com, and
 * the judge turns down most of the rest.
 */
export const CANDIDATE_COUNT = 4 * DIRECTION_SIZE

/**
 * Most names the judge may pass on for a full check. A ceiling, not a promise
 * that four of them will survive it.
 */
export const TARGET_POOL = 16
