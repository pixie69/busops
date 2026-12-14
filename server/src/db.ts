import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

export type Row = Record<string, any>;
type Query = <T = Row>(sql: string, params?: unknown[]) => Promise<{ rows: T[]; rowCount: number }>;

export interface Db {
  query: Query;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export async function connect(url = process.env.DATABASE_URL, dataDir = process.env.PGLITE_DIR): Promise<Db> {
  const db = url ? postgres(url) : await pglite(dataDir);
  await db.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
  return db;
}

function postgres(url: string): Db {
  pg.types.setTypeParser(pg.types.builtins.INT8, Number);
  const pool = new pg.Pool({ connectionString: url });
  const query = (c: pg.Pool | pg.PoolClient): Query => async (sql, params) => {
    const r = await c.query(sql, params);
    return { rows: r.rows, rowCount: r.rowCount ?? 0 };
  };
  const scoped = (c: pg.PoolClient): Db => ({ query: query(c), tx: fn => fn(scoped(c)), exec: async s => void (await c.query(s)), close: async () => {} });
  return {
    query: query(pool),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const out = await fn(scoped(c));
        await c.query('commit');
        return out;
      } catch (e) {
        await c.query('rollback');
        throw e;
      } finally {
        c.release();
      }
    },
    exec: async s => void (await pool.query(s)),
    close: () => pool.end(),
  };
}

async function pglite(dataDir?: string): Promise<Db> {
  const lite = await PGlite.create(dataDir);
  const query = (c: { query: PGlite['query'] }): Query => async (sql, params) => {
    const r = await c.query<any>(sql, params as any[]);
    return { rows: r.rows, rowCount: r.affectedRows ?? 0 };
  };
  const scoped = (c: { query: PGlite['query']; exec: PGlite['exec'] }): Db => ({ query: query(c), tx: fn => fn(scoped(c)), exec: async s => void (await c.exec(s)), close: async () => {} });
  return {
    query: query(lite),
    tx: fn => lite.transaction(t => fn(scoped(t))),
    exec: async s => void (await lite.exec(s)),
    close: () => lite.close(),
  };
}

export async function one<T = Row>(db: Db, sql: string, params?: unknown[]): Promise<T | undefined> {
  return (await db.query<T>(sql, params)).rows[0];
}

export function audit(db: Db, operatorId: number, userId: number | null, action: string, data: unknown) {
  return db.query('insert into audit_log (operator_id, user_id, action, data) values ($1, $2, $3, $4)', [operatorId, userId, action, JSON.stringify(data)]);
}
