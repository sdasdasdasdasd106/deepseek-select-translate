package com.dstranslate.app

import android.accessibilityservice.AccessibilityService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * 无障碍服务：键盘弹出、输入框里有字时，在输入框上方右侧显示「译」按钮。
 * 点一下：把输入框里的文字发给 DeepSeek，译文原地替换；几秒内再点一下撤销。
 * 长按：选目标语言和语气。按住上下拖动：调整位置。
 * 只处理当前获得输入焦点的可编辑输入框，不处理密码框。
 */
class TranslateService : AccessibilityService() {
    private lateinit var prefs: Prefs
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var wm: WindowManager

    private enum class Mode { IDLE, BUSY, UNDO }

    private var mode = Mode.IDLE
    private var bubble: TextView? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var bubbleShown = false
    private var menu: View? = null

    // 撤销：被替换的输入框和原文
    private var undoNode: AccessibilityNodeInfo? = null
    private var undoText: String? = null

    // 按钮显示时对应的输入框：点按钮那一刻系统偶尔报不出焦点，用它兜底
    private var lastField: AccessibilityNodeInfo? = null

    private val refresh = Runnable { refreshBubble() }
    private val undoExpire = Runnable {
        if (mode == Mode.UNDO) {
            mode = Mode.IDLE
            undoNode = null
            undoText = null
            refreshBubble()
        }
    }

    private val density get() = resources.displayMetrics.density
    private fun dp(v: Int) = (v * density).roundToInt()
    private val night get() = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    override fun onServiceConnected() {
        super.onServiceConnected()
        prefs = Prefs(this)
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null || !::prefs.isInitialized) return
        if (event.packageName?.toString() == packageName) return

