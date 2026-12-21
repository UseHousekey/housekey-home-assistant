import { hkPerson, type HkDb } from '@housekey/core';
import { and, desc, eq, lt, sql } from '@housekey/core/drizzle';
import { integer, primaryKey, sqliteTable, text } from '@housekey/core/drizzle/sqlite-core';

export const MIGRATIONS = [
  {
    id: '0001_init',
    sql: `CREATE TABLE homeassistant_entity (
  entity_id TEXT PRIMARY KEY NOT NULL,
  group_ids TEXT NOT NULL,
  domain TEXT NOT NULL,
  device_class TEXT
);
--> statement-breakpoint
CREATE TABLE homeassistant_request (
  person_id TEXT NOT NULL REFERENCES hk_person(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  secure INTEGER NOT NULL,
  PRIMARY KEY (person_id, request_id)
);
--> statement-breakpoint
CREATE INDEX homeassistant_request_created ON homeassistant_request (created_at);
--> statement-breakpoint
CREATE TABLE homeassistant_action (
  id INTEGER PRIMARY KEY NOT NULL,
  at INTEGER NOT NULL,
  person_id TEXT REFERENCES hk_person(id) ON DELETE SET NULL,
  entity_id TEXT NOT NULL,
  group_ids TEXT NOT NULL,
  action TEXT NOT NULL,
  result TEXT NOT NULL
);`,
  },
];

const entityTable = sqliteTable('homeassistant_entity', {
  entityId: text('entity_id').primaryKey(),
  /** The group ids, comma-separated (group ids have no commas). */
  groupIds: text('group_ids').notNull(),
  domain: text('domain').notNull(),
  /** `null`: no state seen yet; `''`: the entity has no device class. */
  deviceClass: text('device_class'),
});

const requestTable = sqliteTable(
  'homeassistant_request',
  {
    personId: text('person_id').notNull(),
    requestId: text('request_id').notNull(),
    createdAt: integer('created_at').notNull(),
    /** 1: counts towards the limit on secure actions; every row counts towards the limit on all calls. */
    secure: integer('secure').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personId, t.requestId] })],
);

const actionTable = sqliteTable('homeassistant_action', {
  id: integer('id').primaryKey(),
  at: integer('at').notNull(),
  personId: text('person_id'),
  entityId: text('entity_id').notNull(),
  groupIds: text('group_ids').notNull(),
  action: text('action').notNull(),
  result: text('result').notNull(),
});

interface StoredEntity {
  id: string;
  groups: string[];
  domain: string;
  deviceClass: string | null;
}

/** Rows per insert: four values each, within D1's 100 bound parameters per statement. */
const CHUNK = 20;
const REQUEST_KEEP_MS = 10 * 60 * 1000;
const LOG_KEEP = 1000;

/** Replaces the whole mapping in one atomic batch, so entities that left every group are gone. */
export async function storeMapping(db: HkDb, entities: readonly StoredEntity[]): Promise<void> {
  const rows = entities.map((e) => ({ entityId: e.id, groupIds: e.groups.join(','), domain: e.domain, deviceClass: e.deviceClass }));
  const inserts = [];
  for (let i = 0; i < rows.length; i += CHUNK) inserts.push(db.orm.insert(entityTable).values(rows.slice(i, i + CHUNK)));
  await db.batch([db.orm.delete(entityTable), ...inserts]);
}

export async function findEntity(db: HkDb, id: string): Promise<StoredEntity | null> {
  const [row] = await db.orm.select().from(entityTable).where(eq(entityTable.entityId, id)).limit(1);
  return row ? { id: row.entityId, groups: row.groupIds.split(',').filter(Boolean), domain: row.domain, deviceClass: row.deviceClass } : null;
}

type Claim = 'claimed' | 'repeated' | 'too_many';

export interface Limits {
  /** Secure actions, and actions that carry a code, per person per minute. */
  secure: number;
  /** All actions per person per minute. */
  all: number;
}

