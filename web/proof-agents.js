// Instructions stay visible and selectable even without scripting.
(() => {
  const byId = id => document.getElementById(id);
  const root = document.documentElement;
  const theme = byId("paTheme");
  const labelTheme = () => {
    theme.title = root.dataset.theme === "night" ? "Use light theme" : "Use dark theme";
    theme.setAttribute("aria-label", theme.title);
  };
  labelTheme();
  theme.hidden = false;
  theme.addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "night" ? "blue" : "night";
    try { localStorage.setItem("theme", root.dataset.theme); } catch {}
    labelTheme();
  });

  for (const group of document.querySelectorAll("[data-switch]")) {
    const controls = group.querySelector(".pa-select");
    const options = controls.querySelectorAll("button");
    const show = active => {
      for (const item of options) {
        item.setAttribute("aria-pressed", String(item === active));
        byId(item.getAttribute("aria-controls")).hidden = item !== active;
      }
    };
    for (const item of options) item.addEventListener("click", () => show(item));
    show(options[0]);
    controls.hidden = false;
  }

  const status = byId("copyStatus");
  for (const button of document.querySelectorAll("[data-copy]")) {
    const label = button.textContent;
    const source = byId(button.dataset.copy);
    let reset;
    button.hidden = false;
    button.addEventListener("click", async () => {
      clearTimeout(reset);
      status.textContent = "";
      delete button.dataset.done;
      try {
        await navigator.clipboard.writeText(source.textContent);
        button.dataset.done = "";
        button.textContent = "Copied";
        status.textContent = "Copied to clipboard";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(source);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent = "Copy manually";
        status.textContent = "Text selected. Use your device’s Copy command.";
      }
      reset = setTimeout(() => {
        delete button.dataset.done;
        button.textContent = label;
      }, 2200);
    });
  }
})();
