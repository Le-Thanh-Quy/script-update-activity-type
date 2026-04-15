/**
 * Automation Script – Update Activity Type from CSV
 *
 * Updates the "Activity Type" field for places in the TasteVietnam admin system
 * using data from a CSV file.
 *
 * Usage:
 *   node update-activity-type.js [options]
 *
 * Options:
 *   --headed        Run in headed mode (default: headless)
 *   --csv <path>    Path to CSV file (default: ./DatabaseHoiAn - Things To Do.csv)
 *   --start <n>     Start from row n (0-indexed, default: 0)
 *   --limit <n>     Process only n rows (default: all)
 *   --slow          Add extra delays for slower connections
 */

const { chromium } = require("playwright");
const { parse } = require("csv-parse/sync");
const fs = require("fs");
const path = require("path");

// ─── Configuration ──────────────────────────────────────────────────────────────

const CONFIG = {
  ADMIN_URL: "https://tastevietnam-admin.dev.keystacklabs.com",
  MANAGE_PLACES_URL:
    "https://tastevietnam-admin.dev.keystacklabs.com/manage-places",
  EMAIL: "taste.admin@gmail.com",
  PASSWORD: "Admin@123",
  TIMEOUTS: {
    navigation: 30000,
    search: 5000,
    action: 5000,
    dropdown: 2000,
    save: 15000,
    reload: 15000,
  },
};

// ─── Parse CLI Arguments ────────────────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    headed: false,
    csvPath: path.join(__dirname, "DatabaseHoiAn - Things To Do.csv"),
    start: 0,
    limit: Infinity,
    slow: false,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--headed":
        options.headed = true;
        break;
      case "--csv":
        options.csvPath = args[++i];
        break;
      case "--start":
        options.start = parseInt(args[++i], 10);
        break;
      case "--limit":
        options.limit = parseInt(args[++i], 10);
        break;
      case "--slow":
        options.slow = true;
        break;
    }
  }
  return options;
}

// ─── CSV Parser ─────────────────────────────────────────────────────────────────

function loadCSV(csvPath) {
  const content = fs.readFileSync(csvPath, "utf-8");
  const records = parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  });

  return records.map((row) => ({
    name: (row.Name || row.name || "").trim(),
    type: (row.Type || row.type || "").trim(),
  }));
}

/**
 * Parse the type column into individual Activity Type values.
 *
 * Types are separated by "/" (e.g. "Galleries / Gift / Workshop" → ["Galleries", "Gift", "Workshop"]).
 * Each individual value is trimmed and searched separately in the dropdown.
 */
