package com.dstranslate.app

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.Spinner
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import kotlin.concurrent.thread

/** 设置页：开启无障碍、填 API Key、选语言和语气、触发方式。改动立即保存。 */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        prefs = Prefs(this)

        findViewById<Button>(R.id.openA11y).setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        findViewById<Button>(R.id.openAppInfo).setOnClickListener {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        }

        val apiKey = findViewById<EditText>(R.id.apiKey)
        apiKey.setText(prefs.apiKey)
        apiKey.onChange { prefs.apiKey = it }

        val extra = findViewById<EditText>(R.id.extra)
        extra.setText(prefs.extra)
        extra.onChange { prefs.extra = it }

        bindSpinner(findViewById(R.id.target), Llm.LANGS, prefs.target) { prefs.target = it }
        bindSpinner(findViewById(R.id.style), Llm.STYLES, prefs.style) { prefs.style = it }

        val bubble = findViewById<Switch>(R.id.bubbleEnabled)
        bubble.isChecked = prefs.bubbleEnabled
        bubble.setOnCheckedChangeListener { _, on -> prefs.bubbleEnabled = on }
        val triple = findViewById<Switch>(R.id.tripleSpace)
        triple.isChecked = prefs.tripleSpace
        triple.setOnCheckedChangeListener { _, on -> prefs.tripleSpace = on }
        findViewById<Button>(R.id.resetPos).setOnClickListener {
            prefs.bubbleOffset = 0
            Toast.makeText(this, "已恢复默认位置", Toast.LENGTH_SHORT).show()
        }

        val testBtn = findViewById<Button>(R.id.testBtn)
        val testResult = findViewById<TextView>(R.id.testResult)
        testBtn.setOnClickListener {
            testBtn.isEnabled = false
            testResult.text = "翻译中…"
            thread {
                val r = runCatching { Llm.chat(prefs, Llm.inputMessages("你好，很高兴认识你", prefs.target, prefs.style, prefs.extra)) }
                runOnUiThread {
                    if (isDestroyed) return@runOnUiThread
                    testBtn.isEnabled = true
                    testResult.text = r.fold({ "连接成功：$it" }, { it.message ?: "翻译失败" })
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        val on = isServiceOn()
        findViewById<TextView>(R.id.statusText).text = if (on) "● 「译」按钮已开启" else "○ 还没开启「译」按钮"
        findViewById<View>(R.id.setupCard).visibility = if (on) View.GONE else View.VISIBLE
        findViewById<TextView>(R.id.logText).text = prefs.log.ifBlank { "还没有记录。在别的 App 里点「译」按钮后，回来这里能看到每一步的结果。" }
    }

    private fun isServiceOn(): Boolean {
        val enabled = Settings.Secure.getString(contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
        val cn = ComponentName(this, TranslateService::class.java)
        return enabled.split(':').any {
            it.equals(cn.flattenToString(), ignoreCase = true) || it.equals(cn.flattenToShortString(), ignoreCase = true)
        }
    }

    private fun bindSpinner(spinner: Spinner, options: Map<String, String>, current: String, onPick: (String) -> Unit) {
        val keys = options.keys.toList()
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, options.values.toList())
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        spinner.adapter = adapter
        spinner.setSelection(keys.indexOf(current).coerceAtLeast(0))
        spinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) = onPick(keys[position])
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
    }

    private fun EditText.onChange(save: (String) -> Unit) = addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
        override fun afterTextChanged(s: Editable?) = save(s?.toString().orEmpty())
    })
}
