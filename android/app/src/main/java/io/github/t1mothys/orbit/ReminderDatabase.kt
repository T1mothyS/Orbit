package io.github.t1mothys.orbit

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject
import java.time.Instant

internal data class ReminderOccurrence(
    val key: String,
    val revision: String,
    val tier: Int,
    val triggerAt: Long,
    val expiresAt: Long,
    val title: String,
    val body: String,
    val targetPath: String,
) {
    companion object {
        fun read(json: JSONObject): ReminderOccurrence {
            val key = json.getString("occurrenceKey")
            val revision = json.getString("revision")
            val tier = json.getInt("tier")
            val target = json.getString("targetPath")
            require(key.matches(Regex("[a-f0-9]{64}")) && revision.matches(Regex("[a-f0-9]{64}")))
            require(tier in 1..3 && target.matches(Regex("/(schedule|reminders)(\\?.*)?")))
            val triggerAt = Instant.parse(json.getString("triggerAt")).toEpochMilli()
            val expiresAt = Instant.parse(json.getString("expiresAt")).toEpochMilli()
            require(expiresAt > triggerAt)
            return ReminderOccurrence(key, revision, tier, triggerAt, expiresAt, json.getString("title"), json.getString("body"), target)
        }
    }
}

internal data class StoredReminder(val slot: Int, val item: ReminderOccurrence, val status: String)

internal class ReminderDatabase(context: Context) : SQLiteOpenHelper(context, "orbit-reminders.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""
            CREATE TABLE local_reminders (
                alarm_slot INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id TEXT NOT NULL,
                occurrence_key TEXT NOT NULL,
                revision TEXT NOT NULL,
                tier INTEGER NOT NULL,
                trigger_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                target_path TEXT NOT NULL,
                status TEXT NOT NULL,
                fired_at INTEGER,
                UNIQUE(account_id, occurrence_key)
            )
        """.trimIndent())
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    private fun Cursor.row() = StoredReminder(
        getInt(0), ReminderOccurrence(getString(1), getString(2), getInt(3), getLong(4), getLong(5),
            getString(6), getString(7), getString(8)), getString(9),
    )
    private val columns = "alarm_slot, occurrence_key, revision, tier, trigger_at, expires_at, title, body, target_path, status"

    fun rows(account: String): List<StoredReminder> = readableDatabase.rawQuery(
        "SELECT $columns FROM local_reminders WHERE account_id=? ORDER BY trigger_at DESC", arrayOf(account),
    ).use { cursor -> buildList { while (cursor.moveToNext()) add(cursor.row()) } }

    fun get(account: String, key: String): StoredReminder? = readableDatabase.rawQuery(
        "SELECT $columns FROM local_reminders WHERE account_id=? AND occurrence_key=?", arrayOf(account, key),
    ).use { if (it.moveToFirst()) it.row() else null }

    fun save(account: String, item: ReminderOccurrence, old: StoredReminder?, status: String): StoredReminder {
        val values = ContentValues().apply {
            put("account_id", account)
            put("occurrence_key", item.key)
            put("revision", item.revision)
            put("tier", item.tier)
            put("trigger_at", item.triggerAt)
            put("expires_at", item.expiresAt)
            put("title", item.title)
            put("body", item.body)
            put("target_path", item.targetPath)
            put("status", status)
            if (status.startsWith("fired_")) put("fired_at", System.currentTimeMillis())
        }
        val slot = old?.slot?.also {
            writableDatabase.update("local_reminders", values, "account_id=? AND alarm_slot=?", arrayOf(account, it.toString()))
        } ?: writableDatabase.insertOrThrow("local_reminders", null, values).also { check(it <= Int.MAX_VALUE) }.toInt()
        return StoredReminder(slot, item, status)
    }

    fun status(account: String, row: StoredReminder, status: String) {
        save(account, row.item, row, status)
    }

    fun prune(account: String, before: Long) {
        // Android binds selection arguments as text. MAX has no numeric affinity.
        writableDatabase.delete(
            "local_reminders",
            "account_id=? AND MAX(expires_at, COALESCE(fired_at, 0)) < CAST(? AS INTEGER)",
            arrayOf(account, before.toString())
        )
    }

    fun clear(account: String) {
        writableDatabase.delete("local_reminders", "account_id=?", arrayOf(account))
    }
}
