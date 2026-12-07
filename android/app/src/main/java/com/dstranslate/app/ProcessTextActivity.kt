package com.dstranslate.app

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import kotlin.concurrent.thread
import kotlin.math.roundToInt

/**
 * 选中文字 → 系统菜单「DeepSeek 翻译」。
 * 在输入框里（可编辑）：翻译成设置的目标语言，直接替换选中的文字。
 * 在别人发来的消息里（只读）：中文翻成英文，其它语言翻成中文，弹窗显示，可复制。
 */
class ProcessTextActivity : Activity() {
    private fun dp(v: Int) = (v * resources.displayMetrics.density).roundToInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val text = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString().orEmpty()
        val readOnly = intent.getBooleanExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, false)
        val prefs = Prefs(this)
        if (text.isBlank()) {
            finish()
            return
        }
        if (prefs.apiKey.isBlank()) {
            Toast.makeText(this, "先在「输入翻译」App 里填写 DeepSeek API Key", Toast.LENGTH_LONG).show()
            startActivity(Intent(this, MainActivity::class.java))
            finish()
            return
        }

        val title = TextView(this).apply {
            this.text = if (readOnly) "DeepSeek 翻译" else "DeepSeek 翻译 · 将替换选中的文字"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            alpha = 0.7f
        }
        val body = TextView(this).apply {
            this.text = "翻译中…"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            setLineSpacing(0f, 1.2f)
            setTextIsSelectable(true)
            setPadding(0, dp(10), 0, dp(6))
        }
        val copy = Button(this).apply {
            this.text = "复制"
            isEnabled = false
        }
        val close = Button(this).apply {
            this.text = "关闭"
            setOnClickListener { finish() }
        }
        val buttons = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            addView(copy)
            addView(close)
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(20), dp(22), dp(10))
            addView(title)
            addView(body)
            addView(buttons)
        }
        setContentView(ScrollView(this).apply { addView(root) })

        val messages = if (readOnly) {
            Llm.readMessages(text, if (Llm.looksChinese(text)) "en" else "zh-CN")
        } else {
            Llm.inputMessages(text, prefs.target, prefs.style, prefs.extra)
        }
        thread {
            val r = runCatching { Llm.chat(prefs, messages) }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                r.onSuccess { out ->
                    if (!readOnly && out.isNotBlank()) {
                        setResult(RESULT_OK, Intent().putExtra(Intent.EXTRA_PROCESS_TEXT, out))
                        finish()
                        return@onSuccess
                    }
                    body.text = out
                    copy.isEnabled = true
                    copy.setOnClickListener {
                        val cm = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("译文", out))
                        Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show()
                        finish()
                    }
                }.onFailure { e ->
                    body.text = e.message ?: "翻译失败"
                }
            }
        }
    }
}