function parseTypes(typeString) {
  if (!typeString) return [];
  return typeString
    .split("/")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

// ─── Logger ─────────────────────────────────────────────────────────────────────

class Logger {
  constructor() {
    this.results = [];
    this.logFile = path.join(__dirname, "result.csv");
    this.logTxt = path.join(__dirname, "result.log");

    // Write CSV header
    fs.writeFileSync(this.logFile, "Row,Name,Status,URL,Error\n");
    fs.writeFileSync(
      this.logTxt,
      `=== Activity Type Update Log ===\nStarted: ${new Date().toISOString()}\n\n`
    );
  }

  log(rowIndex, name, status, url = "", error = "") {
    const entry = { rowIndex, name, status, url, error };
    this.results.push(entry);

    const colorMap = {
      SUCCESS: "\x1b[32m",
      FAILED: "\x1b[31m",
      NOT_FOUND: "\x1b[33m",
    };
    const color = colorMap[status] || "\x1b[0m";
    const reset = "\x1b[0m";

    console.log(
      `${color}[${status}]${reset} Row ${rowIndex}: "${name}" ${url ? `→ ${url}` : ""} ${error ? `| Error: ${error}` : ""}`
    );

    const escapedName = `"${name.replace(/"/g, '""')}"`;
    const escapedError = `"${(error || "").replace(/"/g, '""')}"`;
    fs.appendFileSync(
      this.logFile,
      `${rowIndex},${escapedName},${status},${url},${escapedError}\n`
    );
    fs.appendFileSync(
      this.logTxt,
      `[${new Date().toISOString()}] Row ${rowIndex} | ${status} | "${name}" | ${url} | ${error}\n`
    );
  }

  summary() {
    const total = this.results.length;
    const success = this.results.filter((r) => r.status === "SUCCESS").length;
    const failed = this.results.filter((r) => r.status === "FAILED").length;
    const notFound = this.results.filter(
      (r) => r.status === "NOT_FOUND"
    ).length;

    const summary = `
════════════════════════════════════
  SUMMARY
════════════════════════════════════
  Total processed: ${total}
  ✓ Success:       ${success}
  ✗ Failed:        ${failed}
  ? Not Found:     ${notFound}
════════════════════════════════════
  Results saved to: ${this.logFile}
  Full log:         ${this.logTxt}
════════════════════════════════════`;

    console.log(summary);
    fs.appendFileSync(this.logTxt, `\n${summary}\n`);
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────────

/**
 * Normalize a string for comparison: lowercase, strip diacritics, trim.
 */
function normalize(str) {
  return (str || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip diacritics
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

/**
 * Check if two names are a fuzzy match.
 */
function namesMatch(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  // Check without special characters
  const cleanA = na.replace(/[^a-z0-9\s]/g, "");
  const cleanB = nb.replace(/[^a-z0-9\s]/g, "");
  return (
    cleanA === cleanB ||
    cleanA.includes(cleanB) ||
    cleanB.includes(cleanA)
  );
}

/**
 * Wait for network to be idle.
 */
async function waitForStable(page, timeout = 2000) {
  try {
    await page.waitForLoadState("networkidle", { timeout });
  } catch {
    await page.waitForTimeout(1000);
  }
}

/**
 * Generate search queries from a name — full name, then progressively shorter.
 * Handles cases where admin system uses slightly different names.
 */
function getSearchQueries(name) {
  const queries = [name]; // Try full name first
  const words = name.split(/\s+/);
  if (words.length > 3) queries.push(words.slice(0, 3).join(" "));
  if (words.length > 2) queries.push(words.slice(0, 2).join(" "));
  return queries;
}

// ─── Page Actions ───────────────────────────────────────────────────────────────

/**
 * Login to the admin system.
 */
async function login(page) {
  console.log("🔐 Logging in...");
  await page.goto(CONFIG.ADMIN_URL, {
    waitUntil: "networkidle",
    timeout: CONFIG.TIMEOUTS.navigation,
  });
  await page.waitForTimeout(1000);

  await page.locator("#normal_login_email").fill(CONFIG.EMAIL);
  await page.locator("#normal_login_password").fill(CONFIG.PASSWORD);
  await page.locator('button[type="submit"]').click();

  await page.waitForURL((url) => !url.pathname.endsWith("/"), {
    timeout: CONFIG.TIMEOUTS.navigation,
  });
  await waitForStable(page);
  console.log("✅ Logged in successfully\n");
}

/**
 * Navigate to Manage Places → Things To Do tab.
 * Waits for the table to load with data rows.
 */
async function navigateToThingsToDo(page) {
  await page.goto(CONFIG.MANAGE_PLACES_URL, {
    waitUntil: "networkidle",
    timeout: CONFIG.TIMEOUTS.navigation,
  });
  await page.waitForTimeout(1500);

  // Click "Things To Do" tab
  const tab = page.locator('button:has-text("Things To Do")');
  await tab.waitFor({ state: "visible", timeout: CONFIG.TIMEOUTS.action });
  await tab.click();

  // Wait for table data to appear (either rows or empty state)
  await Promise.race([
    page.waitForSelector(".ant-table-row.ant-table-row-level-0", {
      timeout: CONFIG.TIMEOUTS.navigation,
    }),
    page.waitForSelector(".ant-empty", {
      timeout: CONFIG.TIMEOUTS.navigation,
    }),
  ]).catch(() => {});

  await page.waitForTimeout(1500);
}

/**
 * Search for a place by name. Returns the number of visible result rows.
 */
async function searchPlace(page, query) {
  const searchInput = page.locator(
    'input[placeholder="Search by name, address..."]'
  );
  await searchInput.waitFor({
    state: "visible",
    timeout: CONFIG.TIMEOUTS.action,
  });

  // Clear field, then type search query
  await searchInput.click();
  await searchInput.fill("");
  await page.waitForTimeout(500);
  await searchInput.fill(query);

  // Wait for search results to load
  await page.waitForTimeout(CONFIG.TIMEOUTS.search);
  await waitForStable(page, 2000);

  // Count visible result rows
  const visibleRows = page.locator(".ant-table-row.ant-table-row-level-0");
  return await visibleRows.count();
}

/**
 * Find and click the best matching row from search results.
 * Returns { url, rowName } or null if no match found.
 */
async function selectBestMatch(page, expectedName) {
  const rows = page.locator(".ant-table-row.ant-table-row-level-0");
  const rowCount = await rows.count();

  if (rowCount === 0) return null;

  // Collect all row names and find best match
  let bestIndex = -1;
  let bestScore = -1;
  const rowNames = [];

  for (let i = 0; i < rowCount; i++) {
    const nameCell = rows
      .nth(i)
      .locator(".ant-table-cell:nth-child(2) .font-medium");
    const rowName = (await nameCell.textContent().catch(() => "")) || "";
    rowNames.push(rowName.trim());

    const na = normalize(expectedName);
    const nb = normalize(rowName);

    let score = 0;
    if (na === nb) score = 100;
    else if (nb.startsWith(na) || na.startsWith(nb)) score = 80;
    else if (nb.includes(na) || na.includes(nb)) score = 60;
    else {
      const cleanA = na.replace(/[^a-z0-9\s]/g, "");
      const cleanB = nb.replace(/[^a-z0-9\s]/g, "");
      if (cleanA === cleanB) score = 90;
      else if (cleanB.includes(cleanA) || cleanA.includes(cleanB)) score = 50;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  if (bestIndex === -1 || bestScore < 50) {
    console.log(
      `    ⚠ No good match. Results: [${rowNames.slice(0, 3).join(" | ")}]`
    );
    return null;
  }

  console.log(
    `    ✓ Best match: "${rowNames[bestIndex]}" (score: ${bestScore})`
  );

  await rows.nth(bestIndex).click();

  await page.waitForURL(
    (url) => url.pathname.match(/\/manage-places\/.+/),
    { timeout: CONFIG.TIMEOUTS.navigation }
  );
  await waitForStable(page);
  await page.waitForTimeout(1500);

  return { url: page.url(), rowName: rowNames[bestIndex] };
}

/**
 * Get the Activity Type form-item container.
 */
function getActivityTypeContainer(page) {
  return page.locator('.ant-form-item:has(label[for="original_type"])');
}

/**
 * Get current selected Activity Type values.
 */
async function getCurrentActivityTypes(page) {
  const container = getActivityTypeContainer(page);
  const items = container.locator(".ant-select-selection-item-content");
  const count = await items.count();
  const values = [];
  for (let i = 0; i < count; i++) {
    const text = await items.nth(i).textContent();
    if (text) values.push(text.trim());
  }
  return values;
}

/**
 * Remove all existing selected Activity Type values.
 */
async function clearActivityTypes(page) {
  const container = getActivityTypeContainer(page);
  let maxAttempts = 30;

  while (maxAttempts-- > 0) {
    const removeButtons = container.locator(
      ".ant-select-selection-item-remove"
    );
    const count = await removeButtons.count();
    if (count === 0) break;
    await removeButtons.first().click();
    await page.waitForTimeout(300);
  }
}

/**
 * Add a single Activity Type value by searching and selecting from the dropdown.
 * Searches with the exact value, scrolls through ALL options to find an exact 1-1 match.
 * Returns the name of the actually selected option, or null if failed.
 */
async function addActivityType(page, value) {
  const container = getActivityTypeContainer(page);
  const searchInput = container.locator(
    ".ant-select-selection-search-input"
  );

  // Click to open dropdown, then type the exact value to filter
  await searchInput.click();
  await page.waitForTimeout(300);
  await searchInput.fill(value);
  await page.waitForTimeout(CONFIG.TIMEOUTS.dropdown);

  const dropdown = page.locator(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"
  );

  try {
    await dropdown.waitFor({ state: "visible", timeout: 3000 });
  } catch {
    console.log(`    ⚠ Dropdown did not appear for "${value}"`);
    await page.keyboard.press("Escape");
    return null;
  }

  // Collect ALL option titles by scrolling through the dropdown
  const allTitles = await collectAllDropdownOptions(page, dropdown);
  console.log(`    📜 Found ${allTitles.length} option(s) in dropdown`);

  // Strategy 1: Exact match (case-sensitive)
  let matchTitle = allTitles.find((t) => t === value);

  // Strategy 2: Case-insensitive exact match
  if (!matchTitle) {
    matchTitle = allTitles.find(
      (t) => t.toLowerCase() === value.toLowerCase()
    );
  }

  // Strategy 3: Normalized match (strip diacritics)
  if (!matchTitle) {
    const normValue = normalize(value);
    matchTitle = allTitles.find((t) => normalize(t) === normValue);
  }

  if (matchTitle) {
    const clicked = await scrollAndClickOption(page, dropdown, matchTitle);
    if (clicked) return matchTitle;
  }

  // No exact match found — log available options for debugging
  console.log(`    ⚠ No exact dropdown option found for "${value}"`);
  if (allTitles.length > 0 && allTitles.length <= 15) {
    for (const t of allTitles) {
      console.log(`      Available: "${t}"`);
    }
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  return null;
}

/**
 * Collect ALL option titles from the dropdown by scrolling through it.
 * Ant Design virtualizes long lists, so we must scroll to reveal all items.
 */
async function collectAllDropdownOptions(page, dropdown) {
  const titles = new Set();
  let staleRounds = 0;

  // Collect currently visible options
  const collectVisible = async () => {
    const options = dropdown.locator(".ant-select-item-option");
    const count = await options.count();
    for (let i = 0; i < count; i++) {
      const title = await options.nth(i).getAttribute("title");
      if (title) titles.add(title.trim());
    }
  };

  await collectVisible();

  // Scroll down through the dropdown to load all virtualized items
  const scrollContainer = dropdown.locator(".rc-virtual-list-holder");
  const hasVirtualList = (await scrollContainer.count()) > 0;

  if (hasVirtualList) {
    while (staleRounds < 3) {
      const prevSize = titles.size;

      await scrollContainer.evaluate((el) => {
        el.scrollTop += 200;
      });
      await page.waitForTimeout(300);
      await collectVisible();

      if (titles.size === prevSize) {
        staleRounds++;
      } else {
        staleRounds = 0;
      }
    }

    // Scroll back to top
    await scrollContainer.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.waitForTimeout(200);
  }

  return Array.from(titles);
}

/**
 * Scroll the dropdown to find and click an option with the exact given title.
 * Returns true if clicked successfully.
 */
async function scrollAndClickOption(page, dropdown, targetTitle) {
  // Escape quotes for the CSS selector
  const cssTitle = targetTitle.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

  // Try direct click if already visible
  const directOption = dropdown.locator(
    `.ant-select-item-option[title="${cssTitle}"]`
  );
  if ((await directOption.count()) > 0) {
    try {
      if (await directOption.first().isVisible()) {
        await directOption.first().click();
        await page.waitForTimeout(500);
        return true;
      }
    } catch {}
  }

  // Scroll through the virtual list to find it
  const scrollContainer = dropdown.locator(".rc-virtual-list-holder");
  const hasVirtualList = (await scrollContainer.count()) > 0;

  if (hasVirtualList) {
    await scrollContainer.evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(200);

    for (let attempt = 0; attempt < 50; attempt++) {
      // Check if the target option is now visible
      const opts = dropdown.locator(".ant-select-item-option");
      const count = await opts.count();
      for (let i = 0; i < count; i++) {
        const title = await opts.nth(i).getAttribute("title");
        if (title && title.trim() === targetTitle) {
          try {
            if (await opts.nth(i).isVisible()) {
              await opts.nth(i).click();
              await page.waitForTimeout(500);
              return true;
            }
          } catch {}
        }
      }

      // Scroll further down
      await scrollContainer.evaluate((el) => { el.scrollTop += 150; });
      await page.waitForTimeout(200);
    }
  }

  // Fallback: try scrollIntoView
  const allOpts = dropdown.locator(".ant-select-item-option");
  const count = await allOpts.count();
  for (let i = 0; i < count; i++) {
    const title = await allOpts.nth(i).getAttribute("title");
    if (title && title.trim() === targetTitle) {
      await allOpts.nth(i).scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await allOpts.nth(i).click();
      await page.waitForTimeout(500);
      return true;
    }
  }

  console.log(`    ⚠ Could not scroll to and click "${targetTitle}"`);
  return false;
}

/**
 * Save form changes and verify via API response.
 * Returns true if save API returned 200.
 */
async function saveChanges(page) {
  const saveBtn = page.locator('button:has-text("Save Changes")');
  await saveBtn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);

  // Set up API response listener BEFORE clicking
  const responsePromise = page.waitForResponse(
    (resp) =>
      resp.url().includes("/v1/places/") &&
      (resp.request().method() === "PUT" ||
        resp.request().method() === "PATCH" ||
        resp.request().method() === "POST"),
    { timeout: CONFIG.TIMEOUTS.save }
  );

  await saveBtn.click();

  try {
    const response = await responsePromise;
    const status = response.status();
    if (status === 200) {
      console.log("  ✅ Saved (API 200)");
      await page.waitForTimeout(1000);
      return true;
    } else {
      const body = await response.text().catch(() => "");
      console.log(
        `  ❌ Save failed (${status}): ${body.substring(0, 200)}`
      );
      return false;
    }
  } catch {
    // No API response captured — check for notification
    try {
      await page.waitForSelector(".ant-notification", { timeout: 5000 });
      const text = await page
        .locator(".ant-notification")
        .textContent()
        .catch(() => "");
      if (text?.toLowerCase().includes("success")) {
        console.log("  ✅ Saved (notification)");
        return true;
      }
    } catch {}
    console.log("  ⚠ Could not confirm save result");
    await page.waitForTimeout(3000);
    return false;
  }
}

/**
 * Verify Activity Types match after page reload.
 */
async function verifyActivityTypes(page, expectedTypes) {
  await page.reload({
    waitUntil: "networkidle",
    timeout: CONFIG.TIMEOUTS.reload,
  });
  await page.waitForTimeout(2000);

  const currentTypes = await getCurrentActivityTypes(page);

  const expectedSet = new Set(expectedTypes.map((t) => normalize(t)));
  const currentSet = new Set(currentTypes.map((t) => normalize(t)));

  if (expectedSet.size !== currentSet.size)
    return { match: false, currentTypes };
  for (const val of expectedSet) {
    if (!currentSet.has(val)) return { match: false, currentTypes };
  }
  return { match: true, currentTypes };
}

// ─── Main Processing ────────────────────────────────────────────────────────────

async function processRow(page, row, rowIndex, logger) {
  const { name, type } = row;

  if (!name) {
    logger.log(rowIndex, "(empty)", "FAILED", "", "Empty name in CSV");
    return;
  }

  const targetTypes = parseTypes(type);
  if (targetTypes.length === 0) {
    logger.log(rowIndex, name, "FAILED", "", "No valid types in CSV");
    return;
  }

  console.log(
    `\n📋 [Row ${rowIndex}] "${name}" → [${targetTypes.join(", ")}]`
  );

  try {
    // Step 1: Navigate to Things To Do listing
    await navigateToThingsToDo(page);

    // Step 2: Search with progressive queries until we find a match
    const queries = getSearchQueries(name);
    let result = null;

    for (const query of queries) {
      console.log(`  🔍 Searching: "${query}"`);
      const rowCount = await searchPlace(page, query);

      if (rowCount === 0) {
        console.log(`    → No results`);
        continue;
      }

      console.log(`    → ${rowCount} result(s)`);
      result = await selectBestMatch(page, name);
      if (result) break;
    }

    if (!result) {
      logger.log(
        rowIndex,
        name,
        "NOT_FOUND",
        "",
        "No matching search results"
      );
      return;
    }

    const detailUrl = result.url;
    console.log(`  📄 Detail: ${detailUrl}`);

    // Step 3: Read current Activity Types
    const beforeTypes = await getCurrentActivityTypes(page);
    console.log(`  📎 Current: [${beforeTypes.join(", ")}]`);

    // Step 4: Clear all existing Activity Types
    console.log("  🗑  Clearing...");
    await clearActivityTypes(page);

    // Step 5: Add target Activity Types
    console.log(`  ➕ Adding: [${targetTypes.join(", ")}]`);
    const addedTypes = [];
    for (const typeVal of targetTypes) {
      const added = await addActivityType(page, typeVal);
      if (added) {
        addedTypes.push(added);
        console.log(`    ✓ Added: "${added}"`);
      } else {
        console.log(`    ✗ Failed: "${typeVal}"`);
      }
    }

    if (addedTypes.length === 0) {
      logger.log(
        rowIndex,
        name,
        "FAILED",
        detailUrl,
        "No types could be selected from dropdown"
      );
      return;
    }

    // Step 6: Confirm selection before save
    const selectedBeforeSave = await getCurrentActivityTypes(page);
    console.log(`  📋 Selected: [${selectedBeforeSave.join(", ")}]`);

    // Step 7: Save changes
    console.log("  💾 Saving...");
    const saveOk = await saveChanges(page);

    if (!saveOk) {
      logger.log(
        rowIndex,
        name,
        "FAILED",
        detailUrl,
        "Save API did not return success"
      );
      return;
    }

    // Step 8: Reload and verify
    console.log("  🔄 Verifying...");
    const { match, currentTypes } = await verifyActivityTypes(
      page,
      addedTypes
    );

    if (match) {
      logger.log(rowIndex, name, "SUCCESS", detailUrl);
    } else {
      logger.log(
        rowIndex,
        name,
        "FAILED",
        detailUrl,
        `Verification failed. Expected: [${addedTypes.join(", ")}], Got: [${currentTypes.join(", ")}]`
      );
    }
  } catch (error) {
    logger.log(rowIndex, name, "FAILED", "", `Exception: ${error.message}`);
    console.error(`  ❌ Error: ${error.message}`);

    // Recover
    try {
      await page.goto(CONFIG.MANAGE_PLACES_URL, {
        waitUntil: "networkidle",
        timeout: CONFIG.TIMEOUTS.navigation,
      });
    } catch {}
  }
}

// ─── Entry Point ────────────────────────────────────────────────────────────────

(async () => {
  const options = parseArgs();
  console.log("═══════════════════════════════════════════════");
  console.log("  Activity Type Updater");
  console.log("═══════════════════════════════════════════════");
  console.log(`  CSV:     ${options.csvPath}`);
  console.log(`  Mode:    ${options.headed ? "Headed" : "Headless"}`);
  console.log(`  Start:   Row ${options.start}`);
  console.log(`  Limit:   ${options.limit === Infinity ? "All" : options.limit}`);
  console.log("═══════════════════════════════════════════════\n");

  if (!fs.existsSync(options.csvPath)) {
    console.error(`❌ CSV file not found: ${options.csvPath}`);
    process.exit(1);
  }

  const allRows = loadCSV(options.csvPath);
  console.log(`📄 Loaded ${allRows.length} rows from CSV`);

  const rows = allRows.slice(options.start, options.start + options.limit);
  console.log(
    `📊 Processing rows ${options.start} to ${options.start + rows.length - 1} (${rows.length} rows)\n`
  );

  const logger = new Logger();

  const browser = await chromium.launch({
    headless: !options.headed,
    slowMo: options.slow ? 100 : 0,
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(CONFIG.TIMEOUTS.navigation);

  try {
    await login(page);

    for (let i = 0; i < rows.length; i++) {
      const rowIndex = options.start + i;
      await processRow(page, rows[i], rowIndex, logger);
    }
  } catch (error) {
    console.error("\n💥 Fatal error:", error.message);
  } finally {
    await browser.close();
    logger.summary();
  }
})();
