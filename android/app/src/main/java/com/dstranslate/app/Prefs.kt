package com.dstranslate.app

import android.content.Context
import android.content.SharedPreferences

/** 设置都存在本机（App 私有存储，不参与云备份）。 */
class Prefs(context: Context) {
    private val sp: SharedPreferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var apiKey: String
        get() = sp.getString("apiKey", "") ?: ""
        set(v) = sp.edit().putString("apiKey", v.trim()).apply()

    var model: String
        get() = sp.getString("model", "deepseek-flash") ?: "deepseek-flash"
        set(v) = sp.edit().putString("model", v.trim()).apply()

    var baseUrl: String
        get() = sp.getString("baseUrl", "https://api.deepseek.com") ?: "https://api.deepseek.com"
        set(v) = sp.edit().putString("baseUrl", v.trim()).apply()

    /** 输入框翻译成哪种语言 */
    var target: String
        get() = sp.getString("target", "en") ?: "en"
        set(v) = sp.edit().putString("target", v).apply()

    /** 语气：natural / formal / casual / concise */
    var style: String
        get() = sp.getString("style", "natural") ?: "natural"
        set(v) = sp.edit().putString("style", v).apply()

    var extra: String
        get() = sp.getString("extra", "") ?: ""
        set(v) = sp.edit().putString("extra", v).apply()

    var bubbleEnabled: Boolean
        get() = sp.getBoolean("bubbleEnabled", true)
        set(v) = sp.edit().putBoolean("bubbleEnabled", v).apply()

    var tripleSpace: Boolean
        get() = sp.getBoolean("tripleSpace", false)
        set(v) = sp.edit().putBoolean("tripleSpace", v).apply()

    /** 「译」按钮在默认位置基础上往上挪了多少 dp（拖动后记住） */
    var bubbleOffset: Int
        get() = sp.getInt("bubbleOffset", 0)
        set(v) = sp.edit().putInt("bubbleOffset", v).apply()

    /** 最近几条「译」按钮的运行记录，显示在 App 首页，方便排查问题 */
    var log: String
        get() = sp.getString("log", "") ?: ""
        set(v) = sp.edit().putString("log", v).apply()

    fun addLog(line: String) {
        val time = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())
        log = (listOf("$time  $line") + log.lines().filter { it.isNotBlank() }).take(8).joinToString("\n")
    }
}
