// Every page loads this in <head> (no inline scripts, so the CSP needs no 'unsafe-inline' for scripts).
// The theme is set before the page paints; the rest runs once the page is parsed.
(function () {
  var root = document.documentElement;
  var KEY = "agent-hacker-theme";
  var stored = function () { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  var t = stored();
  root.dataset.theme = t === "dark" || t === "light" ? t : "dark";
  var color = function () { var m = document.getElementById("themeColor"); if (m) m.content = root.dataset.theme === "dark" ? "#141412" : "#faf6ec"; };
  color();
  // Old links to an article were #s/<slug>; each article now has its own page.
  var old = location.hash.match(/^#s\/([a-z0-9-]+)$/);
  if (old) location.replace("/s/" + old[1]);
  document.addEventListener("DOMContentLoaded", function () {
    var b = document.getElementById("themeToggle");
    if (b) {
      var sync = function () { var d = root.dataset.theme === "dark"; b.innerHTML = d ? "&#9728;" : "&#9790;"; b.setAttribute("aria-pressed", d ? "true" : "false"); color(); };
      b.addEventListener("click", function () { var d = root.dataset.theme === "dark" ? "light" : "dark"; root.dataset.theme = d; try { localStorage.setItem(KEY, d); } catch (e) {} sync(); });
      sync();
    }
    // Keep authored marks intact. Give a single measured result in an
    // unmarked opening paragraph the same treatment as the print preview.
    document.querySelectorAll(".lead p, #synthBody .synth-meta + .synth-p").forEach(function (p) {
      if (p.querySelector("mark")) return;
      var walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (var node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement.closest("a, code, strong, em")) continue;
        var measure = /\b\d[\d,]*(?:\.\d+)?(?:%| of \d[\d,]*\b)/.exec(node.data);
        if (!measure) continue;
        var value = node.splitText(measure.index);
        value.splitText(measure[0].length);
        var mark = document.createElement("mark");
        value.replaceWith(mark);
        mark.append(value);
        break;
      }
    });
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
