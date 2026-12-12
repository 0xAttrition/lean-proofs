// The instructions also work without clipboard access. Keep copied text visible and selectable.
for (const button of document.querySelectorAll("[data-copy]")) {
  const original = button.textContent, source = document.getElementById(button.dataset.copy);
  let reset;
  button.addEventListener("click", async () => {
    const status = document.getElementById("copyStatus");
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(source.textContent);
      status.textContent = button.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      status.textContent = button.textContent = "Select Copy";
    }
    reset = setTimeout(() => { button.textContent = original; status.textContent = ""; }, 2000);
  });
}
