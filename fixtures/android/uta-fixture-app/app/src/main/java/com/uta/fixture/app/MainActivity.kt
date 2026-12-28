package com.uta.fixture.app

import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.Switch
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * Disposable UTA Android fixture application.
 * Package: com.uta.fixture.app
 * Hidden ground truth (evaluator only): Compute Total (seeded bug) returns base+tax*2.
 */
class MainActivity : AppCompatActivity() {
  private val records = mutableListOf<String>()
  private val allItems = listOf("Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel")
  private lateinit var listAdapter: ArrayAdapter<String>

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(R.layout.activity_main)

    listAdapter = ArrayAdapter(this, android.R.layout.simple_list_item_1, allItems.toMutableList())
    findViewById<ListView>(R.id.item_list).adapter = listAdapter

    findViewById<Button>(R.id.nav_forms).setOnClickListener { show(R.id.screen_forms) }
    findViewById<Button>(R.id.nav_list).setOnClickListener { show(R.id.screen_list) }
    findViewById<Button>(R.id.nav_crud).setOnClickListener { show(R.id.screen_crud) }
    findViewById<Button>(R.id.nav_settings).setOnClickListener { show(R.id.screen_settings) }
    findViewById<Button>(R.id.nav_async).setOnClickListener { show(R.id.screen_async) }
    findViewById<Button>(R.id.nav_crash).setOnClickListener { show(R.id.screen_crash) }
    findViewById<Button>(R.id.nav_defects).setOnClickListener { show(R.id.screen_defects) }

    listOf(
      R.id.btn_back_forms, R.id.btn_back_list, R.id.btn_back_crud,
      R.id.btn_back_settings, R.id.btn_back_async, R.id.btn_back_crash, R.id.btn_back_defects,
    ).forEach { id -> findViewById<Button>(id).setOnClickListener { show(R.id.screen_dashboard) } }

    findViewById<Button>(R.id.btn_submit_form).setOnClickListener {
      val name = findViewById<EditText>(R.id.input_name).text.toString().trim()
      val qty = findViewById<EditText>(R.id.input_qty).text.toString().toIntOrNull()
      val status = findViewById<TextView>(R.id.form_status)
      status.text = when {
        name.isEmpty() -> "Error: name required"
        qty == null -> "Error: quantity required"
        qty < 0 || qty > 1000 -> "Error: quantity out of range"
        else -> "OK: $name x$qty"
      }
    }

    findViewById<EditText>(R.id.input_search).setOnTextChanged { q ->
      val filtered = allItems.filter { it.contains(q, ignoreCase = true) }
      listAdapter.clear()
      listAdapter.addAll(filtered)
      listAdapter.notifyDataSetChanged()
    }

    findViewById<Button>(R.id.btn_create).setOnClickListener {
      val name = findViewById<EditText>(R.id.input_record).text.toString().ifBlank { "item-${records.size + 1}" }
      records.add(name)
      findViewById<TextView>(R.id.crud_status).text = "Records: ${records.size} last=$name"
    }
    findViewById<Button>(R.id.btn_update).setOnClickListener {
      if (records.isEmpty()) {
        findViewById<TextView>(R.id.crud_status).text = "Records: 0"
      } else {
        records[0] = records[0] + "-upd"
        findViewById<TextView>(R.id.crud_status).text = "Records: ${records.size} first=${records[0]}"
      }
    }
    findViewById<Button>(R.id.btn_delete).setOnClickListener {
      if (records.isNotEmpty()) records.removeAt(0)
      findViewById<TextView>(R.id.crud_status).text = "Records: ${records.size}"
    }

    val prefs = getSharedPreferences("uta_p16", Context.MODE_PRIVATE)
    val toggle = findViewById<Switch>(R.id.toggle_feature)
    toggle.isChecked = prefs.getBoolean("feature", false)
    findViewById<TextView>(R.id.settings_status).text = "Feature: ${if (toggle.isChecked) "on" else "off"}"
    toggle.setOnCheckedChangeListener { _, checked ->
      prefs.edit().putBoolean("feature", checked).apply()
      findViewById<TextView>(R.id.settings_status).text = "Feature: ${if (checked) "on" else "off"}"
    }

    findViewById<Button>(R.id.btn_load).setOnClickListener {
      val progress = findViewById<ProgressBar>(R.id.progress)
      val status = findViewById<TextView>(R.id.async_status)
      progress.visibility = View.VISIBLE
      status.text = "Loading"
      Handler(Looper.getMainLooper()).postDelayed({
        progress.visibility = View.GONE
        status.text = "Loaded"
      }, 1200)
    }

    findViewById<Button>(R.id.btn_crash).setOnClickListener {
      throw RuntimeException("UTA_FIXTURE_INTENTIONAL_TEST_CRASH")
    }

    findViewById<Button>(R.id.btn_compute_buggy).setOnClickListener {
      val base = findViewById<EditText>(R.id.input_total_base).text.toString().toIntOrNull() ?: 0
      val tax = findViewById<EditText>(R.id.input_total_tax).text.toString().toIntOrNull() ?: 0
      // Seeded defect: double-counts tax
      findViewById<TextView>(R.id.total_status).text = "Total: ${base + tax * 2}"
    }
    findViewById<Button>(R.id.btn_compute_fixed).setOnClickListener {
      val base = findViewById<EditText>(R.id.input_total_base).text.toString().toIntOrNull() ?: 0
      val tax = findViewById<EditText>(R.id.input_total_tax).text.toString().toIntOrNull() ?: 0
      findViewById<TextView>(R.id.total_status).text = "Total: ${base + tax}"
    }

    show(R.id.screen_dashboard)
  }

  private fun show(id: Int) {
    listOf(
      R.id.screen_dashboard, R.id.screen_forms, R.id.screen_list, R.id.screen_crud,
      R.id.screen_settings, R.id.screen_async, R.id.screen_crash, R.id.screen_defects,
    ).forEach { screen ->
      findViewById<View>(screen).visibility = if (screen == id) View.VISIBLE else View.GONE
    }
  }
}

private fun EditText.setOnTextChanged(block: (String) -> Unit) {
  addTextChangedListener(object : android.text.TextWatcher {
    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
      block(s?.toString().orEmpty())
    }
    override fun afterTextChanged(s: android.text.Editable?) {}
  })
}
