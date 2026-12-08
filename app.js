const byId = (id) => document.getElementById(id);

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function loadPackageMetadata() {
  try {
    const response = await fetch(`download/latest.json?cache=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) return;
    const meta = await response.json();
    const version = String(meta.version || "");
    if (!version) return;

    byId("package-version").textContent = `v${version}`;
    byId("meta-version").textContent = `v${version}`;
    byId("meta-size").textContent = formatBytes(Number(meta.sizeBytes));
    byId("meta-sha").textContent = String(meta.sha256 || "—");
    byId("meta-built").textContent = formatDate(meta.builtAt);

    if (meta.versionedFilename) {
      byId("versioned-download").href = `download/${meta.versionedFilename}`;
    }
  } catch {
    byId("package-version").textContent = "download available";
  }
}

loadPackageMetadata();
