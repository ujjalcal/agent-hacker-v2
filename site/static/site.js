// Every page loads this in <head> (no inline scripts, so the CSP needs no 'unsafe-inline' for scripts).
// The theme is set before the page paints; the rest runs once the page is parsed.
(function () {
  var root = document.documentElement;
  var KEY = "agent-hacker-theme";
  var stored = function () { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  var dark = function () { return !!(window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches); };
  var t = stored();
  root.dataset.theme = t === "dark" || t === "light" ? t : dark() ? "dark" : "light";
  var color = function () { var m = document.getElementById("themeColor"); if (m) m.content = root.dataset.theme === "dark" ? "#0c1014" : "#faf6ec"; };
  color();
  // Old links to an article were #s/<slug>; each article now has its own page.
  var old = location.hash.match(/^#s\/([a-z0-9-]+)$/);
  if (old) location.replace("/s/" + old[1]);
  document.addEventListener("DOMContentLoaded", function () {
    var b = document.getElementById("themeToggle");
    if (b) {
      var sync = function () { var d = root.dataset.theme === "dark"; b.innerHTML = d ? "&#9728; Light" : "&#9790; Dark"; b.setAttribute("aria-pressed", d ? "true" : "false"); color(); };
      b.addEventListener("click", function () { var d = root.dataset.theme === "dark" ? "light" : "dark"; root.dataset.theme = d; try { localStorage.setItem(KEY, d); } catch (e) {} sync(); });
      if (window.matchMedia) {
        var mq = matchMedia("(prefers-color-scheme: dark)");
        if (mq.addEventListener) mq.addEventListener("change", function (e) { var s = stored(); if (s !== "dark" && s !== "light") { root.dataset.theme = e.matches ? "dark" : "light"; sync(); } });
      }
      sync();
    }
    // Copy the open article's own address.
    var c = document.getElementById("synthCopy");
    if (c && c.dataset.href) c.addEventListener("click", function () {
      var url = new URL(c.dataset.href, location.href).href;
      var label = c.querySelector(".copy-text");
      var done = function () { if (label) label.textContent = "Copied"; c.classList.add("copied"); setTimeout(function () { if (label) label.textContent = "Copy link"; c.classList.remove("copied"); }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { window.prompt("Copy this link:", url); });
      else window.prompt("Copy this link:", url);
    });
  });
})();
