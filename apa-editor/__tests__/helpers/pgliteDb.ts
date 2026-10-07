import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { MIGRATIONS_DIR, setDbForTest, type Db } from '../../src/lib/db/client';
import { schema } from '../../src/lib/db/schema';

/** In-process Postgres with the real migrations applied, injected as the app database. */
export async function useTestDb(): Promise<{ db: Db; reset: () => Promise<void>; close: () => Promise<void> }> {
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    setDbForTest(db as unknown as Db);
    return {
        db: db as unknown as Db,
        /** Empties every table: cheaper than starting a new PGlite for each test. */
        reset: async () => {
            const names = Object.values(schema).map(table => `"${(table as any)[Symbol.for('drizzle:Name')]}"`);
            await db.execute(sql.raw(`truncate ${names.join(', ')} cascade`));
            setDbForTest(db as unknown as Db);
        },
        close: async () => {
            setDbForTest(null);
            await client.close();
        },
    };
}
