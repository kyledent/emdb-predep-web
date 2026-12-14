// A plain script, so it runs even when the app's modules can't. If the modules failed to load
// (typically a browser that kept a cached index.html from the previous release while fetching
// new files), fetch index.html past the cache and reload once. If that doesn't help, say so.
(function () {
  "use strict";
  var KEY = "emdb-predep:boot-retry";
  function started() { return window.__emdbPredepModules === true; }
  window.addEventListener("load", function () {
    if (started()) { try { sessionStorage.removeItem(KEY); } catch (e) { /* storage off */ } return; }
    var tried = false;
    try { tried = sessionStorage.getItem(KEY) === "1"; sessionStorage.setItem(KEY, "1"); } catch (e) { tried = true; }
    if (!tried && window.fetch) {
      fetch(location.pathname, { cache: "reload" }).catch(function () {}).then(function () { location.reload(); });
      return;
    }
    var box = document.createElement("div");
    box.setAttribute("role", "alert");
    box.style.cssText = "position:fixed;left:0;right:0;top:0;z-index:99;padding:10px 14px;background:#b3261e;color:#fff;font:14px system-ui,sans-serif";
    box.textContent = "The page didn't load completely, probably because the browser kept files from an older version. "
      + "Reload with Ctrl+Shift+R (Cmd+Shift+R on a Mac). Your saved drafts are not affected.";
    document.body.prepend(box);
  });
})();