        // 可选：连按三下空格
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED && prefs.tripleSpace && mode == Mode.IDLE) {
            val src = event.source
            val t = src?.text?.toString()
            if (src != null && src.isEditable && !src.isPassword && t != null && t.endsWith("   ") && t.isNotBlank()) {
                translate(src, t.trimEnd())
                return
            }
        }
        main.removeCallbacks(refresh)
        main.postDelayed(refresh, 120)
    }

    override fun onInterrupt() {}

    override fun onDestroy() {
        hideMenu()
        hideBubble()
        worker.shutdownNow()
        super.onDestroy()
    }

    // ───────────── 找输入框和键盘 ─────────────

    private fun focusedField(): AccessibilityNodeInfo? {
        val n = try {
            findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        } catch (e: Exception) {
            null
        } ?: return null
        if (!n.isEditable || n.isPassword) return null
        if (n.packageName?.toString() == packageName) return null
        return n
    }

    private fun fieldText(n: AccessibilityNodeInfo): String? {
        if (n.isShowingHintText) return null // 输入框是空的，显示的是提示文字
        val t = n.text?.toString()
        return if (t.isNullOrBlank()) null else t
    }

    private fun imeBounds(): Rect? {
        val list = try {
            windows
        } catch (e: Exception) {
            return null
        }
        for (w in list) {
            if (w.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD) {
                val r = Rect()
                w.getBoundsInScreen(r)
                if (r.height() > 0) return r
            }
        }
        return null
    }

    // ───────────── 「译」按钮 ─────────────

    private fun refreshBubble() {
        if (!prefs.bubbleEnabled) {
            hideBubble()
            return
        }
        if (mode == Mode.BUSY) return
        val ime = imeBounds()
        val node = if (mode == Mode.UNDO) undoNode else focusedField()
        if (ime == null || node == null || (mode == Mode.IDLE && fieldText(node) == null)) {
            hideBubble()
            return
        }
        node.refresh()
        if (mode == Mode.IDLE) lastField = node
        val field = Rect()
        node.getBoundsInScreen(field)
        showBubble(ime, field)
    }

    private fun ensureBubble(): TextView {
        bubble?.let { return it }
        val tv = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            minWidth = dp(46)
            setPadding(dp(14), dp(7), dp(14), dp(7))
            elevation = dp(6).toFloat()
            setOnTouchListener(BubbleTouch())
        }
        bubble = tv
        bubbleParams = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.TOP or Gravity.END }
        return tv
    }

    private fun renderBubble() {
        val tv = bubble ?: return
        val bg = GradientDrawable().apply { cornerRadius = dp(20).toFloat() }
        when (mode) {
            Mode.IDLE -> {
                tv.text = "译"
                bg.orientation = GradientDrawable.Orientation.TL_BR
                bg.colors = intArrayOf(0xFF4D6BFE.toInt(), 0xFFA855F7.toInt())
                tv.setTextColor(Color.WHITE)
            }
            Mode.BUSY -> {
                tv.text = "翻译中…"
                bg.orientation = GradientDrawable.Orientation.TL_BR
                bg.colors = intArrayOf(0xFF7B8EF5.toInt(), 0xFFB98AF3.toInt())
                tv.setTextColor(Color.WHITE)
            }
            Mode.UNDO -> {
                tv.text = "↩ 撤销"
                bg.setColor(if (night) 0xFF1F2640.toInt() else Color.WHITE)
                bg.setStroke(dp(1), 0xFF4D6BFE.toInt())
                tv.setTextColor(if (night) 0xFF9FB0FF.toInt() else 0xFF3550E0.toInt())
            }
        }
        tv.background = bg
    }

    private fun showBubble(ime: Rect, field: Rect) {
        val tv = ensureBubble()
        renderBubble()
        val lp = bubbleParams ?: return
        tv.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
        val h = tv.measuredHeight
        // 默认放在输入框上方、靠右；输入框很高（顶部在屏幕外）时，放在键盘上方留出输入栏的位置
        var y = field.top - h - dp(8)
        if (field.top <= dp(56) || field.top >= ime.top) y = ime.top - h - dp(72)
        y -= dp(prefs.bubbleOffset)
        lp.x = dp(12)
        lp.y = y.coerceIn(dp(32), (ime.top - h - dp(4)).coerceAtLeast(dp(32)))
        try {
            if (!bubbleShown) {
                wm.addView(tv, lp)
                bubbleShown = true
            } else {
                wm.updateViewLayout(tv, lp)
            }
        } catch (e: Exception) {
            bubbleShown = false
        }
    }

    private fun hideBubble() {
        val tv = bubble ?: return
        if (bubbleShown) {
            try {
                wm.removeView(tv)
            } catch (e: Exception) {
            }
            bubbleShown = false
        }
    }

    /** 点击 / 长按 / 上下拖动 */
    private inner class BubbleTouch : View.OnTouchListener {
        private var downY = 0f
        private var startOffset = 0
        private var dragging = false
        private var longPressed = false
        private val longPress = Runnable {
            longPressed = true
            showMenu()
        }

        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downY = e.rawY
                    startOffset = prefs.bubbleOffset
                    dragging = false
                    longPressed = false
                    if (mode == Mode.IDLE) main.postDelayed(longPress, 450)
                }
                MotionEvent.ACTION_MOVE -> {
                    val dy = e.rawY - downY
                    if (!dragging && abs(dy) > dp(8)) {
                        dragging = true
                        main.removeCallbacks(longPress)
                    }
                    if (dragging) {
                        prefs.bubbleOffset = startOffset - (dy / density).roundToInt()
                        refreshBubble()
                    }
                }
                MotionEvent.ACTION_UP -> {
                    main.removeCallbacks(longPress)
                    if (!dragging && !longPressed) onBubbleTap()
                }
                MotionEvent.ACTION_CANCEL -> main.removeCallbacks(longPress)
            }
            return true
        }
    }

    private fun onBubbleTap() {
        if (mode == Mode.IDLE) prefs.addLog("点了「译」按钮")
        when (mode) {
            Mode.BUSY -> return
            Mode.UNDO -> {
                val n = undoNode
                val t = undoText
                main.removeCallbacks(undoExpire)
                mode = Mode.IDLE
                undoNode = null
                undoText = null
                if (n != null && t != null) replaceText(n, n.text?.toString().orEmpty(), t)
                refreshBubble()
            }
            Mode.IDLE -> {
                val n = focusedField() ?: lastField?.takeIf { it.refresh() }
                if (n == null) {
                    fail("没找到正在输入的输入框，请先点一下输入框再按「译」")
                    return
                }
                val t = fieldText(n)
                if (t == null) {
                    fail("读不到输入框里的文字（${describe(n)}）")
                    return
                }
                translate(n, t)
            }
        }
    }

    // ───────────── 翻译和替换 ─────────────

    private fun translate(node: AccessibilityNodeInfo, text: String) {
        if (prefs.apiKey.isBlank()) {
            fail("还没有填写 DeepSeek API Key，请打开「输入翻译」App 填写")
            return
        }
        hideMenu()
        prefs.addLog("开始翻译 ${text.length} 个字 → ${prefs.target}（${describe(node)}）")
        mode = Mode.BUSY
        renderBubble()
        val messages = Llm.inputMessages(text, prefs.target, prefs.style, prefs.extra)
        worker.execute {
            val r = runCatching { Llm.chat(prefs, messages) }
            main.post {
                mode = Mode.IDLE
                r.onSuccess { out ->
                    if (out.isBlank()) {
                        fail("翻译结果是空的，请再试一次")
                    } else if (replaceText(node, text, out)) {
                        prefs.addLog("已替换成译文")
                        undoNode = node
                        undoText = text
                        mode = Mode.UNDO
                        main.removeCallbacks(undoExpire)
                        main.postDelayed(undoExpire, 6000)
                    } else {
                        copy(out)
                        fail("这个输入框不让自动替换，译文已复制，长按输入框粘贴")
                    }
                }.onFailure { e ->
                    fail(e.message ?: "翻译失败：${e.javaClass.simpleName}")
                }
                refreshBubble()
            }
        }
    }

    /**
     * 把输入框里的 old 换成 text。先用「设置文字」；有的 App 报成功但字没变，
     * 或者干脆不支持，就改用「全选 + 粘贴」（会占用剪贴板）。
     */
    private fun replaceText(node: AccessibilityNodeInfo, old: String, text: String): Boolean {
        node.refresh()
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args) && changed(node, old)) {
            select(node, text.length, text.length) // 光标放到最后，方便接着打字
            return true
        }
        prefs.addLog("「设置文字」没生效，改用粘贴")
        node.refresh()
        val len = node.text?.length ?: old.length
        copy(text)
        select(node, 0, len)
        if (node.performAction(AccessibilityNodeInfo.ACTION_PASTE) && changed(node, old)) return true
        prefs.addLog("粘贴也没生效")
        return false
    }

    private fun changed(node: AccessibilityNodeInfo, old: String): Boolean {
        node.refresh()
        return node.text?.toString() != old
    }

    private fun select(node: AccessibilityNodeInfo, start: Int, end: Int) {
        val sel = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, end)
        }
        node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)
    }

    /** 记录里用：哪个 App 的什么输入框 */
    private fun describe(n: AccessibilityNodeInfo): String {
        val pkg = n.packageName?.toString()?.substringAfterLast('.') ?: "?"
        val cls = n.className?.toString()?.substringAfterLast('.') ?: "?"
        return "$pkg/$cls"
    }

    private fun fail(msg: String) {
        prefs.addLog(msg)
        toast(msg)
    }

    private fun copy(text: String) {
        val cm = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("译文", text))
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    // ───────────── 长按菜单：目标语言 + 语气 ─────────────

    private fun showMenu() {
        hideMenu()
        val anchor = bubbleParams ?: return
        val fg = if (night) 0xFFE8EBF4.toInt() else 0xFF1A1D2E.toInt()
        val muted = if (night) 0xFF9AA1B6.toInt() else 0xFF6B7186.toInt()
        val accent = if (night) 0xFF9FB0FF.toInt() else 0xFF3550E0.toInt()
        val soft = if (night) 0xFF1F2640.toInt() else 0xFFEEF1FF.toInt()

        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
            elevation = dp(10).toFloat()
            background = GradientDrawable().apply {
                cornerRadius = dp(16).toFloat()
                setColor(if (night) 0xFF161A24.toInt() else Color.WHITE)
                setStroke(dp(1), if (night) 0xFF252A37.toInt() else 0xFFE5E8F0.toInt())
            }
        }

        fun label(text: String) = TextView(this).apply {
            this.text = text
            setTextColor(muted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(0, dp(4), 0, dp(6))
        }

        fun chipRow(options: List<Pair<String, String>>, current: () -> String, pick: (String) -> Unit): LinearLayout {
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            val chips = mutableListOf<Pair<String, TextView>>()
            fun paint() = chips.forEach { (key, chip) ->
                val sel = key == current()
                chip.setTextColor(if (sel) Color.WHITE else fg)
                chip.background = GradientDrawable().apply {
                    cornerRadius = dp(14).toFloat()
                    if (sel) {
                        orientation = GradientDrawable.Orientation.TL_BR
                        colors = intArrayOf(0xFF4D6BFE.toInt(), 0xFFA855F7.toInt())
                    } else {
                        setColor(soft)
                    }
                }
            }
            for ((key, name) in options) {
                val chip = TextView(this).apply {
                    text = name
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                    setPadding(dp(11), dp(6), dp(11), dp(6))
                    setOnClickListener {
                        pick(key)
                        paint()
                    }
                }
                row.addView(chip, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(6) })
                chips.add(key to chip)
            }
            paint()
            return row
        }

        panel.addView(label("翻译成"))
        panel.addView(chipRow(listOf("en" to "English", "ja" to "日本語", "ko" to "한국어", "zh-CN" to "中文"), { prefs.target }) { prefs.target = it })
        panel.addView(label("语气"))
        panel.addView(chipRow(Llm.STYLES.toList(), { prefs.style }) { prefs.style = it })

        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            setPadding(0, dp(10), 0, 0)
        }
        val settings = TextView(this).apply {
            text = "更多设置"
            setTextColor(muted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            setOnClickListener {
                hideMenu()
                startActivity(Intent(this@TranslateService, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
        }
        val go = TextView(this).apply {
            text = "翻译"
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(18), dp(8), dp(18), dp(8))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                orientation = GradientDrawable.Orientation.TL_BR
                colors = intArrayOf(0xFF4D6BFE.toInt(), 0xFFA855F7.toInt())
            }
            setOnClickListener {
                hideMenu()
                onBubbleTap()
            }
        }
        actions.addView(settings)
        actions.addView(go)
        panel.addView(actions)

        // 点菜单外面关闭
        panel.setOnTouchListener { _, e ->
            if (e.actionMasked == MotionEvent.ACTION_OUTSIDE) hideMenu()
            false
        }

        panel.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = dp(12)
            y = (anchor.y - panel.measuredHeight - dp(8)).coerceAtLeast(dp(32))
        }
        try {
            wm.addView(panel, lp)
            menu = panel
        } catch (e: Exception) {
        }
    }

    private fun hideMenu() {
        val m = menu ?: return
        try {
            wm.removeView(m)
        } catch (e: Exception) {
        }
        menu = null
    }
}
