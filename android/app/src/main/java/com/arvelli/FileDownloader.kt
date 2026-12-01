package com.arvelli

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Saves files coming from the WebView (invoices) to the device's Downloads folder and posts a
 * "Download complete" notification that opens the file when tapped.
 *
 *  - Android 10+ : public Downloads folder via MediaStore (no storage permission needed).
 *  - Android 7–9 : app-specific Downloads folder, shared with viewer apps through FileProvider.
 */
object FileDownloader {
  private const val CHANNEL_ID = "downloads"
  private const val MAX_URL_BYTES = 50 * 1024 * 1024

  data class SavedFile(val uri: Uri, val name: String, val mimeType: String)

  fun bytesFromBase64(base64: String): ByteArray = Base64.decode(base64, Base64.DEFAULT)

  /** Downloads a URL natively (no CORS limits), sending the WebView's cookies for that URL. */
  fun bytesFromUrl(url: String): ByteArray {
    var current = URL(url)
    var redirects = 0
    while (true) {
      val conn = current.openConnection() as HttpURLConnection
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 20_000
      conn.readTimeout = 30_000
      CookieManager.getInstance().getCookie(current.toString())?.let {
        conn.setRequestProperty("Cookie", it)
      }
      try {
        val code = conn.responseCode
        if (code in 300..399 && redirects < 5) {
          val location = conn.getHeaderField("Location") ?: throw IOException("Bad redirect")
          current = URL(current, location)
          redirects++
          continue
        }
        if (code !in 200..299) throw IOException("HTTP $code")
        conn.inputStream.use { input ->
          val bytes = input.readBytes()
          if (bytes.size > MAX_URL_BYTES) throw IOException("File too large")
          return bytes
        }
      } finally {
        conn.disconnect()
      }
    }
  }

  fun sanitizeName(raw: String?, mimeType: String): String {
    var name = (raw ?: "").substringAfterLast('/').replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001F]"), "_").trim()
    if (name.isEmpty() || name == "." || name == "..") name = "download-${System.currentTimeMillis()}"
    if (mimeType == "application/pdf" && !name.lowercase().endsWith(".pdf")) name += ".pdf"
    return name.take(120)
  }

  fun save(context: Context, rawName: String?, mimeType: String, bytes: ByteArray): SavedFile {
    val name = sanitizeName(rawName, mimeType)
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resolver = context.contentResolver
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
          ?: throw IOException("Could not create file in Downloads")
      try {
        resolver.openOutputStream(uri)?.use { it.write(bytes) }
            ?: throw IOException("Could not open file for writing")
        values.clear()
        values.put(MediaStore.MediaColumns.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
      } catch (e: Exception) {
        resolver.delete(uri, null, null)
        throw e
      }
      // MediaStore may have renamed it (e.g. "invoice (1).pdf"); read back the real name.
      val finalName = resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
          ?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: name
      SavedFile(uri, finalName, mimeType)
    } else {
      val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
      dir.mkdirs()
      var file = File(dir, name)
      var i = 1
      while (file.exists()) {
        val dot = name.lastIndexOf('.')
        val candidate = if (dot > 0) "${name.substring(0, dot)} ($i)${name.substring(dot)}" else "$name ($i)"
        file = File(dir, candidate)
        i++
      }
      file.writeBytes(bytes)
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
      SavedFile(uri, file.name, mimeType)
    }
  }

  fun viewIntent(saved: SavedFile): Intent =
      Intent(Intent.ACTION_VIEW)
          .setDataAndType(saved.uri, saved.mimeType)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)

  /** Returns false when notifications are disabled/not permitted, so the caller can fall back. */
  fun notifyDownloaded(context: Context, saved: SavedFile, title: String): Boolean {
    val nm = NotificationManagerCompat.from(context)
    if (!nm.areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (manager.getNotificationChannel(CHANNEL_ID) == null) {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Downloads", NotificationManager.IMPORTANCE_DEFAULT).apply {
              description = "Notifies you when an invoice or file has been downloaded"
            })
      }
    }
    val requestCode = (saved.uri.toString().hashCode() and 0x7fffffff)
    val pending = PendingIntent.getActivity(
        context,
        requestCode,
        viewIntent(saved),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val notification = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_sys_download_done)
        .setContentTitle(title)
        .setContentText("${saved.name} · Tap to open")
        .setContentIntent(pending)
        .setAutoCancel(true)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .build()
    return try {
      nm.notify(requestCode, notification)
      true
    } catch (e: SecurityException) {
      false
    }
  }
}
