package io.github.esperant0s.uriel

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL

/**
 * A YouTube song that plays while it downloads (mobile/live-song.ts). It is fetched once, in order, into the song
 * cache under a temporary name; the player reads that file as it fills up (Reader) and the finished file gets the
 * song's own name, so it's saved for next time like any other download.
 */
class LiveSong(
    val id: String,
    private val url: String,
    private val headers: Map<String, String>,
    val size: Long,
    val temp: File,
    private val done: File,
    private val onEnd: (ok: Boolean) -> Unit,
) {
    private val lock = Object()
    @Volatile private var written = 0L
    @Volatile private var failed: IOException? = null
    @Volatile private var finished = false
    @Volatile private var stopped = false

    fun start() {
        Thread({ download() }, "uriel-live-$id").start()
    }

    // the listener moved on to another song before this one was in: it isn't kept
    fun stop() {
        stopped = true
        synchronized(lock) { lock.notifyAll() }
    }

    fun going() = !stopped && failed == null

    // where the bytes are: the temporary file until it's done, then the song's own
    private fun file() = if (finished) done else temp

    private fun download() {
        try {
            temp.parentFile?.mkdirs()
            RandomAccessFile(temp, "rw").use { out ->
                out.setLength(0)
                var tries = 0
                // 1 MiB ranges, like the app's other downloads: long single requests get throttled or cut off
                while (written < size && !stopped) {
                    val before = written
                    try {
                        fetch(out, written, minOf(size, written + STEP) - 1)
                    } catch (e: IOException) {
                        if (stopped) break
                        // a passing hiccup gets two more goes; a refusal (403) won't change
                        if (written == before && (++tries > 2 || e is Refused)) throw e
                        Thread.sleep(600L * tries)
                    }
                    if (written > before) tries = 0
                }
            }
            if (stopped) {
                temp.delete()
                return
            }
            if (!temp.renameTo(done)) throw IOException("couldn't save the song")
            finished = true
            onEnd(true)
        } catch (e: Exception) {
            temp.delete()
            failed = e as? IOException ?: IOException(e)
            onEnd(false)
        } finally {
            synchronized(lock) { lock.notifyAll() }
        }
    }

    private fun fetch(out: RandomAccessFile, from: Long, to: Long) {
        val conn = URL("$url&range=$from-$to").openConnection() as HttpURLConnection
        conn.connectTimeout = 15000
        conn.readTimeout = 15000
        for ((k, v) in headers) conn.setRequestProperty(k, v)
        try {
            val code = conn.responseCode
            if (code in 400..499) throw Refused(code)
            if (code !in 200..299) throw IOException("HTTP $code")
            val buf = ByteArray(64 * 1024)
            conn.inputStream.use { input ->
                while (!stopped && written <= to) {
                    val n = input.read(buf, 0, minOf(buf.size.toLong(), to + 1 - written).toInt())
                    if (n < 0) break
                    out.seek(written)
                    out.write(buf, 0, n)
                    synchronized(lock) {
                        written += n
                        lock.notifyAll()
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    // waits until the byte at `at` is on disk; the player's loading thread is interrupted when it gives up
    private fun waitFor(at: Long) {
        synchronized(lock) {
            while (written <= at && !finished) {
                failed?.let { throw it }
                if (stopped) throw IOException("song stopped")
                try {
                    lock.wait(250)
                } catch (e: InterruptedException) {
                    throw InterruptedIOException()
                }
            }
        }
    }

    private class Refused(code: Int) : IOException("HTTP $code")

    /** What the player reads the song through while it downloads. */
    @OptIn(UnstableApi::class)
    inner class Reader : DataSource {
        private var file: RandomAccessFile? = null
        private var uri: Uri? = null
        private var at = 0L
        private var left = 0L

        override fun open(dataSpec: DataSpec): Long {
            uri = dataSpec.uri
            at = dataSpec.position
            left = if (dataSpec.length != C.LENGTH_UNSET.toLong()) dataSpec.length else size - at
            // it may have just been renamed: then it's under the song's own name
            file = runCatching { RandomAccessFile(file(), "r") }.getOrElse { RandomAccessFile(done, "r") }
            return left
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (left <= 0) return C.RESULT_END_OF_INPUT
            waitFor(at)
            val f = file ?: throw IOException("not open")
            val ready = if (finished) left else minOf(left, written - at)
            f.seek(at)
            val n = f.read(buffer, offset, minOf(length.toLong(), ready).toInt())
            if (n < 0) return C.RESULT_END_OF_INPUT
            at += n
            left -= n
            return n
        }

        override fun getUri() = uri

        override fun close() {
            file?.close()
            file = null
        }

        override fun addTransferListener(transferListener: TransferListener) {}
    }

    companion object {
        private const val STEP = 1L shl 20
    }
}
