// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md

// 官網（SPEC §17.1）：YouTube 影片按了才載入（youtube-nocookie），載入頁面時不連第三方。
// 沒有 JavaScript 時，影片是連到 YouTube 的一般連結。
document.addEventListener("click", (event) => {
  const link = event.target instanceof Element ? event.target.closest("a[data-video]") : null;
  if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const id = link.getAttribute("data-video") || "";
  if (!/^[\w-]{11}$/.test(id)) return;
  event.preventDefault();
  const start = Number(link.getAttribute("data-start") || 0);
  const params = new URLSearchParams({ autoplay: "1", rel: "0" });
  if (Number.isInteger(start) && start > 0) params.set("start", String(start));
  const frame = document.createElement("iframe");
  frame.src = `https://www.youtube-nocookie.com/embed/${id}?${params}`;
  frame.title = link.getAttribute("data-title") || "YouTube 影片";
  frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  link.replaceWith(frame);
  frame.focus();
});
