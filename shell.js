/* Phone-only extras around the shared page: offline install (service worker),
   "new lessons" notice, Add-to-Home-Screen hint, and progress backup/restore. */
(function () {
"use strict";
const $ = s => document.querySelector(s);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/* ---- offline + updates */
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js").catch(e => console.warn("offline mode unavailable", e));
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) return;                  // first install, nothing new to show
    banner("New lessons are ready.", "Refresh", () => location.reload());
  });
}
// Ask the browser not to clear stored progress when space runs low.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---- styles for the extras */
const css = document.createElement("style");
css.textContent = `
#kBanner{position:fixed;left:12px;right:12px;bottom:calc(14px + env(safe-area-inset-bottom));z-index:60;display:flex;gap:10px;align-items:center;
  background:var(--card,#fff);border:2px solid var(--line,#ddd);border-radius:16px;padding:10px 12px;box-shadow:0 6px 0 var(--line,#ddd);font-weight:800}
#kBanner span{flex:1}#kBanner button{flex:none}
#kBackup p{margin:0 0 10px}#kBackup .row{display:flex;gap:8px;flex-wrap:wrap}#kBackup .row .btn{flex:1;min-width:120px}
body{padding-bottom:env(safe-area-inset-bottom)}header{padding-top:max(env(safe-area-inset-top),0px)}`;
document.head.appendChild(css);

function banner(msg, label, fn) {
  $("#kBanner")?.remove();
  const b = document.createElement("div"); b.id = "kBanner"; b.setAttribute("role", "status");
  b.innerHTML = `<span></span><button class="btn">${label}</button><button class="btn ghost" aria-label="Dismiss">×</button>`;
  b.querySelector("span").textContent = msg;
  const [go, x] = b.querySelectorAll("button");
  go.onclick = () => { b.remove(); fn(); }; x.onclick = () => b.remove();
  document.body.appendChild(b);
}

/* ---- Add to Home Screen hint (once, only in a browser tab) */
if (!standalone && !localStorage.getItem("kaftar.installHint")) {
  setTimeout(() => {
    localStorage.setItem("kaftar.installHint", "1");
    banner(ios ? "Install: tap Share, then “Add to Home Screen”." : "Install: open the browser menu, then “Add to Home screen”.", "OK", () => {});
  }, 2500);
}

/* ---- backup panel on the home screen */
function addBackupPanel() {
  const anchor = $("#reviewPanel"); if (!anchor || $("#kBackup")) return;
  const p = document.createElement("div"); p.className = "panel"; p.id = "kBackup";
  p.innerHTML = `<h3>Your progress</h3>
    <p class="mu" id="kSum">Saved on this phone only.</p>
    <div class="row"><button class="btn sun" id="kSave">Save a backup</button><button class="btn ghost" id="kLoad">Restore</button></div>
    <input type="file" id="kFile" accept=".json,application/json" hidden>`;
  anchor.after(p);
  const sum = () => window.KaftarEngine.ready().then(() => { const s = window.KaftarEngine.Backup.summary();
    $("#kSum").textContent = `Saved on this phone only: ${s.items} items learned, ${s.xp} XP. A backup file keeps it safe if the phone is reset.`; });
  sum();
  $("#kSave").onclick = async () => {
    await window.KaftarEngine.ready();
    const name = `kaftar-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([window.KaftarEngine.Backup.export()], name, {type: "application/json"});
    if (navigator.canShare && navigator.canShare({files: [file]})) {
      try { await navigator.share({files: [file], title: "Kaftar backup"}); return; }
      catch (e) { if (e.name === "AbortError") return; }
    }
    const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  $("#kLoad").onclick = () => $("#kFile").click();
  $("#kFile").onchange = async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    await window.KaftarEngine.ready();
    const cur = window.KaftarEngine.Backup.summary();
    if (!confirm(`Replace the progress on this phone (${cur.items} items, ${cur.xp} XP) with this backup?`)) return;
    try { const r = window.KaftarEngine.Backup.import(await f.text()); alert(`Restored: ${r.items} items, ${r.xp} XP.`); location.reload(); }
    catch (err) { alert(err.message); }
  };
  // Refresh the summary whenever the home screen comes back.
  new MutationObserver(sum).observe($("#L"), {attributes: true, attributeFilter: ["class"]});
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addBackupPanel); else addBackupPanel();
})();