/**
 * Records a call's `requestId` for this person, unless they used it in the last 10 minutes or reached a
 * limit for the last minute. One statement, so two requests at once can't both pass.
 */
export async function claimRequest(db: HkDb, personId: string, requestId: string, secure: boolean, now: number, limits: Limits): Promise<Claim> {
  await forgetOldRequests(db, now);
  const since = now - 60_000;
  const secureLimit = secure
    ? sql`AND (SELECT count(*) FROM homeassistant_request WHERE person_id = ${personId} AND secure = 1 AND created_at > ${since}) < ${limits.secure}`
    : sql``;
  const claimed = await db.orm.all<{ request_id: string }>(sql`
    INSERT INTO homeassistant_request (person_id, request_id, created_at, secure)
    SELECT ${personId}, ${requestId}, ${now}, ${secure ? 1 : 0}
    WHERE (SELECT count(*) FROM homeassistant_request WHERE person_id = ${personId} AND created_at > ${since}) < ${limits.all}
      ${secureLimit}
    ON CONFLICT DO NOTHING
    RETURNING request_id`);
  if (claimed.length > 0) return 'claimed';
  const [used] = await db.orm
    .select({ requestId: requestTable.requestId })
    .from(requestTable)
    .where(and(eq(requestTable.personId, personId), eq(requestTable.requestId, requestId)))
    .limit(1);
  return used ? 'repeated' : 'too_many';
}

/**
 * Frees a `requestId` whose action certainly didn't happen, so sending it again tries again. The row
 * stays under another id, so it still counts towards the limits.
 */
export async function releaseRequest(db: HkDb, personId: string, requestId: string, freshId: string): Promise<void> {
  await db.orm
    .update(requestTable)
    .set({ requestId: freshId })
    .where(and(eq(requestTable.personId, personId), eq(requestTable.requestId, requestId)));
}

export async function forgetOldRequests(db: HkDb, now: number): Promise<void> {
  await db.orm.delete(requestTable).where(lt(requestTable.createdAt, now - REQUEST_KEEP_MS));
}

/** Writes a secure action, or one that carried a code, to the log and keeps only the latest 1,000 rows. */
export async function logAction(db: HkDb, entry: { at: number; personId: string; entity: StoredEntity; action: string; result: string }): Promise<void> {
  await db.batch([
    db.orm.insert(actionTable).values({
      at: entry.at,
      personId: entry.personId,
      entityId: entry.entity.id,
      groupIds: entry.entity.groups.join(','),
      action: entry.action,
      result: entry.result,
    }),
    db.orm.run(sql`DELETE FROM homeassistant_action WHERE id <= (SELECT id FROM homeassistant_action ORDER BY id DESC LIMIT 1 OFFSET ${LOG_KEEP})`),
  ]);
}

interface LogEntry {
  at: string;
  person: { id: string; name: string } | null;
  entity: string;
  action: string;
  result: string;
}

/** The log, newest first, limited to entries of entities in one of `groups` (when they were called). */
export async function readLog(db: HkDb, groups: ReadonlySet<string>): Promise<LogEntry[]> {
  const rows = await db.orm
    .select({
      at: actionTable.at,
      personId: actionTable.personId,
      personName: hkPerson.name,
      entityId: actionTable.entityId,
      groupIds: actionTable.groupIds,
      action: actionTable.action,
      result: actionTable.result,
    })
    .from(actionTable)
    .leftJoin(hkPerson, eq(hkPerson.id, actionTable.personId))
    .orderBy(desc(actionTable.id))
    .limit(LOG_KEEP);
  return rows
    .filter((row) => row.groupIds.split(',').some((g) => groups.has(g)))
    .map((row) => ({
      at: new Date(row.at).toISOString(),
      person: row.personId ? { id: row.personId, name: row.personName ?? '' } : null,
      entity: row.entityId,
      action: row.action,
      result: row.result,
    }));
}
