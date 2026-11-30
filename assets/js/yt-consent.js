// Replace the click-to-load placeholder with the privacy-enhanced YouTube player.
document.addEventListener("click", (event) => {
  const button = event.target.closest(".short__play");
  if (!button) return;
  const frame = button.closest("[data-yt-id]");
  const id = frame.dataset.ytId;
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return;

  const iframe = document.createElement("iframe");
  iframe.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
  iframe.title = frame.dataset.ytTitle || "YouTube video";
  iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  iframe.loading = "lazy";
  frame.replaceChildren(iframe);
});
