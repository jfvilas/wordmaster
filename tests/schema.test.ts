import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { setupPgTest } from './pg-setup'
import { provision, getDb } from '../src/back/db/Connection'
import { ensureSchema, TABLE_WORDS } from '../src/back/db/Schema'
import { addUses, getWord, setSolution } from '../src/back/db/WordRepository'

/*
    An upgrade keeps its data: the dictionary a published version made gets the columns a later one added.
    Its own throwaway database: the old table is made by hand, as 0.1.0 made it.
*/

const pg = setupPgTest('schema')
after(async () => { await pg.cleanup() })

test('schema: 0.1.0\'s dictionary gets manual_solution, keeps its words and its DLE columns, twice over', async () => {
    await provision()
    const db = getDb()
    await db.schema.createTable(TABLE_WORDS, (t) => {
        t.string('word', 16).notNullable().primary()
        t.string('display', 32).notNullable()
        t.boolean('is_solution').notNullable().defaultTo(false)
        t.string('dle_status', 16).notNullable().defaultTo('pending')
        t.string('dle_checked_at')
        t.string('created_at').notNullable()
        t.index(['is_solution'])
        t.index(['dle_status'])
    })
    await db(TABLE_WORDS).insert({ word: 'CAMPO', display: 'campo', is_solution: true, created_at: '2026-01-01T00:00:00.000Z' })
    assert.equal(await db.schema.hasColumn(TABLE_WORDS, 'manual_solution'), false)

    await ensureSchema(db)
    assert.equal(await db.schema.hasColumn(TABLE_WORDS, 'manual_solution'), true)
    assert.equal(await db.schema.hasColumn(TABLE_WORDS, 'dle_status'), true)
    const word = await getWord('CAMPO')
    assert.equal(word?.isSolution, true)
    assert.equal(word?.manualSolution, false)

    // a second start finds the column there and leaves the table as it is
    await ensureSchema(db)
    await setSolution('CAMPO', false)
    assert.equal((await getWord('CAMPO'))?.isSolution, false)
})

test('schema: 0.1.2\'s dictionary (manual_solution, no times_used) gets times_used, every word never used', async () => {
    const db = getDb()
    await db.schema.alterTable(TABLE_WORDS, (t) => { t.dropColumn('times_used') })
    assert.equal(await db.schema.hasColumn(TABLE_WORDS, 'times_used'), false)
    await ensureSchema(db)
    assert.equal(await db.schema.hasColumn(TABLE_WORDS, 'times_used'), true)
    assert.equal(Number((await db(TABLE_WORDS).select('times_used').where({ word: 'CAMPO' }).first())?.times_used), 0)
    await addUses(['CAMPO'])
    await ensureSchema(db)
    assert.equal(Number((await db(TABLE_WORDS).select('times_used').where({ word: 'CAMPO' }).first())?.times_used), 1, 'a second start keeps the count')
})
