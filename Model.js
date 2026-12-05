// Parse and validate the check_updates.py JSON output. The scan result is
// produced by a subprocess and cached on disk, so treat it as untrusted
// input: keep only the repos this widget knows how to render and the fields
// it actually uses, with all strings and collections bounded. Update
// commands are owned by the widget, never by the scan output: the scanner
// reports the AUR helper as a fixed enum and the widget rebuilds the
// command from it.
var MAX_REPOS = 16
var MAX_PACKAGES_PER_REPO = 1000
var MAX_COUNT = 1000000
var MAX_NAME_LEN = 200
var MAX_VER_LEN = 100
var KNOWN_REPO_IDS = {
  "system": true,
  "aur": true,
  "flatpak": true,
  "plugins": true,
  "mise": true
}
var AUR_HELPERS = ["yay", "paru"]

function text(value, limit) {
  if (value === undefined || value === null) return ""
  var result = typeof value === "string" ? value : String(value)
  return result.length > limit ? result.slice(0, limit) : result
}

function count(value, limit) {
  var number = Number(value)
  if (!isFinite(number) || number <= 0) return 0
  return Math.min(Math.floor(number), limit)
}

function boolValue(value, fallback) {
  if (value === undefined || value === null) return fallback
  if (typeof value === "string") return value !== "false" && value !== "0" && value !== ""
  return value !== false
}

// The combined Hexciri + Arch repo is the only one whose update action is
// the managed pipeline. A bare pacman system upgrade bypasses the managed
// pipeline and skips the transcript, keyrings, migrations, and
// post-update hooks, so it is never an update action here.
// Commands are bare, with no wait-for-keypress suffix: the widget runs
// them through hexciri-launch-floating-terminal-with-presentation, whose
// wrapper shows the Hexciri logo, runs the command, then shows Done and
// waits for a keypress itself. (The 2.0.0 read-prompt suffix was a
// workaround for plain xdg-terminal-exec closing instantly on success;
// with the wrapper it would prompt twice.)
function updateCommandFor(repo, updateScriptPath) {
  var id = String((repo && repo.id) || "")
  if (id === "system") return "hexciri update"
  if (id === "aur") {
    var helper = String((repo && repo.updater) || "")
    if (AUR_HELPERS.indexOf(helper) === -1) return ""
    return helper + " -Sua"
  }
  if (id === "flatpak") return "flatpak update"
  if (id === "plugins") {
    // Selective update: scripts/update_plugins_themes.py checks each
    // plugin and theme first and only pulls the ones behind upstream.
    // The blanket `hexciri plugin update --yes; hexciri theme update`
    // touches every plugin and pulls every theme on each run. It stays
    // as the fallback when the widget did not pass a script path, and
    // when the script file itself is missing: updateScriptPath is a
    // hardcoded string, so it is never empty even when the file is
    // absent, and a bare `python3 <missing>` fails at launch with no
    // fallback. The test keeps the selective update when the script
    // is there and runs the manual command that works when it is not.
    var script = String(updateScriptPath || "")
    if (script) return "if [ -f " + script + " ]; then python3 " + script + "; else hexciri plugin update --yes; hexciri theme update; fi"
    return "hexciri plugin update --yes; hexciri theme update"
  }
  // Mise runs the managed step, not bare `mise up`: hexciri-update-mise
  // runs the same `MISE_MINIMUM_RELEASE_AGE=0 mise up` but captures the
  // output, prints one status line on success, and shows the full log on
  // failure. The button and the system update then run the same code, so
  // a per-tool failure reads the same from either path. (2026-12-03:
  // bare `mise up` from the button failed mid-run with a few per-tool
  // errors and only a bare Failed line; the managed step is the one the
  // system update's mise path uses.)
  if (id === "mise") return "hexciri-update-mise"
  return ""
}

function parseRepoList(raw) {
  var data
  try {
    data = JSON.parse(String(raw || "{}"))
  } catch (e) {
    return { repos: [], total: 0 }
  }
  if (!data || !Array.isArray(data.repos)) return { repos: [], total: 0 }

  var repos = []
  for (var i = 0; i < data.repos.length && repos.length < MAX_REPOS; i++) {
    var source = data.repos[i]
    if (!source || typeof source !== "object" || Array.isArray(source)) continue
    var id = text(source.id, 64)
    if (!Object.prototype.hasOwnProperty.call(KNOWN_REPO_IDS, id)) continue

    var packages = []
    if (Array.isArray(source.packages)) {
      for (var j = 0; j < source.packages.length && packages.length < MAX_PACKAGES_PER_REPO; j++) {
        var sourcePackage = source.packages[j]
        if (!sourcePackage || typeof sourcePackage !== "object" || Array.isArray(sourcePackage)) continue
        var name = text(sourcePackage.name, MAX_NAME_LEN)
        if (!name) continue
        var behind = count(sourcePackage.behind, MAX_COUNT)
        if (behind > 0) {
          // A behind entry is a git checkout with no versions — except
          // hexciri-dev-checkout, whose scanner entry also carries the
          // checked-out commit (from) and the upstream tip (to) as short
          // SHAs. Pass the pair through when both are present so the
          // tooltip's versioned System section renders commit -> commit
          // instead of undefined -> undefined. Behind-only entries
          // (plugins/themes) are unchanged.
          var entry = { name: name, behind: behind }
          var from = text(sourcePackage.from, MAX_VER_LEN)
          var to = text(sourcePackage.to, MAX_VER_LEN)
          if (from && to) { entry.from = from; entry.to = to }
          packages.push(entry)
        } else {
          packages.push({
            name: name,
            from: text(sourcePackage.from, MAX_VER_LEN),
            to: text(sourcePackage.to, MAX_VER_LEN)
          })
        }
      }
    }

    var repo = {
      id: id,
      name: text(source.name, 80) || id,
      count: count(source.count, MAX_COUNT),
      installed: source.installed === true,
      packages: packages
    }
    if (id === "system") repo.hexciriPending = source.hexciriPending === true
    if (id === "aur") {
      var updater = text(source.updater, 32)
      repo.updater = AUR_HELPERS.indexOf(updater) === -1 ? "" : updater
    }
    repos.push(repo)
  }
  return { repos: repos, total: count(data.total, MAX_COUNT) }
}

// Automatic background scans are on unless explicitly turned off. Off means
// the scanner runs only when the panel is opened or refreshed by hand.
function autoRefreshEnabled(value) {
  return value !== false
}

if (typeof module !== "undefined") {
  module.exports = {
    parseRepoList: parseRepoList,
    updateCommandFor: updateCommandFor,
    autoRefreshEnabled: autoRefreshEnabled,
    boolValue: boolValue,
    text: text,
    count: count,
    MAX_REPOS: MAX_REPOS,
    MAX_PACKAGES_PER_REPO: MAX_PACKAGES_PER_REPO,
    MAX_COUNT: MAX_COUNT,
    KNOWN_REPO_IDS: KNOWN_REPO_IDS,
    AUR_HELPERS: AUR_HELPERS
  }
}
