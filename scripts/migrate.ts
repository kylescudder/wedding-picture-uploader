import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

// Only the isolated migration container receives the database owner's URL.
const url = process.env.DATABASE_URL
if (!url) throw new Error('Missing migration database URL')
const sql = postgres(url, {
  max: 1,
  connect_timeout: 2,
  connection: { lock_timeout: 5000, statement_timeout: 60000 },
  onnotice: () => {}
})
try {
  await migrate(drizzle(sql), {
    migrationsFolder: new URL('../drizzle', import.meta.url).pathname
  })
} finally {
  await sql.end()
}
